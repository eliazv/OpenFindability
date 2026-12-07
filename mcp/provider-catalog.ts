import Database from "better-sqlite3";
import { checkPeriod, ReportError } from "@/lib/connectors/analytics-reports";
import type { Project } from "@/lib/types";

export const SOURCES=["gsc","ga4","umami","revenuecat","admob","adsense","play_console","aso","play_vitals","play_stats","asc_analytics","ga4_landing","pagespeed","crux","bing_webmaster","cloudflare_ai","clarity"] as const;
export type ProviderSource=typeof SOURCES[number];
// Fixed SELECT lists only; never expose keys, notes, raw payloads or personal finance.
const DETAILS={
 admob_mediation:{table:"admob_mediation_metrics",fields:"date,ad_source_name AS adSource,format,ad_requests AS adRequests,matched_requests AS matchedRequests,impressions,clicks,estimated_earnings AS estimatedEarnings,currency,created_at AS fetchedAt",date:"date"},
 play_installs:{table:"play_install_stats",fields:"date,installs,uninstalls,active_device_installs AS activeDeviceInstalls,user_installs AS userInstalls,user_uninstalls AS userUninstalls,install_events AS installEvents,uninstall_events AS uninstallEvents,created_at AS fetchedAt",date:"date"},
 play_vitals:{table:"play_vitals_metrics",fields:"date,crash_rate AS crashRate,anr_rate AS anrRate,created_at AS fetchedAt",date:"date"},
 ios_analytics:{table:"asc_analytics_metrics",fields:"date,downloads,retention_day1 AS retentionDay1,retention_day7 AS retentionDay7,retention_day28 AS retentionDay28,created_at AS fetchedAt",date:"date"},
 aso_keywords:{table:"app_keywords",fields:"date,keyword,country,popularity_score AS popularity,difficulty_score AS difficulty,opportunity_score AS opportunity,app_rank AS rank,created_at AS fetchedAt",date:"date"},
 ga4_landing:{table:"ga4_landing_metrics",fields:"date,hostname,landing_page AS landingPage,channel,source_medium AS sourceMedium,device,sessions,engaged_sessions AS engagedSessions,key_events AS keyEvents,session_key_event_rate AS sessionKeyEventRate,time_zone AS timeZone,fetched_at AS fetchedAt",date:"date"},
 web_performance:{table:"web_performance_metrics",fields:"date,source,url,scope,device,status,lcp_ms AS lcpMs,inp_ms AS inpMs,cls,fcp_ms AS fcpMs,tbt_ms AS tbtMs,performance_score AS performanceScore,fetched_at AS fetchedAt",date:"date"},
 seo_geo:{table:"seo_geo_observations",fields:"source,kind,window_start AS windowStart,window_end AS windowEnd,grain,metrics AS safeNumericInput,fetched_at AS fetchedAt",date:"substr(window_end,1,10)"},
 review_ratings:{table:"app_reviews",fields:"date,rating,language,app_version_name AS appVersion,thumbs_up AS thumbsUp,created_at AS fetchedAt",date:"date"},
} as const;
export const DETAIL_TYPES=["admob_mediation","play_installs","play_vitals","ios_analytics","aso_keywords","ga4_landing","web_performance","seo_geo","review_ratings"] as const;
export type DetailType=typeof DETAIL_TYPES[number];
export function createProviderCatalog(path:string,allowed?:ReadonlySet<string>){
 function read<T>(fn:(db:Database.Database)=>T):T{
  const db=new Database(path,{readonly:true,fileMustExist:true});
  try{db.pragma("query_only = ON");db.pragma("busy_timeout = 5000");return fn(db);}finally{db.close();}
 }
 function project(db:Database.Database,slug:string):Project{
  if(allowed&&!allowed.has(slug))throw new ReportError("unknown_project","Project not available.");
  const row=db.prepare("SELECT id,slug,name,type,created_at AS createdAt,updated_at AS updatedAt,umami_website_id AS umamiWebsiteId,revenue_cat_project_id AS revenueCatProjectId,admob_app_id AS admobAppId,admob_app_id_ios AS admobAppIdIos,adsense_site_domain AS adsenseSiteDomain FROM projects WHERE slug=?").get(slug) as Project|undefined;
  if(!row)throw new ReportError("unknown_project","Project not available.");return row;
 }
 const warnings=["Missing days are unknown, not zero. Daily visitors/users are not additive across a period. RevenueCat overview revenue is rolling; MRR/subscribers are point-in-time. Never sum them across days. Keep currencies separate."];
 function period(start:string,end:string){checkPeriod(start,end,366);return {startDate:start,endDate:end};}
 return {
  project:(slug:string)=>read(db=>project(db,slug)),
  inventory:()=>read(db=>(db.prepare("SELECT slug,name FROM projects ORDER BY slug").all() as {slug:string;name:string}[]).filter(p=>!allowed||allowed.has(p.slug)).map(p=>{const x=project(db,p.slug);return {...p,configured:{umami:!!x.umamiWebsiteId,revenuecat:!!x.revenueCatProjectId,admob:!!(x.admobAppId||x.admobAppIdIos),adsense:!!x.adsenseSiteDomain},coverage:db.prepare("SELECT source,MIN(date) AS firstDate,MAX(date) AS lastDate,COUNT(*) AS days,MAX(created_at) AS fetchedAt FROM metric_snapshots WHERE project_id=? GROUP BY source").all(x.id)};})),
  daily(slug:string,source:ProviderSource,start:string,end:string){
   if(!SOURCES.includes(source))throw new ReportError("invalid_source","Unsupported source.");
   const range=period(start,end);
   return read(db=>{const p=project(db,slug);const rows=db.prepare("SELECT date,clicks,impressions,ctr,avg_position AS avgPosition,visitors,pageviews,sessions,key_events AS keyEvents,avg_rating AS avgRating,total_reviews AS totalReviews,revenue,mrr,active_subscribers AS activeSubscribers,active_trials AS activeTrials,new_customers AS newCustomers,ad_requests AS adRequests,currency,created_at AS fetchedAt FROM metric_snapshots WHERE project_id=? AND source=? AND date BETWEEN ? AND ? ORDER BY date").all(p.id,source,start,end);
    return {slug,source,mode:"cache",period:range,rows,coverage:{days:rows.length,expectedDays:(Date.parse(end)-Date.parse(start))/86400000+1},warnings};});
  },
  detail(slug:string,kind:DetailType,start:string,end:string,limit:number,offset:number){
   const range=period(start,end);
   if(!DETAIL_TYPES.includes(kind)||!Number.isInteger(limit)||limit<1||limit>200||!Number.isInteger(offset)||offset<0||offset>100000)throw new ReportError("invalid_detail","Invalid detail or pagination.");
   const d=DETAILS[kind];
   return read(db=>{const p=project(db,slug);const rows=db.prepare("SELECT "+d.fields+" FROM "+d.table+" WHERE project_id=? AND "+d.date+" BETWEEN ? AND ? ORDER BY "+d.date+" DESC,id LIMIT ? OFFSET ?").all(p.id,start,end,limit+1,offset);
    return {slug,kind,mode:"cache",period:range,rows:rows.slice(0,limit).map(row=>{
      if(kind!=="seo_geo")return row;
      const {safeNumericInput,...safe}=row as Record<string,unknown>;
      let values:Record<string,unknown>={};try{values=JSON.parse(String(safeNumericInput))??{};}catch{}
      const metrics=Object.fromEntries(Object.entries(values).filter(([k,v])=>/^[A-Za-z][A-Za-z0-9_]{0,50}$/.test(k)&&typeof v==="number"&&Number.isFinite(v)).slice(0,40));
      return {...safe,metrics};
    }),nextOffset:rows.length>limit?offset+limit:null,warnings:[...warnings,"Detail rows may overlap, and absence is not zero. Mediation is not additive to network revenue. GEO observations may have overlapping windows."]};});
  },
  summary(slugs:string[]|undefined,start:string,end:string,limit:number,offset:number){
   const range=period(start,end);
   if(!Number.isInteger(limit)||limit<1||limit>50||!Number.isInteger(offset)||offset<0||offset>10000)throw new ReportError("invalid_query","Invalid project pagination.");
   return read(db=>{
    const candidates=slugs?Array.from(new Set(slugs)).map(s=>project(db,s)): (db.prepare("SELECT slug FROM projects ORDER BY slug").all() as {slug:string}[]).filter(p=>!allowed||allowed.has(p.slug)).map(p=>project(db,p.slug));
    const page=candidates.slice(offset,offset+limit);
    const expectedDays=(Date.parse(end)-Date.parse(start))/86400000+1;
    const aggregates=db.prepare(`SELECT source,currency,COUNT(DISTINCT date) AS observedDays,MIN(date) AS firstDate,MAX(date) AS lastDate,
     CASE WHEN source='gsc' THEN SUM(clicks) END AS clicks,
     CASE WHEN source='gsc' THEN SUM(impressions) END AS impressions,
     CASE WHEN source IN ('ga4','umami') THEN SUM(pageviews) END AS pageviews,
     CASE WHEN source='ga4' THEN SUM(sessions) END AS sessions,
     CASE WHEN source='ga4' THEN SUM(key_events) END AS keyEvents,
     CASE WHEN source IN ('admob','adsense') AND currency IS NOT NULL AND TRIM(currency)<>'' THEN SUM(revenue) END AS advertisingRevenue
     FROM metric_snapshots WHERE project_id=? AND date BETWEEN ? AND ? GROUP BY source,currency ORDER BY source,currency`);
    const snapshots=db.prepare(`SELECT date,currency,mrr,active_subscribers AS activeSubscribers,active_trials AS activeTrials,revenue AS rollingRevenue
     FROM metric_snapshots WHERE project_id=? AND source='revenuecat' AND date BETWEEN ? AND ?
     AND date=(SELECT MAX(date) FROM metric_snapshots WHERE project_id=? AND source='revenuecat' AND date BETWEEN ? AND ?) ORDER BY currency`);
    return {mode:"cache",period:range,expectedDays,projects:page.map(p=>({slug:p.slug,name:p.name,sources:aggregates.all(p.id,start,end),revenueCatLatest:snapshots.all(p.id,start,end,p.id,start,end)})),nextOffset:offset+limit<candidates.length?offset+limit:null,warnings:[...warnings,"Source totals are observed rows only; incomplete coverage is not a full-period total. Never combine overlapping providers, projects or currencies. RevenueCat values are latest observations within the requested period. No net profit, tax, or cohort estimate is implied."]};
   });
  },
  status(slug:string){return read(db=>{const p=project(db,slug);return {slug,mode:"cache",rows:db.prepare("SELECT source,status,started_at AS startedAt,finished_at AS finishedAt FROM connector_runs WHERE project_id=? ORDER BY started_at DESC LIMIT 50").all(p.id)};});},
  opportunities(slug:string,limit:number){return read(db=>{const p=project(db,slug);return {slug,mode:"cache",rows:db.prepare("SELECT type,title,severity,score,detected_at AS detectedAt FROM opportunities WHERE project_id=? AND status='open' ORDER BY score DESC LIMIT ?").all(p.id,Math.min(100,Math.max(1,limit)))};});}
 };
}
export type ProviderCatalog=ReturnType<typeof createProviderCatalog>;
