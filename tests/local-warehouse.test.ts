import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync,rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createDb,getSqliteHandle } from "../lib/db/client";
import { buildLocalWarehouse } from "../lib/integrations/local-warehouse";
import { createWarehouseReader } from "../mcp/warehouse-tools";
test("persistent local warehouse works without MotherDuck and enforces project access",async()=>{
 const dir=mkdtempSync(join(tmpdir(),"of-local-")),source=join(dir,"source.db"),target=join(dir,"warehouse.duckdb");
 const db=getSqliteHandle(createDb(source,"drizzle"));
 try{
  db.prepare("INSERT INTO projects(id,name,slug,type,created_at,updated_at,revenue_cat_api_key) VALUES('p','Site','site','web','2026-01-01','2026-01-01','SECRET')").run();
  db.prepare("INSERT INTO metric_snapshots(id,project_id,source,date,clicks,impressions,created_at) VALUES('m','p','gsc','2026-01-01',4,100,'2026-01-03')").run();
  await buildLocalWarehouse(source,target);
  const read=createWarehouseReader(target,new Set(["site"]));
  const result=await read("site","daily_kpis","2026-01-01","2026-01-01",50,0);
  assert.ok(result.rows.some(r=>r.metric==="clicks"&&Number(r.value)===4));assert.ok(!JSON.stringify(result).includes("SECRET"));
  await assert.rejects(()=>read("other","daily_kpis","2026-01-01","2026-01-01",50,0));
  db.prepare("UPDATE metric_snapshots SET clicks=7 WHERE id='m'").run();
  await buildLocalWarehouse(source,target);
  assert.ok((await read("site","daily_kpis","2026-01-01","2026-01-01",50,0)).rows.some(r=>r.metric==="clicks"&&Number(r.value)===7));
 }finally{db.close();rmSync(dir,{recursive:true,force:true});}
});
