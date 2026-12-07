import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { ReportError,propertyId as normalizeGaProperty,createGaReports,createScReports,GA_DIM,GA_MET,PRESETS,SC_DIM,SC_TYPES,SC_OPS,RT_DIM,RT_MET } from "@/lib/connectors/analytics-reports";
import type { AnalyticsCatalog } from "./analytics-catalog";

export const ANALYTICS_SCOPE="analytics:read";
const date=z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const slug=z.string().min(1).max(150).optional(),siteUrl=z.string().min(1).max(1000).optional(),propertyId=z.string().min(1).max(40).optional();
const dates={startDate:date,endDate:date};
const page={limit:z.number().int().min(1).max(1000).default(100),offset:z.number().int().min(0).max(100000).default(0)};
const scFilters=z.array(z.object({dimension:z.enum(SC_DIM),operator:z.enum(SC_OPS),expression:z.string().min(1).max(1000)})).max(5).optional();
const gaFilters=z.array(z.object({dimension:z.enum(GA_DIM),value:z.string().min(1).max(500),matchType:z.enum(["EXACT","CONTAINS"]).optional()})).max(5).optional();
const readOnly={readOnlyHint:true,destructiveHint:false,idempotentHint:true,openWorldHint:true};
export function createAnalyticsServices(catalog?:AnalyticsCatalog){return {catalog,gsc:createScReports(),ga4:createGaReports()};}
type Services=ReturnType<typeof createAnalyticsServices>;
export function registerAnalyticsTools(server:McpServer,services:Services,remote=false,oauth=false){
 const {catalog,gsc,ga4}=services;
 const output=async(fn:()=>Promise<unknown>|unknown)=>{
  try{const data=await fn();const text=JSON.stringify(data);if(Buffer.byteLength(text)>200000)throw new ReportError("response_too_large","Reduce the period or page size.");return {content:[{type:"text" as const,text}],structuredContent:{data}};}
  catch(e){return {isError:true,content:[{type:"text" as const,text:JSON.stringify({error:e instanceof ReportError?e.code:"upstream_error",message:e instanceof ReportError?e.message:"Unable to read analytics. Check provider permissions, configuration and quotas."})}]};}
 };
 function resolve(provider:"gsc"|"ga4",s:string|undefined,explicit:string|undefined){
  if(Boolean(s)===Boolean(explicit))throw new ReportError("invalid_selector","Provide exactly one of slug or property identifier.");
  if(explicit){
   const id=provider==="ga4"?normalizeGaProperty(explicit):explicit;
   if(remote&&catalog&&!catalog.projects().some(p=>provider==="gsc"?p.gscProperty===id:!!p.ga4PropertyId&&p.ga4PropertyId.replace(/^properties\//,"")===id))throw new ReportError("forbidden_property","Property is not mapped to an approved project.");
   return id;
  }
  const p=catalog?.projects().find(x=>x.slug===s),id=provider==="gsc"?p?.gscProperty:p?.ga4PropertyId;
  if(!id)throw new ReportError("not_configured","Project/property is not configured in the local catalog.");
  return id;
 }
 const config=<T extends z.ZodRawShape>(description:string,inputSchema:T)=>({description,inputSchema,annotations:readOnly,...(oauth?{_meta:{securitySchemes:[{type:"oauth2",scopes:[ANALYTICS_SCOPE]}]}}:{})});
 if(remote){
  server.registerTool("list_projects",config("List safe local project mappings if a snapshot is configured.",{}),()=>output(()=>catalog?.projects()??[]));
  server.registerTool("list_gsc_properties",config("Discover verified GSC properties accessible to the principal and approved remote project mappings, if configured.",{}),()=>output(async()=>{const rows=await gsc.list(true);if(!catalog)return rows;const ids=new Set(catalog.projects().map(p=>p.gscProperty));return rows.filter(row=>ids.has(row.siteUrl));}));
 }
 server.registerTool("list_ga4_properties",config("Discover authorized GA4 property IDs; remote inventory respects approved project mappings when configured.",{}),()=>output(async()=>{const rows=await ga4.list(true);if(!remote||!catalog)return rows;const ids=new Set(catalog.projects().map(p=>p.ga4PropertyId?.replace(/^properties\//,"")));return rows.filter(row=>ids.has(row.propertyId));}));
 server.registerTool("get_gsc_report",config("Live GSC report; empty dimensions requests provider totals. Supports filters and pagination.",{slug,siteUrl,...dates,...page,dimensions:z.array(z.enum(SC_DIM)).max(4).default([]),type:z.enum(SC_TYPES).default("web"),dataState:z.enum(["final","all"]).default("final"),filters:scFilters}),({slug,siteUrl,...i})=>output(()=>gsc.report({siteUrl:resolve("gsc",slug,siteUrl),...i})));
 server.registerTool("compare_gsc_periods",config("Compare two periods using provider aggregates.",{slug,siteUrl,...dates,previousStart:date,previousEnd:date,type:z.enum(SC_TYPES).default("web"),dataState:z.enum(["final","all"]).default("final"),filters:scFilters}),({slug,siteUrl,previousStart,previousEnd,...i})=>output(()=>gsc.compare({siteUrl:resolve("gsc",slug,siteUrl),...i},previousStart,previousEnd)));
 server.registerTool("get_gsc_page_keywords",config("Read query performance for an exact URL.",{slug,siteUrl,...dates,...page,url:z.string().url().max(1000)}),({slug,siteUrl,url,...i})=>output(()=>gsc.report({siteUrl:resolve("gsc",slug,siteUrl),...i,dimensions:["query"],type:"web",dataState:"final",filters:[{dimension:"page",operator:"equals",expression:url}]})));
 server.registerTool("get_gsc_sitemaps",config("Read sitemap status; does not submit or delete.",{slug,siteUrl}),({slug,siteUrl})=>output(()=>gsc.sitemaps(resolve("gsc",slug,siteUrl))));
 server.registerTool("inspect_gsc_url",config("Read existing URL index inspection; does not request indexing.",{slug,siteUrl,url:z.string().url().max(2000)}),({slug,siteUrl,url})=>output(()=>gsc.inspect(resolve("gsc",slug,siteUrl),url)));
 server.registerTool("get_ga4_metadata",config("Supported aggregate dimensions and metrics (privacy-safe allowlist).",{slug,propertyId}),({slug,propertyId})=>output(()=>ga4.metadata(resolve("ga4",slug,propertyId))));
 server.registerTool("get_ga4_report",config("Live aggregate GA4 report. Empty dimensions gives unique users for period; do not sum daily users.",{slug,propertyId,...dates,...page,dimensions:z.array(z.enum(GA_DIM)).max(4).default([]),metrics:z.array(z.enum(GA_MET)).min(1).max(8).default(["activeUsers","sessions","screenPageViews","keyEvents"]),filters:gaFilters}),({slug,propertyId,...i})=>output(()=>ga4.report({propertyId:resolve("ga4",slug,propertyId),...i})));
 server.registerTool("get_ga4_preset",config("GA4 overview, acquisition, landing, events, devices, countries or screens.",{slug,propertyId,...dates,...page,preset:z.enum(["overview","acquisition","landing","events","devices","countries","screens"]),filters:gaFilters}),({slug,propertyId,preset,...i})=>output(()=>ga4.report({propertyId:resolve("ga4",slug,propertyId),...i,...PRESETS[preset]})));
 server.registerTool("get_ga4_compatibility",config("Check requested aggregate GA4 dimensions and metrics against the provider before running a report.",{slug,propertyId,dimensions:z.array(z.enum(GA_DIM)).max(4).default([]),metrics:z.array(z.enum(GA_MET)).min(1).max(8)}),({slug,propertyId,dimensions,metrics})=>output(()=>ga4.compatibility(resolve("ga4",slug,propertyId),dimensions,metrics)));
 server.registerTool("get_ga4_funnel",config("Experimental GA4 v1alpha aggregate event funnel; 2–8 steps, open or closed. Sampling may occur.",{slug,propertyId,...dates,steps:z.array(z.object({name:z.string().min(1).max(80),eventName:z.string().min(1).max(40)})).min(2).max(8),open:z.boolean().default(false),breakdown:z.enum(["deviceCategory","platform","country"]).optional()}),({slug,propertyId,...i})=>output(()=>ga4.funnel(resolve("ga4",slug,propertyId),i)));
 server.registerTool("get_ga4_realtime",config("GA4 realtime aggregate metrics, no individual users.",{slug,propertyId,dimensions:z.array(z.enum(RT_DIM)).max(4).default([]),metrics:z.array(z.enum(RT_MET)).min(1).max(4).default(["activeUsers"]),limit:z.number().int().min(1).max(1000).default(100)}),({slug,propertyId,dimensions,metrics,limit})=>output(()=>ga4.realtime(resolve("ga4",slug,propertyId),dimensions,metrics,limit)));
 server.registerTool("compare_analytics_properties",config("Compare up to eight properties independently; partial failures explicit; never sums overlapping properties.",{provider:z.enum(["gsc","ga4"]),properties:z.array(z.string().min(1).max(1000)).min(1).max(8),...dates}),({provider,properties,...period})=>output(async()=>{
  const results=[];
  for(const id of new Set(properties)){try{const permitted=resolve(provider,undefined,id);const data=provider==="gsc"?await gsc.report({siteUrl:permitted,...period,dimensions:[],type:"web",dataState:"final",limit:1,offset:0}):await ga4.report({propertyId:permitted,...period,...PRESETS.overview,limit:1,offset:0});results.push({id,data});}catch(e){results.push({id,error:e instanceof ReportError?e.code:"upstream_error"});}}
  return {provider,...period,results,warnings:["Properties may overlap. Never add GA4 users or overlapping GSC totals."]};
 }));
 if(catalog)server.registerTool("get_cached_analytics_daily",config("Read GSC/GA4/Umami daily aggregates from SQLite without opening it for writing.",{slug:z.string().min(1).max(150),source:z.enum(["ga4","gsc","umami"]),...dates}),({slug,source,startDate,endDate})=>output(()=>catalog.daily(slug,startDate,endDate,source)));
}
