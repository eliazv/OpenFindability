/** RevenueCat chart summaries, separate from GA4 client events. */
const stores=["App Store","Play Store","Stripe"] as const;
type Store=typeof stores[number];
type ChartName="trial_conversion_rate"|"actives_new"|"refund_rate"|"revenue";
type ChartResult={name:ChartName;status:"available"|"unavailable";payload?:unknown};
export type RevenueCatChartSummary={
  schemaVersion:1;
  startDate:string;
  snapshotDate:string;
  charts:ChartResult[];
};
export type RevenueCatStoreSummary={
  store:Store; trialStarts:number|null; completedTrials:number|null;
  conversions:number|null; directSubscriptions:number|null; refunds:number|null;
  revenue:number|null; currency:string|null;
};

const object=(value:unknown):Record<string,unknown>|null =>
  value!==null&&typeof value==="object"&&!Array.isArray(value)?value as Record<string,unknown>:null;
function nested(value:unknown,...keys:string[]):unknown {
  let current=value;
  for(const key of keys)current=object(current)?.[key];
  return current;
}
function amount(value:unknown):number|null{
  return typeof value==="number"&&Number.isFinite(value)?value:null;
}
function count(value:unknown):number|null{
  const n=amount(value);
  return n!==null&&Number.isSafeInteger(n)&&n>=0?n:null;
}
const isDate=(v:unknown):v is string=>typeof v==="string"&&/^\d{4}-\d{2}-\d{2}$/.test(v);

export function revenueCatStoreSummary(raw:unknown) {
  const block=object(nested(raw,"_openfindability","productRevenueCatCharts"));
  if(!block||block.schemaVersion!==1||!isDate(block.startDate)||!isDate(block.snapshotDate)||!Array.isArray(block.charts))return null;
  const charts=block.charts as unknown[];
  const chart=(name:ChartName)=>charts.find((item:unknown)=>nested(item,"name")===name&&nested(item,"status")==="available");
  const metric=(name:ChartName,store:Store,key:string)=>nested(chart(name),"payload","summary","total",store,key);
  const currencyValue=nested(chart("revenue"),"payload","yaxis_currency")
    ?? nested(chart("revenue"),"payload","currency");
  const currency=typeof currencyValue==="string"&&/^[A-Z]{3}$/.test(currencyValue)?currencyValue:null;
  const rows:RevenueCatStoreSummary[]=stores.map(store=>({
    store,
    trialStarts:count(metric("trial_conversion_rate",store,"Trial Starts")),
    completedTrials:count(metric("trial_conversion_rate",store,"Completed Trials")),
    conversions:count(metric("trial_conversion_rate",store,"Conversions")),
    directSubscriptions:count(metric("actives_new",store,"Direct Subscriptions")),
    refunds:count(metric("refund_rate",store,"Refunded Transactions")),
    revenue:amount(metric("revenue",store,"Revenue")),
    currency,
  }));
  return {startDate:block.startDate,snapshotDate:block.snapshotDate,rows,
    unavailable:(block.charts as unknown[]).filter(x=>nested(x,"status")!=="available").length};
}

export async function collectRevenueCatProductCharts(projectId:string, apiKey:string, date:string, fetcher:typeof fetch=fetch):Promise<RevenueCatChartSummary>{
  const startDate=date.slice(0,4)+"-01-01";
  const names:ChartName[]=["trial_conversion_rate","actives_new","refund_rate","revenue"];
  const charts=await Promise.all(names.map(async (name):Promise<ChartResult>=>{
    try{
      // Charts API uses resolution IDs (2 = month), not display names.
      // Bound both ends explicitly; summary-only responses avoid storing the
      // unnecessary series. Provider charts use UTC, independently of GA4.
      const query=new URLSearchParams({resolution:"2",segment:"store",start_date:startDate,end_date:date,aggregate:"total"});
      const response=await fetcher("https://api.revenuecat.com/v2/projects/"+encodeURIComponent(projectId)+"/charts/"+name+"?"+query,{
        headers:{Accept:"application/json",Authorization:"Bearer "+apiKey},
        signal:AbortSignal.timeout(15000),redirect:"error",
      });
      if(!response.ok)return {name,status:"unavailable"};
      const payload:unknown=await response.json();
      if(!object(payload)||!object(nested(payload,"summary","total")))return {name,status:"unavailable"};
      return {name,status:"available",payload};
    }catch{return {name,status:"unavailable"};}
  }));
  return {schemaVersion:1,startDate,snapshotDate:date,charts};
}
