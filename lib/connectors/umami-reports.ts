import { checkPeriod, ReportError } from "./analytics-reports";
import { readUmamiMetric } from "./umami";
export const UMAMI_DIMENSIONS=["page","referrer","browser","os","device","country","event"] as const;
type Dimension=typeof UMAMI_DIMENSIONS[number];
type Config={baseUrl:string;apiKey:string;version:"2"|"3"};
type Metric=number|{value?:number};
export function umamiConfig(env:NodeJS.ProcessEnv=process.env):Config{
 const apiKey=env.UMAMI_API_KEY?.trim(),baseUrl=env.UMAMI_BASE_URL?.trim()||"https://api.umami.is/v1";
 if(!apiKey)throw new ReportError("not_configured","Umami credentials not configured.");
 const version=env.UMAMI_API_VERSION??"3";
 if(version!=="2"&&version!=="3")throw new ReportError("not_configured","Set UMAMI_API_VERSION to 2 or 3.");
 return {baseUrl,apiKey,version};
}
export function createUmamiReports(config:Config,request:typeof fetch=fetch){
 const base=new URL(config.baseUrl);
 if(!["https:","http:"].includes(base.protocol)||base.username||base.password||base.search||base.hash)throw new ReportError("not_configured","Invalid Umami base URL.");
 const cloud=base.hostname==="api.umami.is"||base.hostname==="cloud.umami.is";
 if(cloud&&base.protocol!=="https:")throw new ReportError("not_configured","Umami Cloud requires HTTPS.");
 const root=base.href.replace(/\/$/,"");
 const prefix=/\/(?:api|v1)$/.test(root)?"":"/api";
 async function call(id:string,endpoint:"stats"|"metrics"|"active",params:Record<string,string>){
  if(!/^[a-zA-Z0-9_-]{1,100}$/.test(id))throw new ReportError("not_configured","Invalid configured Umami website ID.");
  const u=new URL(root+prefix+"/websites/"+encodeURIComponent(id)+"/"+endpoint);
  for(const [k,v] of Object.entries(params))u.searchParams.set(k,v);
  const r=await request(u,{headers:{Accept:"application/json",...(cloud?{"x-umami-api-key":config.apiKey}:{Authorization:"Bearer "+config.apiKey})},signal:AbortSignal.timeout(15000),redirect:"error"});
  if(!r.ok){await r.body?.cancel();throw new ReportError(r.status===401||r.status===403?"forbidden_property":r.status===429?"rate_limited":"upstream_error","Umami HTTP "+r.status);}
  return await r.json() as unknown;
 }
 function params(start:string,end:string){checkPeriod(start,end,366);return {startAt:String(Date.parse(start)),endAt:String(Date.parse(end)+86400000-1)};}
 const value=(x:unknown)=>{const n=readUmamiMetric(x as Metric|undefined);return typeof n==="number"&&Number.isFinite(n)?n:null;};
 return {
  async stats(id:string,start:string,end:string){
   const x=await call(id,"stats",params(start,end));
   if(!x||typeof x!=="object"||Array.isArray(x))throw new ReportError("upstream_error","Unexpected Umami stats response.");
   const r=x as Record<string,unknown>,metrics={visitors:value(r.visitors),visits:value(r.visits),pageviews:value(r.pageviews??r.views),bounces:value(r.bounces),totalTimeSeconds:value(r.totaltime)};
   if(Object.values(metrics).every(v=>v===null))throw new ReportError("upstream_error","Umami returned no recognized metrics.");
   return {source:"umami",mode:"live",period:{startDate:start,endDate:end,timeZone:"UTC"},fetchedAt:new Date().toISOString(),metrics,warnings:["Visitors are unique for the requested period; do not sum daily unique visitors."]};
  },
  async breakdown(id:string,start:string,end:string,dimension:Dimension,limit:number){
   if(!UMAMI_DIMENSIONS.includes(dimension)||!Number.isInteger(limit)||limit<1||limit>200)throw new ReportError("invalid_query","Invalid breakdown.");
   const type=dimension==="page"?(config.version==="2"?"url":"path"):dimension;
   const data=await call(id,"metrics",{...params(start,end),type,limit:String(limit)});
   if(!Array.isArray(data))throw new ReportError("upstream_error","Unexpected Umami metrics response.");
   const rows=data.slice(0,limit).flatMap((r:unknown)=>{if(!r||typeof r!=="object")return [];const x=r as Record<string,unknown>;return (typeof x.x==="string"||x.x===null)&&typeof x.y==="number"&&Number.isFinite(x.y)?[{label:typeof x.x==="string"?x.x.split(/[?#]/)[0].slice(0,300):null,value:x.y}]:[];});
   if(data.length&&!rows.length)throw new ReportError("upstream_error","Unrecognized Umami breakdown format.");
   return {source:"umami",mode:"live",dimension,period:{startDate:start,endDate:end,timeZone:"UTC"},rows,fetchedAt:new Date().toISOString(),warnings:["Ranked provider metric counts; not necessarily unique visitors. URL query strings and fragments omitted."]};
  },
  async active(id:string){const data=await call(id,"active",{});const row:unknown=Array.isArray(data)?data[0]:data;const r=row&&typeof row==="object"?row as Record<string,unknown>:{};const visitors=value(r.visitors??r.x);if(visitors===null)throw new ReportError("upstream_error","Unrecognized Umami active response.");return {source:"umami",mode:"live",visitors,fetchedAt:new Date().toISOString(),warnings:["Provider realtime window."]};}
 };
}
