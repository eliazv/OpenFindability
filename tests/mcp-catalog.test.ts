import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync,rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Database from "better-sqlite3";
import { createReadOnlyCatalog } from "../mcp/analytics-catalog";
import { createAnalyticsServices,registerAnalyticsTools } from "../mcp/analytics-tools";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
test("catalog returns only approved fields, no financial metrics or raw payloads",()=>{
 const dir=mkdtempSync(join(tmpdir(),"of-catalog-")),path=join(dir,"test.db");
 try{
 const db=new Database(path);
 db.exec("CREATE TABLE projects(id TEXT,slug TEXT,name TEXT,gsc_property TEXT,ga4_property_id TEXT,website_url TEXT,type TEXT,notes TEXT); CREATE TABLE metric_snapshots(project_id TEXT,source TEXT,date TEXT,clicks INTEGER,impressions INTEGER,ctr REAL,avg_position REAL,visitors INTEGER,pageviews INTEGER,sessions INTEGER,key_events INTEGER,created_at TEXT,revenue REAL,raw_json TEXT); INSERT INTO projects VALUES('p','example','Example','sc-domain:example.com','123','https://example.com','web','PRIVATE'); INSERT INTO metric_snapshots VALUES('p','ga4','2026-01-01',NULL,NULL,NULL,NULL,12,30,15,2,'2026-01-03',999,'PRIVATE');");
 db.close();
 const c=createReadOnlyCatalog(path);
 assert.equal(JSON.stringify(c.projects()).includes("PRIVATE"),false);
 const data=c.daily("example","2026-01-01","2026-01-02","ga4");
 assert.equal(data.coverage.days,1);assert.equal(data.coverage.expectedDays,2);assert.equal(JSON.stringify(data).includes("PRIVATE"),false);assert.equal(JSON.stringify(data).includes("999"),false);
 assert.throws(()=>c.daily("unknown","2026-01-01","2026-01-02","ga4"));
 }finally{rmSync(dir,{recursive:true,force:true});}
});
test("remote registry exposes read-only tools without importing local admin server",async()=>{
 const server=new McpServer({name:"test-server",version:"0.1.0"});
 registerAnalyticsTools(server,createAnalyticsServices(),true,true);
 const client=new Client({name:"test-client",version:"0.1.0"});
 const [clientTransport,serverTransport]=InMemoryTransport.createLinkedPair();
 try{await server.connect(serverTransport);await client.connect(clientTransport);const {tools}=await client.listTools();assert.ok(tools.some(t=>t.name==="get_ga4_report"));assert.ok(tools.every(t=>t.annotations?.readOnlyHint===true));for(const name of ["create_project","update_project","delete_project","record_intervention","get_project_finance"])assert.ok(!tools.some(t=>t.name===name));}
 finally{await client.close();await server.close();}
});

test("remote explicit identifiers and comparisons cannot bypass project mapping",async()=>{
 const dir=mkdtempSync(join(tmpdir(),"of-allowlist-")),path=join(dir,"test.db");
 const db=new Database(path);db.exec("CREATE TABLE projects(id TEXT,slug TEXT,name TEXT,gsc_property TEXT,ga4_property_id TEXT,website_url TEXT,type TEXT); INSERT INTO projects VALUES('1','allowed','Allowed','sc-domain:allowed.test','123',NULL,'web'),('2','denied','Denied','sc-domain:denied.test','456',NULL,'web');");db.close();
 const services=createAnalyticsServices(createReadOnlyCatalog(path,new Set(["allowed"])));
 let calls=0;
 services.gsc.report=async()=>{calls++;throw new Error("unexpected upstream call");};
 services.ga4.report=async()=>{calls++;throw new Error("unexpected upstream call");};
 services.gsc.list=async()=>[{siteUrl:"sc-domain:allowed.test",permissionLevel:"siteOwner"},{siteUrl:"sc-domain:denied.test",permissionLevel:"siteOwner"}];
 services.ga4.list=async()=>[{propertyId:"123",name:"Allowed",account:"a"},{propertyId:"456",name:"Denied",account:"a"}];
 const server=new McpServer({name:"test",version:"1.0.0"}),client=new Client({name:"test",version:"1.0.0"});
 const [ct,st]=InMemoryTransport.createLinkedPair();
 try{registerAnalyticsTools(server,services,true,true);await server.connect(st);await client.connect(ct);
 const dates={startDate:"2026-01-01",endDate:"2026-01-02"};
 for(const [name,args] of [["get_gsc_report",{siteUrl:"sc-domain:denied.test",...dates}],["get_ga4_report",{propertyId:"properties/456",...dates}]] as const){const r=await client.callTool({name,arguments:args});assert.equal(r.isError,true);assert.match(JSON.stringify(r.content),/forbidden_property/);}
 const cmp=await client.callTool({name:"compare_analytics_properties",arguments:{provider:"gsc",properties:["sc-domain:denied.test"],...dates}});assert.match(JSON.stringify(cmp.content),/forbidden_property/);
 for(const name of ["list_gsc_properties","list_ga4_properties"]){const r=await client.callTool({name,arguments:{}});assert.doesNotMatch(JSON.stringify(r.content),/denied/i);}
 assert.equal(calls,0);
 }finally{await client.close();await server.close();rmSync(dir,{recursive:true,force:true});}
});
