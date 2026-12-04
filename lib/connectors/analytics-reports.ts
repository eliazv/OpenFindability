import { ga4AccessToken } from "./ga4";
import { createGscClient } from "./gsc";

export class ReportError extends Error {
  constructor(public code: string, message: string) { super(message); }
}
export function checkPeriod(start:string,end:string,maxDays=366){
  const valid=(s:string)=>/^\d{4}-\d{2}-\d{2}$/.test(s)&&Number.isFinite(Date.parse(s))&&new Date(s).toISOString().slice(0,10)===s;
  if(!valid(start)||!valid(end)||start>end||(Date.parse(end)-Date.parse(start))/86400000+1>maxDays)throw new ReportError("invalid_period","Invalid dates or excessive date range.");
}
export function propertyId(value:string){const id=value.replace(/^properties\//,"");if(!/^\d{1,20}$/.test(id))throw new ReportError("invalid_property","Numeric GA4 property ID required.");return id;}
export function checkPage(limit:number,offset:number){if(!Number.isInteger(limit)||limit<1||limit>1000||!Number.isInteger(offset)||offset<0||offset>100000)throw new ReportError("invalid_page","Invalid pagination.");}
export function withinProperty(site:string,value:string){
  try{const u=new URL(value);if(!["http:","https:"].includes(u.protocol)||u.username||u.password||u.hash)return false;
  if(site.startsWith("sc-domain:")){const d=site.slice(10).toLowerCase();return u.hostname===d||u.hostname.endsWith("."+d);}
  const prefix=new URL(site);return u.origin===prefix.origin&&u.href.startsWith(prefix.href);}catch{return false;}
}
export const GA_DIM=["date","country","deviceCategory","platform","hostName","landingPage","pagePath","sessionDefaultChannelGroup","sessionSourceMedium","sessionSource","sessionMedium","eventName","unifiedScreenName","streamId","operatingSystem","browser","newVsReturning"] as const;
export const GA_MET=["activeUsers","totalUsers","newUsers","sessions","engagedSessions","screenPageViews","eventCount","keyEvents","sessionKeyEventRate","userKeyEventRate","engagementRate","bounceRate","averageSessionDuration","userEngagementDuration","eventsPerSession"] as const;
export const RT_DIM=["country","deviceCategory","platform","eventName","unifiedScreenName","minutesAgo","streamId"] as const;
export const RT_MET=["activeUsers","eventCount","keyEvents","screenPageViews"] as const;
export const PRESETS={
 overview:{dimensions:[],metrics:["activeUsers","totalUsers","sessions","screenPageViews","keyEvents"]},
 acquisition:{dimensions:["sessionDefaultChannelGroup","sessionSourceMedium"],metrics:["sessions","engagedSessions","keyEvents","sessionKeyEventRate"]},
 landing:{dimensions:["hostName","landingPage"],metrics:["sessions","engagedSessions","keyEvents","sessionKeyEventRate"]},
 events:{dimensions:["eventName"],metrics:["eventCount","keyEvents","totalUsers"]},
 devices:{dimensions:["deviceCategory","platform"],metrics:["activeUsers","sessions","keyEvents"]},
 countries:{dimensions:["country"],metrics:["activeUsers","sessions","keyEvents"]},
 screens:{dimensions:["unifiedScreenName","platform"],metrics:["screenPageViews","activeUsers"]},
} satisfies Record<string,{dimensions:string[];metrics:string[]}>;
function fields(values:string[],allow:readonly string[],min:number,max:number){if(values.length<min||values.length>max||new Set(values).size!==values.length||values.some(v=>!allow.includes(v)))throw new ReportError("invalid_fields","Invalid, duplicate or excessive fields.");}
type Filter={dimension:string;value:string;matchType?:"EXACT"|"CONTAINS"};
type GaInput={propertyId:string;startDate:string;endDate:string;dimensions:string[];metrics:string[];filters?:Filter[];limit:number;offset:number};
type GaResponse={rows?:unknown[];rowCount?:number;dimensionHeaders?:unknown[];metricHeaders?:unknown[];metadata?:unknown;propertyQuota?:unknown};
type Property={propertyId:string;name:string;account:string};
export function gaBody(i:GaInput){
 checkPeriod(i.startDate,i.endDate);checkPage(i.limit,i.offset);fields(i.dimensions,GA_DIM,0,4);fields(i.metrics,GA_MET,1,8);
 const f=i.filters??[];if(f.length>5||f.some(x=>!GA_DIM.includes(x.dimension as typeof GA_DIM[number])||!x.value||x.value.length>500||!["EXACT","CONTAINS"].includes(x.matchType??"EXACT")))throw new ReportError("invalid_filter","Invalid GA4 filter.");
 return {dateRanges:[{startDate:i.startDate,endDate:i.endDate}],dimensions:i.dimensions.map(name=>({name})),metrics:i.metrics.map(name=>({name})),...(f.length?{dimensionFilter:{andGroup:{expressions:f.map(x=>({filter:{fieldName:x.dimension,stringFilter:{matchType:x.matchType??"EXACT",value:x.value,caseSensitive:true}}}))}}}:{}),...(i.dimensions.length?{orderBys:i.dimensions.map(dimensionName=>({dimension:{dimensionName}}))}:{}),limit:i.limit,offset:i.offset,returnPropertyQuota:true};
}
export function funnelBody(i:{startDate:string;endDate:string;steps:{name:string;eventName:string}[];open:boolean;breakdown?:"deviceCategory"|"platform"|"country"}){
 checkPeriod(i.startDate,i.endDate,90);
 if(i.steps.length<2||i.steps.length>8||new Set(i.steps.map(x=>x.name)).size!==i.steps.length||i.steps.some(x=>!x.name.trim()||x.name.length>80||!/^[_A-Za-z][A-Za-z0-9_]{0,39}$/.test(x.eventName)))throw new ReportError("invalid_funnel","Use 2–8 distinctly named event steps, with valid GA4 event names.");
 return {dateRanges:[{startDate:i.startDate,endDate:i.endDate}],funnel:{isOpenFunnel:i.open,steps:i.steps.map(x=>({name:x.name,filterExpression:{funnelEventFilter:{eventName:x.eventName}}}))},...(i.breakdown?{funnelBreakdown:{breakdownDimension:{name:i.breakdown},limit:"10"}}:{}),limit:"1000",returnPropertyQuota:true};
}
export function createGaReports(request:typeof fetch=fetch,tokenProvider=ga4AccessToken){
 let cache:{until:number;rows:Property[]}|undefined;
 async function call<T>(url:string,body?:object):Promise<T>{
  const token=await tokenProvider();if(!token)throw new ReportError("not_configured","Configure GA4 read-only credentials.");
  for(let n=0;n<3;n++){
   const r=await request(url,{method:body?"POST":"GET",headers:{Authorization:"Bearer "+token,...(body?{"Content-Type":"application/json"}:{})},...(body?{body:JSON.stringify(body)}:{}),signal:AbortSignal.timeout(15000),redirect:"error"});
   if(r.ok)return await r.json() as T;
   await r.body?.cancel();
   if((r.status===429||r.status>=500)&&n<2){await new Promise(resolve=>setTimeout(resolve,300*2**n+Math.random()*200));continue;}
   throw new ReportError(r.status===403?"forbidden_property":r.status===429?"rate_limited":r.status===400?"invalid_query":"upstream_error","Analytics API HTTP "+r.status);
  }throw new ReportError("upstream_error","Analytics request failed.");
 }
 async function list(refresh=false){
  if(!refresh&&cache&&cache.until>Date.now())return cache.rows;
  const rows:Property[]=[];let pageToken:string|undefined;
  for(let n=0;n<50;n++){
   const p=new URLSearchParams({pageSize:"200"});if(pageToken)p.set("pageToken",pageToken);
   const r=await call<{accountSummaries?:{account?:string;propertySummaries?:{property?:string;displayName?:string}[]}[];nextPageToken?:string}>("https://analyticsadmin.googleapis.com/v1beta/accountSummaries?"+p);
   for(const a of r.accountSummaries??[])for(const v of a.propertySummaries??[])if(v.property)rows.push({propertyId:propertyId(v.property),name:v.displayName??"",account:a.account??""});
   pageToken=r.nextPageToken;if(!pageToken){const unique=[...new Map(rows.map(x=>[x.propertyId,x])).values()];cache={until:Date.now()+60000,rows:unique};return unique;}
  }throw new ReportError("partial","GA4 inventory pagination limit reached.");
 }
 async function authorize(value:string){const id=propertyId(value);if(!(await list()).some(x=>x.propertyId===id))throw new ReportError("forbidden_property","Property not visible to configured Google principal.");return id;}
 const base=(id:string)=>"https://analyticsdata.googleapis.com/v1beta/properties/"+id;
 return {list,
 async compatibility(value:string,dimensions:string[],metrics:string[]){
  fields(dimensions,GA_DIM,0,4);fields(metrics,GA_MET,1,8);
  const id=await authorize(value);
  return {propertyId:id,mode:"live",compatibility:await call<unknown>(base(id)+":checkCompatibility",{dimensions:dimensions.map(name=>({name})),metrics:metrics.map(name=>({name}))})};
 },
 async funnel(value:string,input:Parameters<typeof funnelBody>[0]){
  const body=funnelBody(input),id=await authorize(value);
  const data=await call<{funnelTable?:unknown;funnelVisualization?:unknown;propertyQuota?:unknown}>("https://analyticsdata.googleapis.com/v1alpha/properties/"+id+":runFunnelReport",body);
  return {source:"ga4",propertyId:id,mode:"live",fetchedAt:new Date().toISOString(),period:{startDate:input.startDate,endDate:input.endDate},funnelTable:data.funnelTable,funnelVisualization:data.funnelVisualization,quota:data.propertyQuota,warnings:["Experimental Google v1alpha method; sampling metadata may be present. These are aggregate sequential user journeys, not ratios of unrelated event counts."]};
 },
 async report(i:GaInput){const body=gaBody(i),id=await authorize(i.propertyId),r=await call<GaResponse>(base(id)+":runReport",body);const rows=r.rows??[],count=r.rowCount??rows.length;return {source:"ga4",mode:"live",propertyId:id,fetchedAt:new Date().toISOString(),period:{startDate:i.startDate,endDate:i.endDate},dimensions:i.dimensions,metrics:i.metrics,rows,dimensionHeaders:r.dimensionHeaders,metricHeaders:r.metricHeaders,metadata:r.metadata,quota:r.propertyQuota,pagination:{rowCount:count,offset:i.offset,nextOffset:rows.length&&i.offset+rows.length<count&&i.offset+rows.length<=100000?i.offset+rows.length:null},warnings:["Provider metric values are strings. GA4 users are not additive across days or dimensions. Check metadata for thresholding and data loss."]};},
 async metadata(value:string){const id=await authorize(value);const r=await call<{dimensions?:{apiName?:string}[];metrics?:{apiName?:string}[]}>(base(id)+"/metadata");return {propertyId:id,dimensions:r.dimensions?.filter(x=>GA_DIM.includes(x.apiName as typeof GA_DIM[number])),metrics:r.metrics?.filter(x=>GA_MET.includes(x.apiName as typeof GA_MET[number]))};},
 async realtime(value:string,dimensions:string[],metrics:string[],limit:number){fields(dimensions,RT_DIM,0,4);fields(metrics,RT_MET,1,4);checkPage(limit,0);const id=await authorize(value);const r=await call<GaResponse>(base(id)+":runRealtimeReport",{dimensions:dimensions.map(name=>({name})),metrics:metrics.map(name=>({name})),limit,returnPropertyQuota:true});return {source:"ga4",mode:"live",propertyId:id,fetchedAt:new Date().toISOString(),dimensions,metrics,rows:r.rows??[],rowCount:r.rowCount,quota:r.propertyQuota,warnings:["Realtime estimates; standard properties usually cover the last 30 minutes."]};}
 };
}
export const SC_DIM=["query","page","date","country","device","searchAppearance"] as const;
export const SC_TYPES=["web","image","video","news","discover","googleNews"] as const;
export const SC_OPS=["equals","notEquals","contains","notContains","includingRegex","excludingRegex"] as const;
type ScFilter={dimension:typeof SC_DIM[number];operator:typeof SC_OPS[number];expression:string};
type ScInput={siteUrl:string;startDate:string;endDate:string;dimensions:string[];type:typeof SC_TYPES[number];filters?:ScFilter[];dataState:"final"|"all";limit:number;offset:number};
export function scBody(i:ScInput){
 checkPeriod(i.startDate,i.endDate,500);checkPage(i.limit,i.offset);fields(i.dimensions,SC_DIM,0,4);
 const f=i.filters??[];if(f.length>5||f.some(x=>!SC_DIM.includes(x.dimension)||!SC_OPS.includes(x.operator)||!x.expression||x.expression.length>1000))throw new ReportError("invalid_filter","Invalid GSC filter.");
 if(!SC_TYPES.includes(i.type)||!["all","final"].includes(i.dataState)||(["discover","googleNews"].includes(i.type)&&[...i.dimensions,...f.map(x=>x.dimension)].includes("query")))throw new ReportError("invalid_query","Unsupported GSC search type or dimension.");
 return {startDate:i.startDate,endDate:i.endDate,dimensions:i.dimensions,type:i.type,dataState:i.dataState,aggregationType:"auto",rowLimit:i.limit,startRow:i.offset,...(f.length?{dimensionFilterGroups:[{groupType:"and",filters:f}]}:{})};
}
type ScClient=Awaited<ReturnType<typeof createGscClient>>;
export function createScReports(clientProvider:()=>Promise<ScClient>=createGscClient){
 let cache:{until:number;rows:{siteUrl:string;permissionLevel:string|null}[]}|undefined;
 async function list(refresh=false){if(!refresh&&cache&&cache.until>Date.now())return cache.rows;const c=await clientProvider(),r=await c.sites.list({},{timeout:15000});const rows=(r.data.siteEntry??[]).filter(x=>x.siteUrl&&x.permissionLevel!=="siteUnverifiedUser").map(x=>({siteUrl:x.siteUrl!,permissionLevel:x.permissionLevel??null}));cache={until:Date.now()+60000,rows};return rows;}
 async function authorize(id:string){if(!(await list()).some(x=>x.siteUrl===id))throw new ReportError("forbidden_property","Property not visible to configured Google principal.");return clientProvider();}
 async function report(i:ScInput){const requestBody=scBody(i),c=await authorize(i.siteUrl),r=await c.searchanalytics.query({siteUrl:i.siteUrl,requestBody},{timeout:20000});const rows=(r.data.rows??[]).map(x=>({keys:x.keys??[],clicks:x.clicks??null,impressions:x.impressions??null,ctr:x.ctr??null,position:["discover","googleNews"].includes(i.type)?null:x.position??null}));return {source:"gsc",mode:"live",siteUrl:i.siteUrl,fetchedAt:new Date().toISOString(),period:{startDate:i.startDate,endDate:i.endDate},timeZone:"America/Los_Angeles",type:i.type,dataState:i.dataState,dimensions:i.dimensions,rows,aggregation:r.data.responseAggregationType,pagination:{offset:i.offset,nextOffset:rows.length===i.limit&&i.offset+rows.length<=100000?i.offset+rows.length:null},coverage:i.dimensions.length?"top_rows_only":"provider_aggregate",warnings:["GSC may omit anonymized queries and low-ranking rows. Do not sum overlapping properties or infer totals from top rows. CTR is a fraction."]};}
 return {list,report,
 async compare(i:Omit<ScInput,"dimensions"|"limit"|"offset">,previousStart:string,previousEnd:string){checkPeriod(previousStart,previousEnd,500);const current=await report({...i,dimensions:[],limit:1,offset:0}),previous=await report({...i,startDate:previousStart,endDate:previousEnd,dimensions:[],limit:1,offset:0});const a=current.rows[0],b=previous.rows[0];const delta=(k:"clicks"|"impressions"|"ctr"|"position")=>a?.[k]!=null&&b?.[k]!=null?a[k]!-b[k]!:null;return {current,previous,delta:{clicks:delta("clicks"),impressions:delta("impressions"),ctr:delta("ctr"),position:delta("position")}};},
 async sitemaps(siteUrl:string){const c=await authorize(siteUrl),r=await c.sitemaps.list({siteUrl},{timeout:15000});return {source:"gsc",siteUrl,fetchedAt:new Date().toISOString(),rows:r.data.sitemap??[]};},
 async inspect(siteUrl:string,url:string){if(!withinProperty(siteUrl,url))throw new ReportError("invalid_url","URL must belong to selected property.");const c=await authorize(siteUrl),r=await c.urlInspection.index.inspect({requestBody:{siteUrl,inspectionUrl:url,languageCode:"en-US"}},{timeout:20000});return {source:"gsc",siteUrl,url,fetchedAt:new Date().toISOString(),indexStatus:r.data.inspectionResult?.indexStatusResult??null};}
 };
}
