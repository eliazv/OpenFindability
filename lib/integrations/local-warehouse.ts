import Database from "better-sqlite3";
import { DuckDBInstance } from "@duckdb/node-api";
import { mkdir,mkdtemp,rename,rm,chmod,lstat,open } from "node:fs/promises";
import { dirname,join,resolve,basename } from "node:path";
import { randomUUID } from "node:crypto";
import { replicateWarehouse } from "./motherduck";
const quote=(s:string)=>"'"+s.replaceAll("'","''")+"'";
export const DEFAULT_WAREHOUSE="data/openfindability.duckdb";
// Build a complete private generation, then atomically replace the published file.
// No MotherDuck token/network access, no mutation of the operational SQLite DB.
export async function buildLocalWarehouse(sqlitePath:string,outputPath:string){
 const sourcePath=resolve(sqlitePath),target=resolve(outputPath);
 if(!target.endsWith(".duckdb")||target===sourcePath)throw new Error("Warehouse target must be a dedicated .duckdb file.");
 await mkdir(dirname(target),{recursive:true,mode:0o700});
 const lock=await open(target+".lock","wx",0o600);
 let dir:string|undefined;
 try{
  try{const s=await lstat(target);if(!s.isFile()||s.isSymbolicLink())throw new Error("Invalid warehouse target.");
   const previous=await DuckDBInstance.create(":memory:");const c=await previous.connect();
   try{await c.run("ATTACH "+quote(target)+" AS of_local (READ_ONLY)");const rows=(await c.runAndReadAll("SELECT owner FROM of_local.main.warehouse_metadata")).getRows();if(rows.length!==1||rows[0][0]!=="openfindability")throw new Error("Unmanaged warehouse target.");}finally{c.closeSync();previous.closeSync();}
  }catch(e){if((e as NodeJS.ErrnoException).code!=="ENOENT")throw e;}
  dir=await mkdtemp(join(dirname(target),".of-warehouse-"));
  const snapshot=join(dir,"source.db"),stage=join(dir,basename(target));
  const source=new Database(sourcePath,{readonly:true,fileMustExist:true});
  try{await source.backup(snapshot);}finally{source.close();}
  const sqlite=new Database(snapshot,{readonly:true,fileMustExist:true});
  const instance=await DuckDBInstance.create(":memory:");const c=await instance.connect();
  const runId=randomUUID(),startedAt=new Date().toISOString();
  let tables;
  try{
   await c.run("ATTACH "+quote(stage)+" AS of_local");
   await c.run("CREATE TABLE of_local.main.warehouse_metadata (owner VARCHAR PRIMARY KEY,schema_version BIGINT)");
   await c.run("INSERT INTO of_local.main.warehouse_metadata VALUES ('openfindability',4)");
   await c.run("CREATE TABLE of_local.main.warehouse_runs (id VARCHAR PRIMARY KEY,started_at VARCHAR,finished_at VARCHAR,status VARCHAR)");
   tables=await replicateWarehouse(c,sqlite,"of_local",()=>{});
   await c.run("INSERT INTO of_local.main.warehouse_runs VALUES ($1,$2,$3,'success')",[runId,startedAt,new Date().toISOString()]);
   await c.run("CHECKPOINT of_local");
  }finally{sqlite.close();c.closeSync();instance.closeSync();}
  await chmod(stage,0o600);await rename(stage,target);
  return {mode:"local",runId,tables};
 }finally{if(dir)await rm(dir,{recursive:true,force:true});await lock.close();await rm(target+".lock",{force:true});}
}
