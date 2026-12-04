import Database from "better-sqlite3";
import { checkPeriod, ReportError } from "@/lib/connectors/analytics-reports";

export type AnalyticsProject={slug:string;name:string;gscProperty:string|null;ga4PropertyId:string|null;websiteUrl:string|null;type:string};
export function createReadOnlyCatalog(path:string,allowed?:ReadonlySet<string>){
 function read<T>(fn:(db:Database.Database)=>T):T{
  const db=new Database(path,{readonly:true,fileMustExist:true});
  try{db.pragma("query_only = ON");db.pragma("busy_timeout = 5000");return fn(db);}finally{db.close();}
 }
 return {
  projects:()=>read(db=>db.prepare("SELECT slug,name,gsc_property AS gscProperty,ga4_property_id AS ga4PropertyId,website_url AS websiteUrl,type FROM projects ORDER BY slug").all() as AnalyticsProject[]).filter(p=>!allowed||allowed.has(p.slug)),
  daily(slug:string,start:string,end:string,source:"ga4"|"gsc"|"umami"){
   if(allowed&&!allowed.has(slug))throw new ReportError("unknown_project","Project not available.");
   checkPeriod(start,end,730);
   return read(db=>{
    const project=db.prepare("SELECT id FROM projects WHERE slug = ?").get(slug) as {id:string}|undefined;
    if(!project)throw new ReportError("unknown_project","Project not found.");
    const rows=db.prepare("SELECT date,clicks,impressions,ctr,avg_position AS avgPosition,visitors,pageviews,sessions,key_events AS keyEvents,created_at AS fetchedAt FROM metric_snapshots WHERE project_id=? AND source=? AND date BETWEEN ? AND ? ORDER BY date").all(project.id,source,start,end);
    return {source,slug,mode:"cache",period:{startDate:start,endDate:end},rows,coverage:{days:rows.length,expectedDays:(Date.parse(end)-Date.parse(start))/86400000+1},warnings:["Missing days are not zero. Daily GA4 users are not unique period users. Umami and GA4 are separate sources."]};
   });
  }
 };
}
export type AnalyticsCatalog=ReturnType<typeof createReadOnlyCatalog>;
