import {ga4AccessToken} from "./ga4";
import {aggregate,channelFor,type AcquisitionRow,type Metric} from "./store-acquisition";
type Report={rows?:{dimensionValues?:{value?:string}[];metricValues?:{value?:string}[]}[];rowCount?:number;metadata?:{subjectToThresholding?:boolean;dataLossFromOtherRow?:boolean}};
const native={filter:{fieldName:"platform",inListFilter:{values:["Android","iOS"],caseSensitive:false}}};
export async function ga4Acquisition(property:string,startDate:string,endDate:string,kind:"new"|"attribution"|"retention"|"self_report"):Promise<AcquisitionRow[]>{
 property=property.replace(/^properties\//,"");if(!/^\d+$/.test(property))throw new Error("Invalid GA4 property");
 const token=await ga4AccessToken();if(!token)throw new Error("GA4 credentials missing");
 const dates=[{startDate,endDate}];const android={filter:{fieldName:"platform",stringFilter:{matchType:"EXACT",value:"Android"}}};
 async function run(body:object){const r=await fetch(`https://analyticsdata.googleapis.com/v1beta/properties/${property}:runReport`,{method:"POST",headers:{Authorization:"Bearer "+token,"Content-Type":"application/json"},body:JSON.stringify(body),signal:AbortSignal.timeout(30000)});
 if(!r.ok)throw new Error("GA4 acquisition report unavailable: HTTP "+r.status);
 const data=await r.json() as Report;if(data.metadata?.subjectToThresholding||data.metadata?.dataLossFromOtherRow||(data.rowCount??0)!==(data.rows??[]).length)throw new Error("GA4 report thresholded or incomplete");
 return data.rows??[];}
 const value=(r:NonNullable<Report["rows"]>[number])=>{const v=r.metricValues?.[0]?.value;if(!v||!/^\d+$/.test(v)||!Number.isSafeInteger(Number(v)))throw new Error("Invalid GA4 count");return Number(v);};
 if(kind==="retention"){
  // D7 cohorts must have fully matured; do not infer retention from daily active users.
  if(Date.parse(endDate)+9*86400000>Date.now())throw new Error("D7 cohorts not fully mature");
  const cohortDates=[];for(let t=Date.parse(startDate);t<=Date.parse(endDate);t+=86400000)cohortDates.push(new Date(t).toISOString().slice(0,10));
  const output:AcquisitionRow[]=[];
  for(let i=0;i<cohortDates.length;i+=7){
   const rows=await run({dimensions:[{name:"cohort"},{name:"cohortNthDay"},{name:"customUser:acquisition_channel"},{name:"platform"}],metrics:[{name:"cohortActiveUsers"}],dimensionFilter:android,cohortSpec:{cohorts:cohortDates.slice(i,i+7).map(d=>({name:"d"+d.replace(/-/g,""),dimension:"firstSessionDate",dateRange:{startDate:d,endDate:d}})),cohortsRange:{granularity:"DAILY",startOffset:7,endOffset:7}},limit:10000});
   for(const r of rows){const dim=r.dimensionValues??[];if(Number(dim[1]?.value)!==7)continue;const channel=channelFor("",dim[2]?.value??"");output.push({channel,provider:"ga4",metric:"ga4_android_d7",campaign:"",source:"Android consented cohort D7",value:value(r)});}
  }
  return aggregate(output);
 }
 if(kind==="self_report"){
  const rows=await run({dateRanges:dates,dimensions:[{name:"customEvent:origin"},{name:"platform"}],metrics:[{name:"eventCount"}],dimensionFilter:{andGroup:{expressions:[native,{filter:{fieldName:"eventName",stringFilter:{matchType:"EXACT",value:"acquisition_self_report"}}}]}},limit:10000});
  return aggregate(rows.map(r=>{const origin=r.dimensionValues?.[0]?.value??"",platform=r.dimensionValues?.[1]?.value??"";const channel=origin==="store_search"?"store_search":channelFor("",origin);return {channel,provider:"ga4",metric:"ga4_self_report",campaign:origin==="passaparola"?"passaparola":origin==="other"?"other":"",source:platform==="Android"?"Android self-report":platform==="iOS"?"iOS self-report":"Other self-report",value:value(r)};}));
 }
 const dims=kind==="new"?["firstUserSource","firstUserMedium","firstUserCampaignName","platform"]:["customEvent:channel","customEvent:campaign","platform"];
 const rows=await run({dateRanges:dates,dimensions:dims.map(name=>({name})),metrics:[{name:kind==="new"?"newUsers":"eventCount"}],dimensionFilter:kind==="new"?native:{andGroup:{expressions:[android,{filter:{fieldName:"eventName",stringFilter:{matchType:"EXACT",value:"app_install_attribution"}}}]}},limit:100000});
 const metric:Metric=kind==="new"?"ga4_new_users":"ga4_android_attribution";
 return aggregate(rows.map(r=>{
 const d=(r.dimensionValues??[]).map(x=>x.value??"");const campaign=kind==="new"?d[2]:d[1],source=kind==="new"?d[0]:d[0],platform=d[d.length-1];
 return {channel:channelFor(campaign,source),provider:"ga4",metric,campaign:/^[a-zA-Z0-9_-]{1,40}$/.test(campaign)?campaign:"",source:platform==="Android"?"Android":platform==="iOS"?"iOS":"Other",value:value(r)};
 }));
}
