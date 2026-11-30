import {monthBounds,revenueSchema,type MonthlyRevenue} from "./model";
import type {Project} from "@/lib/types";
import {z} from "zod";
/** Missing Ads is zero only when the complete channel sum reconciles to the total. */
export function revenueCatAdsEvidence(payload:unknown,expectedProceeds:number):number|null{
 const parsed=z.object({yaxis_currency:z.literal('EUR'),user_selectors:z.object({revenue_type:z.literal('proceeds')}),unsupported_params:z.record(z.string(),z.unknown()).nullish(),summary:z.object({total:z.record(z.string(),z.object({Proceeds:z.number().finite()}))})}).safeParse(payload);
 if(!parsed.success)return null;
 const p=parsed.data;
 if(p.unsupported_params&&Object.values(p.unsupported_params).some(v=>Array.isArray(v)?v.length>0:!!v))return null;
 const totals=p.summary.total;
 const keys=Object.keys(totals);
 if(keys.some(k=>!['Total','Subscriptions','One-Time Purchases','Ads'].includes(k)))return null;
 const total=totals.Total?.Proceeds;
 if(typeof total!=='number'||!Number.isFinite(total)||Math.abs(total-expectedProceeds)>.02)return null;
 const channels=keys.filter(k=>k!=='Total');
 if(!channels.length||channels.some(k=>typeof totals[k]?.Proceeds!=='number'||!Number.isFinite(totals[k].Proceeds)))return null;
 if(Math.abs(channels.reduce((s,k)=>s+totals[k].Proceeds,0)-total)>.02)return null;
 return totals.Ads?.Proceeds??0;
}
export async function collectMonthlyRevenue(project:Project,month:string,through:string,fetcher:typeof fetch=fetch):Promise<{row:MonthlyRevenue;rawJson:unknown}>{
 const bounds=monthBounds(month),end=through<bounds.to?through:bounds.to;
 if(end<bounds.from)throw new Error("Periodo futuro");
 const key=project.revenueCatApiKey||process.env.REVENUECAT_API_KEY;
 if(!key||!project.revenueCatProjectId)throw new Error("RevenueCat non configurato");
 const read=async(type:"revenue"|"proceeds")=>{
  const query=new URLSearchParams({start_date:bounds.from,end_date:end,currency:"EUR",revenue_type:type});
  const response=await fetcher("https://api.revenuecat.com/v2/projects/"+encodeURIComponent(project.revenueCatProjectId!)+"/metrics/revenue?"+query,{headers:{Authorization:"Bearer "+key,Accept:"application/json"},signal:AbortSignal.timeout(20000)});
  if(!response.ok)throw new Error("RevenueCat mensile: HTTP "+response.status);
  const p=await response.json();
  if(p.start_date!==bounds.from||p.end_date!==end||p.currency!=="EUR"||p.revenue_type!==type||typeof p.value!=="number"||!Number.isFinite(p.value))throw new Error("Periodo, valuta o definizione RevenueCat inattesi");
  return p;
 };
 const [gross,proceeds]=await Promise.all([read("revenue"),read("proceeds")]);
 let channelEvidence:unknown=null,ads:number|null=null;
 try{
  const query=new URLSearchParams({start_date:bounds.from,end_date:end,currency:'EUR',selectors:JSON.stringify({revenue_type:'proceeds'}),segment:'channel',resolution:'2',aggregate:'total'});
  const response=await fetcher("https://api.revenuecat.com/v2/projects/"+encodeURIComponent(project.revenueCatProjectId!)+"/charts/revenue?"+query,{headers:{Authorization:'Bearer '+key,Accept:'application/json'},signal:AbortSignal.timeout(15000)});
  channelEvidence=response.ok?await response.json():{status:response.status};
  ads=revenueCatAdsEvidence(channelEvidence,proceeds.value);
 }catch{channelEvidence={status:'unavailable'};}
 return {row:revenueSchema.parse({projectSlug:project.slug,month,channel:"purchases",grossEur:Math.round((gross.value-(ads??0))*100)/100,proceedsEur:Math.round((proceeds.value-(ads??0))*100)/100,adsExcluded:ads!==null,reconciled:false,source:"RevenueCat",through:end}),rawJson:{gross,proceeds,channelEvidence,excludedAdsEur:ads}};
}
