import { DuckDBInstance } from "@duckdb/node-api";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { checkPeriod,ReportError } from "@/lib/connectors/analytics-reports";
const REPORTS=["daily_kpis","latest_kpis","freshness","coverage","seo_pages","seo_queries","ai_crawlers","index_audit","conversion_landing","interventions"] as const;
type Report=typeof REPORTS[number];
const quote=(s:string)=>"'"+s.replaceAll("'","''")+"'";
const slug=z.string().min(1).max(150);
export function createWarehouseReader(file:string,allowed?:ReadonlySet<string>){
 return async function read(project:string,report:Report,start:string,end:string,limit:number,offset:number){
  if(allowed&&!allowed.has(project))throw new ReportError("unknown_project","Project not available.");
  checkPeriod(start,end,366);
  if(!REPORTS.includes(report)||!Number.isInteger(limit)||limit<1||limit>100||!Number.isInteger(offset)||offset<0||offset>100000)throw new ReportError("invalid_query","Invalid report or page.");
  const i=await DuckDBInstance.create(":memory:",{threads:"2",memory_limit:"256MB"});const c=await i.connect();
  try{
   await c.run("ATTACH "+quote(file)+" AS of_local (READ_ONLY)");
   const d="of_local.main.";
   const projectRows=(await c.runAndReadAll("SELECT id FROM "+d+"projects WHERE slug=$1",[project])).getRows();
   if(projectRows.length!==1)throw new ReportError("unknown_project","Project not available in warehouse.");
   const id=String(projectRows[0][0]);
   // Only fixed SQL templates; no SQL, view name, path or expression from client.
   const specs:Record<Report,{view:string;fields:string;date?:string;order:string}> = {
    daily_kpis:{view:"project_daily_kpis",fields:"source,date,metric,value,unit,currency,grain",date:"date",order:"date DESC,source,metric,currency"},
    latest_kpis:{view:"project_latest_kpis",fields:"source,date,metric,value,unit,currency,grain",order:"source,metric,currency"},
    freshness:{view:"data_freshness",fields:"source,configured,last_date,latest_sync_status,latest_sync_finished_at,freshness_status",order:"source"},
    coverage:{view:"source_coverage",fields:"source,configured,first_date,last_date,days_with_rows,stored_rows,coverage_note",order:"source"},
    seo_pages:{view:"page_metrics",fields:"date,page,clicks,impressions,ctr,avg_position",date:"date",order:"date DESC,clicks DESC,id"},
    seo_queries:{view:"search_queries",fields:"date,query,page,clicks,impressions,ctr,avg_position",date:"date",order:"date DESC,clicks DESC,id"},
    ai_crawlers:{view:"ai_crawler_daily",fields:"date,crawler,host,http_status,requests,observed_hours,coverage_note",date:"date",order:"date DESC,crawler,host,http_status"},
    index_audit:{view:"index_audit_latest",fields:"url,inspection_date,verdict,coverage_state,indexing_state,issue_code,severity,audit_age_days",date:"inspection_date",order:"inspection_date DESC,url"},
    conversion_landing:{view:"ga4_landing_daily",fields:"date,hostname,landing_page,channel,source_medium,device,sessions,key_events,session_key_event_rate,quality,time_zone",date:"date",order:"date DESC,sessions DESC,id"},
    interventions:{view:"intervention_summary",fields:"intervention_id,period,period_start,period_end,source,metric,days_with_rows,value,complete,caveat",date:"period_start",order:"period_start DESC,intervention_id,source,metric"}
   };
   const s=specs[report],params=s.date?[id,start,end,limit+1,offset]:[id,limit+1,offset];
   const rows=(await c.runAndReadAll("SELECT "+s.fields+" FROM "+d+s.view+" WHERE project_id=$1"+(s.date?" AND "+s.date+" BETWEEN $2 AND $3":"")+" ORDER BY "+s.order+(s.date?" LIMIT $4 OFFSET $5":" LIMIT $2 OFFSET $3"),params)).getRowObjectsJson();
   const generation=(await c.runAndReadAll("SELECT finished_at FROM "+d+"warehouse_runs WHERE status='success' ORDER BY finished_at DESC LIMIT 1")).getRowObjectsJson()[0];
   return {project,report,mode:"warehouse_snapshot",generation,period:s.date?{startDate:start,endDate:end}:null,rows:rows.slice(0,limit),nextOffset:rows.length>limit?offset+limit:null,warnings:["Cached analytical generation, not live. Missing rows unknown. Never sum rolling revenue, MRR, daily unique users, overlapping source totals or distinct currencies. GSC details are top rows, not site totals."]};
  }finally{c.closeSync();i.closeSync();}
 };
}
export function registerWarehouseTools(server:McpServer,reader:ReturnType<typeof createWarehouseReader>,oauth=false){
 server.registerTool("get_warehouse_report",{description:"Query predefined read-only local DuckDB reports: KPIs, freshness, coverage, SEO, GEO, indexing, conversion and intervention evidence. No arbitrary SQL.",inputSchema:{slug,report:z.enum(REPORTS),startDate:z.string(),endDate:z.string(),limit:z.number().int().min(1).max(100).default(50),offset:z.number().int().min(0).max(100000).default(0)},annotations:{readOnlyHint:true,destructiveHint:false,idempotentHint:true,openWorldHint:false},...(oauth?{_meta:{securitySchemes:[{type:"oauth2",scopes:["analytics:read"]}]}}:{})},async({slug,report,startDate,endDate,limit,offset})=>{
  try{const data=await reader(slug,report,startDate,endDate,limit,offset);const text=JSON.stringify(data);if(Buffer.byteLength(text)>200000)throw new ReportError("response_too_large","Reduce page size.");return {content:[{type:"text",text}],structuredContent:{data}};}
  catch(e){return {isError:true,content:[{type:"text",text:JSON.stringify({error:e instanceof ReportError?e.code:"warehouse_unavailable",message:e instanceof ReportError?e.message:"Local warehouse unavailable; build a fresh snapshot."})}]};}
 });
}
