import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { ReportError,checkPeriod } from "@/lib/connectors/analytics-reports";
import { createUmamiReports,umamiConfig,UMAMI_DIMENSIONS } from "@/lib/connectors/umami-reports";
import { collectRevenueCatProductCharts,revenueCatStoreSummary } from "@/lib/analytics/product-revenuecat";
import { syncRevenueCatProject } from "@/lib/connectors/revenuecat";
import { syncAdmobProject } from "@/lib/connectors/admob";
import { syncAdsenseProject } from "@/lib/connectors/adsense";
import { SOURCES,DETAIL_TYPES,type ProviderCatalog } from "./provider-catalog";
import type { MetricSnapshot } from "@/lib/types";
const slug=z.string().min(1).max(150),date=z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const dates={startDate:date,endDate:date};
function safeSnapshot(s:MetricSnapshot){return {date:s.date,revenue:s.revenue,mrr:s.mrr,activeSubscribers:s.activeSubscribers,activeTrials:s.activeTrials,newCustomers:s.newCustomers,impressions:s.impressions,clicks:s.clicks,adRequests:s.adRequests,pageviews:s.pageviews,currency:s.currency,fetchedAt:s.createdAt};}
function rcKey(slug:string){
 const raw=process.env.MCP_REVENUECAT_KEYS_JSON;
 if(raw){let map:unknown;try{map=JSON.parse(raw);}catch{throw new ReportError("not_configured","Invalid RevenueCat key configuration.");}
  if(map&&typeof map==="object"&&!Array.isArray(map)&&Object.hasOwn(map,slug)){const k=(map as Record<string,unknown>)[slug];if(typeof k==="string"&&k.trim())return k.trim();}
 }
 return process.env.REVENUECAT_API_KEY?.trim();
}
export function registerProviderTools(server:McpServer,catalog:ProviderCatalog,oauth=false){
 const config=<T extends z.ZodRawShape>(description:string,inputSchema:T)=>({description,inputSchema,annotations:{readOnlyHint:true,destructiveHint:false,idempotentHint:true,openWorldHint:true},...(oauth?{_meta:{securitySchemes:[{type:"oauth2",scopes:["analytics:read"]}]}}:{})});
 async function output(fn:()=>unknown|Promise<unknown>){
  try{const data=await fn();const text=JSON.stringify(data);if(Buffer.byteLength(text)>200000)throw new ReportError("response_too_large","Reduce the period or page size.");return {content:[{type:"text" as const,text}],structuredContent:{data}};}
  catch(e){return {isError:true,content:[{type:"text" as const,text:JSON.stringify({error:e instanceof ReportError?e.code:"upstream_error",message:e instanceof ReportError?e.message:"Provider unavailable. Check permissions, network, configuration and quotas."})}]};}
 }
 function umami(s:string){const p=catalog.project(s);if(!p.umamiWebsiteId)throw new ReportError("not_configured","Project has no Umami website mapping.");return {id:p.umamiWebsiteId,api:createUmamiReports(umamiConfig())};}
 server.registerTool("get_connector_inventory",config("List allowed projects, configured mappings and cached source coverage; not a live connectivity test.",{}),()=>output(()=>catalog.inventory()));
 server.registerTool("get_connector_status",config("Recent sanitized sync history, not live provider health.",{slug}),({slug})=>output(()=>catalog.status(slug)));
 server.registerTool("get_provider_daily",config("Cached daily metrics for all analytics/store/monetization sources. Missing dates are unknown; RevenueCat rolling revenue and MRR are not additive.",{slug,source:z.enum(SOURCES),...dates}),({slug,source,startDate,endDate})=>output(()=>catalog.daily(slug,source,startDate,endDate)));
 server.registerTool("get_provider_detail",config("Cached paginated mediation, Android/iOS analytics, ASO, GA4 landing, web performance, GEO coverage or review rating rows.",{slug,kind:z.enum(DETAIL_TYPES),...dates,limit:z.number().int().min(1).max(200).default(50),offset:z.number().int().min(0).max(100000).default(0)}),({slug,kind,startDate,endDate,limit,offset})=>output(()=>catalog.detail(slug,kind,startDate,endDate,limit,offset)));
 server.registerTool("get_cached_seo_opportunities",config("Ranked open SEO opportunities computed by existing sync.",{slug,limit:z.number().int().min(1).max(100).default(30)}),({slug,limit})=>output(()=>catalog.opportunities(slug,limit)));
 server.registerTool("get_umami_report",config("Live Umami aggregate totals including visits, unique visitors, pageviews, bounces and duration. UTC dates.",{slug,...dates}),({slug,startDate,endDate})=>output(()=>{const u=umami(slug);return u.api.stats(u.id,startDate,endDate);}));
 server.registerTool("get_umami_breakdown",config("Live Umami top pages, referrers, devices, countries and custom events; aggregate counts only.",{slug,...dates,dimension:z.enum(UMAMI_DIMENSIONS),limit:z.number().int().min(1).max(200).default(30)}),({slug,startDate,endDate,dimension,limit})=>output(()=>{const u=umami(slug);return u.api.breakdown(u.id,startDate,endDate,dimension,limit);}));
 server.registerTool("get_umami_realtime",config("Live Umami active visitors.",{slug}),({slug})=>output(()=>{const u=umami(slug);return u.api.active(u.id);}));
 server.registerTool("get_revenuecat_overview",config("Live RevenueCat current overview. Revenue is rolling, MRR and subscribers are snapshots, not arbitrary-period totals.",{slug}),({slug})=>output(async()=>{const p=catalog.project(slug),key=rcKey(slug);if(!p.revenueCatProjectId||!key)throw new ReportError("not_configured","RevenueCat project mapping or read-only key missing.");const date=new Date().toISOString().slice(0,10);const r=await syncRevenueCatProject({...p,revenueCatApiKey:key},date,{includeCharts:false});if(r.result.status==="skipped"||r.result.status==="failed")throw new ReportError("upstream_error","RevenueCat overview unavailable.");return {slug,source:"revenuecat",mode:"live",status:r.result.status,rows:r.snapshots.map(safeSnapshot),warnings:["Current overview, not historical revenue. Do not sum rolling revenue or MRR."]};}));
 server.registerTool("get_revenuecat_store_summary",config("Live year-to-date RevenueCat store-level revenue, trials, conversions, subscriptions and refunds; chart permission required.",{slug}),({slug})=>output(async()=>{const p=catalog.project(slug),key=rcKey(slug);if(!p.revenueCatProjectId||!key)throw new ReportError("not_configured","RevenueCat project mapping or metrics key missing.");const date=new Date().toISOString().slice(0,10);const charts=await collectRevenueCatProductCharts(p.revenueCatProjectId,key,date);return {slug,source:"revenuecat",mode:"live",summary:revenueCatStoreSummary({_openfindability:{productRevenueCatCharts:charts}}),warnings:["Year-to-date chart summaries, unavailable fields are null. Not additive to rolling overview revenue."]};}));
 server.registerTool("get_advertising_report",config("Live AdMob or AdSense daily revenue and advertising metrics for mapped project; max 31 days. AdMob mediation is separate, not additive.",{slug,provider:z.enum(["admob","adsense"]),...dates}),({slug,provider,startDate,endDate})=>output(async()=>{checkPeriod(startDate,endDate,31);const p=catalog.project(slug);
  if(provider==="admob"){const r=await syncAdmobProject(p,startDate,endDate);if(r.result.status==="skipped"||r.result.status==="failed")throw new ReportError("not_configured","AdMob report unavailable; check mapping and credentials.");return {slug,source:provider,mode:"live",rows:r.snapshots.map(safeSnapshot),mediation:r.mediationMetrics.slice(0,300).map(m=>({date:m.date,source:m.adSourceName,format:m.format,adRequests:m.adRequests,matchedRequests:m.matchedRequests,impressions:m.impressions,clicks:m.clicks,estimatedEarnings:m.estimatedEarnings,currency:m.currency})),mediationTruncated:r.mediationMetrics.length>300,warnings:["Keep currencies separate; mediation not additive to network totals. Missing rows are unknown."]};}
  const r=await syncAdsenseProject(p,startDate,endDate);if(r.result.status==="skipped"||r.result.status==="failed")throw new ReportError("not_configured","AdSense report unavailable; check mapping and credentials.");return {slug,source:provider,mode:"live",rows:r.snapshots.map(safeSnapshot),warnings:["Keep currencies separate. Missing rows are unknown."]};}));
}
