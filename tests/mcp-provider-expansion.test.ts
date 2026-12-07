import test from "node:test";
import assert from "node:assert/strict";
import { createUmamiReports } from "../lib/connectors/umami-reports";
import { createProviderCatalog } from "../mcp/provider-catalog";
import { registerProviderTools } from "../mcp/provider-tools";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import Database from "better-sqlite3";
import { mkdtempSync,rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

test("Umami private URL, v2/v3 mapping, aggregate stats and auth",async()=>{
 const urls:URL[]=[];
 const mock:typeof fetch=async(input,init)=>{const u=new URL(String(input));urls.push(u);assert.equal(new Headers(init?.headers).get("authorization"),"Bearer secret");assert.equal(init?.redirect,"error");return Response.json(u.pathname.endsWith("/stats")?{visitors:{value:12},visits:20,views:45}:{unused:true});};
 const api=createUmamiReports({baseUrl:"http://umami.internal/api",apiKey:"secret",version:"3"},mock);
 const r=await api.stats("website","2026-01-01","2026-01-07");
 assert.equal(r.metrics.visitors,12);assert.equal(r.metrics.pageviews,45);assert.equal(urls[0].pathname,"/api/websites/website/stats");
 assert.equal(urls[0].searchParams.get("endAt"),String(Date.parse("2026-01-08")-1));
 await assert.rejects(()=>api.stats("../other","2026-01-01","2026-01-07"));
 for(const version of ["2","3"] as const){
  const b=createUmamiReports({baseUrl:"https://umami.internal",apiKey:"secret",version},async(input)=>{assert.equal(new URL(String(input)).searchParams.get("type"),version==="2"?"url":"path");return Response.json([{x:"/private?token=secret",y:12}]);});
  assert.deepEqual((await b.breakdown("website","2026-01-01","2026-01-07","page",10)).rows,[{label:"/private",value:12}]);
 }
});
test("extended registry has only read tools and catalog excludes credentials",async()=>{
 const dir=mkdtempSync(join(tmpdir(),"of-provider-")),path=join(dir,"db");
 const db=new Database(path);
 db.exec("CREATE TABLE projects(id TEXT,slug TEXT,name TEXT,type TEXT,created_at TEXT,updated_at TEXT,umami_website_id TEXT,revenue_cat_project_id TEXT,admob_app_id TEXT,admob_app_id_ios TEXT,adsense_site_domain TEXT,revenue_cat_api_key TEXT); INSERT INTO projects VALUES('1','allowed','Allowed','web','','','website','rc',NULL,NULL,NULL,'SECRET'); INSERT INTO projects VALUES('2','denied','Denied','web','','',NULL,NULL,NULL,NULL,NULL,'SECRET');");
 db.close();
 const catalog=createProviderCatalog(path,new Set(["allowed"]));
 const server=new McpServer({name:"test",version:"1.0.0"}),client=new Client({name:"test",version:"1.0.0"});
 const [ct,st]=InMemoryTransport.createLinkedPair();
 try{assert.equal(JSON.stringify(catalog.project("allowed")).includes("SECRET"),false);assert.throws(()=>catalog.project("denied"));registerProviderTools(server,catalog,true);await server.connect(st);await client.connect(ct);const {tools}=await client.listTools();assert.ok(tools.some(t=>t.name==="get_revenuecat_overview"));assert.ok(tools.some(t=>t.name==="get_umami_breakdown"));assert.ok(tools.every(t=>t.annotations?.readOnlyHint===true));}
 finally{await client.close();await server.close();rmSync(dir,{recursive:true,force:true});}
});

test("project and portfolio summaries separate currency, rolling revenue and coverage",()=>{
 const dir=mkdtempSync(join(tmpdir(),"of-summary-")),path=join(dir,"db");
 try{
 const db=new Database(path);
 db.exec(`CREATE TABLE projects(id TEXT,slug TEXT,name TEXT,type TEXT,created_at TEXT,updated_at TEXT,umami_website_id TEXT,revenue_cat_project_id TEXT,admob_app_id TEXT,admob_app_id_ios TEXT,adsense_site_domain TEXT);
 INSERT INTO projects VALUES('1','allowed','Allowed','web','','',NULL,NULL,NULL,NULL,NULL),('2','denied','Denied','app','','',NULL,NULL,NULL,NULL,NULL);
 CREATE TABLE metric_snapshots(project_id TEXT,source TEXT,date TEXT,currency TEXT,clicks INTEGER,impressions INTEGER,pageviews INTEGER,sessions INTEGER,key_events INTEGER,revenue REAL,mrr REAL,active_subscribers INTEGER,active_trials INTEGER);
 INSERT INTO metric_snapshots VALUES
 ('1','gsc','2026-01-01',NULL,10,100,NULL,NULL,NULL,NULL,NULL,NULL,NULL),
 ('1','admob','2026-01-01','EUR',NULL,NULL,NULL,NULL,NULL,5,NULL,NULL,NULL),
 ('1','admob','2026-01-02','USD',NULL,NULL,NULL,NULL,NULL,6,NULL,NULL,NULL),
 ('1','revenuecat','2026-01-01','EUR',NULL,NULL,NULL,NULL,NULL,100,20,10,2),
 ('1','revenuecat','2026-01-02','EUR',NULL,NULL,NULL,NULL,NULL,110,22,11,3),
 ('2','gsc','2026-01-01',NULL,999,999,NULL,NULL,NULL,NULL,NULL,NULL,NULL);`);
 db.close();
 const c=createProviderCatalog(path,new Set(["allowed"]));
 const report=c.summary(undefined,"2026-01-01","2026-01-02",10,0);
 assert.equal(report.projects.length,1);assert.equal(report.expectedDays,2);
 const p=report.projects[0],rows=p.sources as Record<string,unknown>[];
 assert.equal(rows.find(r=>r.source==="gsc")?.observedDays,1);
 assert.equal(rows.find(r=>r.source==="gsc")?.clicks,10);
 assert.deepEqual(rows.filter(r=>r.source==="admob").map(r=>r.advertisingRevenue),[5,6]);
 assert.equal(rows.find(r=>r.source==="revenuecat")?.advertisingRevenue,null);
 assert.equal((p.revenueCatLatest[0] as Record<string,unknown>).rollingRevenue,110);
 assert.throws(()=>c.summary(["denied"],"2026-01-01","2026-01-02",1,0));
 }finally{rmSync(dir,{recursive:true,force:true});}
});
