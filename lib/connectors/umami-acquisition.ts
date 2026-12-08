import {umamiConfig} from "./umami-reports";
import {aggregate,CHANNELS,type Channel,type AcquisitionRow} from "./store-acquisition";

export function parseUmamiAcquisition(payload:unknown):AcquisitionRow[]{
 if(!Array.isArray(payload))throw new Error("Unrecognized Umami event values response");
 if(payload.length>=100)throw new Error("Umami returned a potentially truncated channel breakdown");
 const seen=new Set<string>();
 const rows:AcquisitionRow[]=[];
 for(const raw of payload){
  if(!raw||typeof raw!=="object")throw new Error("Invalid Umami event value");
  const {value,total}=raw as {value?:unknown;total?:unknown};
  if(typeof value!=="string"||!CHANNELS.includes(value as Channel)||typeof total!=="number"||!Number.isSafeInteger(total)||total<0||seen.has(value))throw new Error("Invalid or duplicate Umami acquisition channel");
  seen.add(value);
  rows.push({channel:value as Channel,provider:"umami",metric:"web_store_clicks",campaign:"",source:"app_acquisition_store_click",value:total});
 }
 return aggregate(rows);
}

export async function fetchUmamiAcquisition(websiteId:string,start:string,end:string,request:typeof fetch=fetch){
 if(!/^[a-zA-Z0-9_-]{1,100}$/.test(websiteId))throw new Error("Invalid Umami website ID");
 const config=umamiConfig(),base=new URL(config.baseUrl);
 if(!["https:","http:"].includes(base.protocol)||base.username||base.password||base.search||base.hash)throw new Error("Invalid Umami base URL");
 const cloud=base.hostname==="api.umami.is"||base.hostname==="cloud.umami.is";
 if(cloud&&base.protocol!=="https:")throw new Error("Umami Cloud requires HTTPS");
 const root=base.href.replace(/\/$/,""),prefix=/\/(?:api|v1)$/.test(root)?"":"/api";
 const u=new URL(root+prefix+"/websites/"+encodeURIComponent(websiteId)+"/event-data/values");
 const params={startAt:String(Date.parse(start)),endAt:String(Date.parse(end)+86400000-1),eventName:"app_acquisition_store_click",propertyName:"channel"};
 for(const [k,v] of Object.entries(params))u.searchParams.set(k,v);
 const response=await request(u,{headers:{Accept:"application/json",...(cloud?{"x-umami-api-key":config.apiKey}:{Authorization:"Bearer "+config.apiKey})},signal:AbortSignal.timeout(15000),redirect:"error"});
 if(!response.ok)throw new Error("Umami acquisition report HTTP "+response.status);
 return parseUmamiAcquisition(await response.json());
}
