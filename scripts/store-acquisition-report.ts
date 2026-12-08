import "dotenv/config";
import { readFile,writeFile } from "node:fs/promises";
import {google} from "googleapis";
import {fetchPlayAcquisitionMonth} from "@/lib/connectors/play-gcs-stats";
import {fetchAppleAcquisitionMonth} from "@/lib/connectors/asc-acquisition";
import {fetchUmamiAcquisition} from "@/lib/connectors/umami-acquisition";
import {ga4Acquisition} from "@/lib/connectors/ga4-acquisition";
import {aggregate,parseAppleAcquisition,parsePlayAcquisition,summarize,CHANNEL_LABELS,type Channel,type AcquisitionRow} from "@/lib/connectors/store-acquisition";

async function main(){
 const args=process.argv.slice(2);
 const previous=new Date();previous.setUTCDate(1);previous.setUTCMonth(previous.getUTCMonth()-1);
 const month=args[0]==="--last-complete-month"?previous.toISOString().slice(0,7):args[0]??"";
 if(!/^\d{4}-(0[1-9]|1[0-2])$/.test(month))throw new Error("Usage: pnpm report:app-acquisition YYYY-MM [--write-sheet] [--allow-partial] [--play-csv FILE] [--asc-tsv FILE]");
 const option=(flag:string)=>{const index=args.indexOf(flag);if(index<0)return undefined;const value=args[index+1];if(!value||value.startsWith("--"))throw new Error(flag+" requires a value");return value;};
 const start=month+"-01",last=new Date(start+"T00:00:00Z");last.setUTCMonth(last.getUTCMonth()+1);last.setUTCDate(0);const end=last.toISOString().slice(0,10);
 if(end>=new Date().toISOString().slice(0,10))throw new Error("Use a closed calendar month.");
 const pkg=process.env.ACQUISITION_PLAY_PACKAGE??"com.eliazavatta.vitaromagna",app=process.env.ACQUISITION_ASC_APP_ID??"6791934142",ga=process.env.ACQUISITION_GA4_PROPERTY_ID??"546621587";
 const rows:AcquisitionRow[]=[];const status:Record<string,string>={};
 async function load(name:string,f:()=>Promise<AcquisitionRow[]>){try{const result=await f();if(!result.length){status[name]="no_data";return;}rows.push(...result);status[name]="available";}catch(e){const message=e instanceof Error?e.message:"unknown";status[name]="unavailable: "+(/^(Invalid|Missing|Expected|Set |Apple Analytics|Apple App Store|ASC segment|Play Cloud|Play traffic|GA4 credentials|GA4 acquisition|GA4 report|D7 cohorts|Umami acquisition|Umami credentials|Unrecognized|App Store Connect API)/.test(message)?message.split(/[\r\n]/)[0].split("?")[0].slice(0,140):"check configuration / provider response");}}
 await Promise.all([
 load("play",async()=>option("--play-csv")?parsePlayAcquisition((await readFile(option("--play-csv")!)).toString("utf8"),pkg,month):fetchPlayAcquisitionMonth(pkg,month)),
 load("apple",async()=>option("--asc-tsv")?parseAppleAcquisition(await readFile(option("--asc-tsv")!,"utf8"),app,month):fetchAppleAcquisitionMonth(app,month)),
 load("ga4_new_users",()=>ga4Acquisition(ga,start,end,"new")),
 load("ga4_android_attribution",()=>ga4Acquisition(ga,start,end,"attribution")),
 load("ga4_android_d7",()=>ga4Acquisition(ga,start,end,"retention")),
 ]);
 await load("ga4_self_report",()=>ga4Acquisition(ga,start,end,"self_report"));
 const clicks=option("--web-clicks-json");
 if(clicks)await load("umami",async()=>{const payload=JSON.parse(await readFile(clicks,"utf8")) as unknown;
 if(!Array.isArray(payload))throw new Error("Expected aggregate array");
 const {CHANNELS}=await import("@/lib/connectors/store-acquisition");
 return payload.map((r:{channel:unknown;value:unknown})=>{
 if(!CHANNELS.includes(r.channel as typeof CHANNELS[number])||typeof r.value!=="number"||!Number.isSafeInteger(r.value)||r.value<0)throw new Error("Invalid web-click aggregate");
 return {channel:r.channel as typeof CHANNELS[number],provider:"umami",metric:"web_store_clicks",campaign:"",source:"app_acquisition_store_click",value:r.value};
 });});
 else await load("umami",()=>{const website=process.env.ACQUISITION_UMAMI_WEBSITE_ID;if(!website)throw new Error("Set ACQUISITION_UMAMI_WEBSITE_ID");return fetchUmamiAcquisition(website,start,end);});
 const normalized=aggregate(rows),summary=summarize(normalized);
 const report={period:{start,end},status,rows:normalized,summary,notes:["Play listing acquisitions ≠ all installs; Apple detailed report may be privacy-adjusted; GA4 consented users/events separate, summed platform rows not unique people; D7 Android only; self-reported origins are detail only and not deterministic attribution. Blank means no visible data, not zero."]};
 const out=option("--out")??`app-acquisition-${month}.json`;await writeFile(out,JSON.stringify(report,null,2)+"\n");
 console.log(JSON.stringify({period:report.period,status,rows:normalized.length,output:out},null,2));
 if(!args.includes("--write-sheet"))return;
 if(!normalized.length||(!args.includes("--allow-partial")&&Object.values(status).some(s=>s.startsWith("unavailable"))))throw new Error("Refusing to overwrite Sheet with unavailable/partial report; inspect JSON, use --allow-partial deliberately.");
 const id=process.env.ACQUISITION_SHEET_ID;
 if(!id)throw new Error("Set ACQUISITION_SHEET_ID explicitly; share editor access with the service account.");
 const credentials=JSON.parse(process.env.GOOGLE_SERVICE_ACCOUNT_JSON||await readFile(process.env.GOOGLE_SERVICE_ACCOUNT_FILE??"","utf8"));
 const auth=new google.auth.GoogleAuth({credentials,scopes:["https://www.googleapis.com/auth/spreadsheets"]});
 const sheets=google.sheets({version:"v4",auth});
 const meta=await sheets.spreadsheets.get({spreadsheetId:id,fields:"sheets(properties(sheetId,title,gridProperties)" + ")"});
 const tab=meta.data.sheets?.find(s=>s.properties?.title==="Acquisizione")?.properties;
 if(tab?.sheetId===undefined||tab.sheetId===null)throw new Error("Acquisizione tab missing");
 const check=await sheets.spreadsheets.values.get({spreadsheetId:id,range:"Acquisizione!A1:H23"});
 // If the same month already contains a provider metric, do not erase it on a transient failure.
 if(check.data.values?.[1]?.[1]===start+" – "+end){const prior=check.data.values.slice(4,20);const names=["umami","play","apple","ga4_new_users","ga4_android_attribution","ga4_android_d7"];for(let i=0;i<names.length;i++){if(status[names[i]]!=="available"&&prior.some(r=>r[i+1]!==undefined&&r[i+1]!==""))throw new Error("Existing month has "+names[i]+" values but refresh is unavailable; previous snapshot preserved.");}}
 if(check.data.values?.[0]?.[0]!=="Acquisizione app – VitaRomagna"||check.data.values?.[22]?.[2]!=="Metrica"||summary.some((r,i)=>check.data.values?.[4+i]?.[0]!==CHANNEL_LABELS[r[0] as Channel]))throw new Error("Sheet layout changed, no write");
 const rowCount=tab.gridProperties?.rowCount??0;
 if(normalized.length+23>rowCount)throw new Error("Acquisizione tab needs more rows; no write");
 const cell=(x:unknown)=>x===null||x===undefined?{}:typeof x==="number"?{userEnteredValue:{numberValue:x}}:{userEnteredValue:{stringValue:String(x)}};
 const grid=(r0:number,r1:number,c0:number,c1:number)=>({sheetId:tab.sheetId!,startRowIndex:r0,endRowIndex:r1,startColumnIndex:c0,endColumnIndex:c1});
 const raw=normalized.map(r=>[r.channel,r.provider,r.metric,r.campaign,r.source,r.value,start,end]);
 // One atomic request; previous period snapshot is replaced only after explicit write.
 await sheets.spreadsheets.batchUpdate({spreadsheetId:id,requestBody:{requests:[
 {updateCells:{range:grid(1,2,1,2),rows:[{values:[cell(start+" – "+end)]}],fields:"userEnteredValue"}},
 {updateCells:{range:grid(4,20,1,8),rows:summary.map(r=>({values:[...r.slice(1).map(cell),cell("")]})),fields:"userEnteredValue"}},
 {updateCells:{range:grid(20,21,0,1),rows:[{values:[cell(Object.entries(status).map(([k,v])=>k+": "+v).join(" | "))]}],fields:"userEnteredValue"}},
 {updateCells:{range:grid(23,rowCount,0,8),rows:raw.map(r=>({values:r.map(cell)})),fields:"userEnteredValue"}}
 ]}});
 console.log("Sheet snapshot updated.");
}
main().catch(e=>{console.error(e instanceof Error?e.message:"Report failed");process.exitCode=1;});
