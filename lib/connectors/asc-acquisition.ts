import { gunzipSync } from "node:zlib";
import { getAscToken } from "./appstoreconnect";
import { requestAscJson } from "./asc-request";
import { aggregate, parseAppleAcquisition } from "./store-acquisition";
type Resource={id:string;attributes?:Record<string,unknown>};
type Page={data:Resource[];links?:{next?:string}};
/** Read-only: never creates Analytics requests. Exactly one complete monthly instance. */
export async function fetchAppleAcquisitionMonth(appId:string,month:string,instanceOverride?:string){
 if(!/^\d+$/.test(appId)||!/^\d{4}-(0[1-9]|1[0-2])$/.test(month))throw new Error("Invalid Apple app/month");
 const token=await getAscToken();
 async function list(path:string){const result:Resource[]=[];let next:string|undefined=path;const seen=new Set<string>();
 while(next){if(seen.has(next)||seen.size>=100)throw new Error("ASC pagination incomplete");seen.add(next);const page:Page=await requestAscJson<Page>(next,token);result.push(...page.data);next=page.links?.next;}return result;}
 const requests=await list(`/apps/${appId}/analyticsReportRequests?limit=50`);
 const ongoing=requests.find(r=>r.attributes?.accessType==="ONGOING");
 if(!ongoing)throw new Error("Apple Analytics ONGOING request missing; create in App Store Connect first");
 const reports=await list(`/analyticsReportRequests/${encodeURIComponent(ongoing.id)}/reports?limit=50`);
 const report=reports.find(r=>/^app store downloads.*detailed$/i.test(String(r.attributes?.name??"")));
 if(!report)throw new Error("Apple App Store Downloads Detailed report unavailable");
 const nextMonth=new Date(month+"-01T00:00:00Z");nextMonth.setUTCMonth(nextMonth.getUTCMonth()+1);
 const processing=nextMonth.toISOString().slice(0,7)+"-05";
 const query=new URLSearchParams({"filter[granularity]":"MONTHLY","filter[processingDate]":processing,limit:"50"});
 const instances=await list(`/analyticsReports/${encodeURIComponent(report.id)}/instances?${query}`);
 const instance=instanceOverride?instances.find(i=>i.id===instanceOverride):instances.length===1?instances[0]:undefined;
 if(!instance)throw new Error("Expected one monthly ASC instance for "+processing+"; no incomplete or ambiguous data imported");
 const segments=await list(`/analyticsReportInstances/${encodeURIComponent(instance.id)}/segments?limit=200`);
 if(!segments.length||new Set(segments.map(s=>s.id)).size!==segments.length)throw new Error("Missing or duplicate ASC segments");
 const rows=[];
 for(const segment of segments){
  const u=new URL(String(segment.attributes?.url??""));if(u.protocol!=="https:"||u.username||u.password)throw new Error("Invalid signed segment URL");
  // No bearer token on signed CDN downloads. Do not follow redirects.
  const response=await fetch(u,{signal:AbortSignal.timeout(60000),redirect:"error"});
  if(!response.ok)throw new Error("ASC segment download failed: HTTP "+response.status);
  const buffer=Buffer.from(await response.arrayBuffer());
  const tsv=buffer[0]===0x1f&&buffer[1]===0x8b?gunzipSync(buffer).toString("utf8"):buffer.toString("utf8");
  rows.push(...parseAppleAcquisition(tsv,appId,month));
 }
 return aggregate(rows);
}
