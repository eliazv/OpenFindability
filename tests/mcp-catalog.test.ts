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
