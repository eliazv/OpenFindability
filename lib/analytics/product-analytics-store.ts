import { promises as fs } from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { parseProductSnapshot, productSlugSchema, productSnapshotDateSchema, type ProductSnapshot } from "./product-analytics";

const maxBytes=2*1024*1024;
function directory(root:string, slug:string) {
  return path.join(root,"project",productSlugSchema.parse(slug),"product-analytics");
}
async function readFile(file:string,project:string) {
  const stat=await fs.stat(file);
  if(!stat.isFile()||stat.size>maxBytes)throw new Error("Invalid product analytics file size.");
  const text=await fs.readFile(file,"utf8");
  if(Buffer.byteLength(text)>maxBytes)throw new Error("Invalid product analytics file size.");
  return parseProductSnapshot(JSON.parse(text),project);
}

export async function readProductSnapshots(slug:string,root=process.cwd()):Promise<{snapshots:ProductSnapshot[];invalidFiles:number}> {
  const dir=directory(root,slug);
  let entries;
  try { entries=await fs.readdir(dir,{withFileTypes:true}); }
  catch(e) { if((e as NodeJS.ErrnoException).code==="ENOENT")return {snapshots:[],invalidFiles:0};throw e; }
  const snapshots:ProductSnapshot[]=[];
  let invalidFiles=0;
  for(const entry of entries) {
    if(!entry.isFile()||!/^\d{4}-\d{2}-\d{2}\.json$/.test(entry.name))continue;
    try {
      const expected=productSnapshotDateSchema.parse(entry.name.slice(0,10));
      const snapshot=await readFile(path.join(dir,entry.name),slug);
      if(snapshot.snapshotDate!==expected)throw new Error("Snapshot filename mismatch.");
      snapshots.push(snapshot);
    } catch { invalidFiles++; }
  }
  return {snapshots:snapshots.sort((a,b)=>b.snapshotDate.localeCompare(a.snapshotDate)),invalidFiles};
}

export async function importProductSnapshot(file:string,slug:string,options:{apply?:boolean;root?:string}={}) {
  const snapshot=await readFile(file,slug);
  const dir=directory(options.root??process.cwd(),slug);
  const target=path.join(dir,snapshot.snapshotDate+".json");
  if(options.apply) {
    await fs.mkdir(dir,{recursive:true});
    const temp=target+"."+randomUUID()+".tmp";
    try {
      await fs.writeFile(temp,JSON.stringify(snapshot,null,2)+"\n",{flag:"wx",mode:0o600});
      await fs.rename(temp,target);
    } finally { await fs.rm(temp,{force:true}); }
  }
  return {snapshot,target,applied:!!options.apply};
}
