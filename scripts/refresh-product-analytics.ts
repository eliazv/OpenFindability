import "dotenv/config";
import { promises as fs } from "node:fs";
import path from "node:path";
import os from "node:os";
import { spawn } from "node:child_process";
import { readProjects } from "@/lib/store";
import { syncProjects } from "@/lib/sync";
import { importProductSnapshot } from "@/lib/analytics/product-analytics-store";

async function main() {
  const args=process.argv.slice(2).filter(x=>x!=="--");
  const option=(name:string)=>args.includes(name)?args[args.indexOf(name)+1]:undefined;
  const slug=option("--slug")??"scadenzario";
  if(slug!=="scadenzario")throw new Error("Currently only Scadenzario implements the cohort exporter contract.");
  const project=(await readProjects()).find(p=>p.slug===slug);
  const appPath=option("--app-path")??project?.flutterProjectPath;
  const credentials=option("--credentials");
  if(!project||!appPath||appPath.startsWith("--")||!credentials||credentials.startsWith("--"))
    throw new Error("Usage: product:refresh -- --slug scadenzario --credentials <file> [--app-path <repo>] [--extended-retention] [--apply]");
  const script=path.resolve(appPath,"tool","growth_cohort_snapshot.js");
  if(!args.includes("--apply")){
    console.log("Dry run: export aggregate native cohorts, validate/import private snapshot, sync RevenueCat. No network calls.");
    return;
  }
  await fs.access(script);
  await fs.access(path.resolve(credentials));
  const temp=await fs.mkdtemp(path.join(os.tmpdir(),"of-product-"));
  const file=path.join(temp,"cohorts.json");
  let failed=false;
  try {
    try {
      await new Promise<void>((resolve,reject)=>{
        const child=spawn(process.execPath,[script,"--credentials",path.resolve(credentials),"--json-output",file,"--json-only",...(args.includes("--extended-retention")?["--extended-retention"]:[])],{stdio:"inherit",shell:false});
        child.on("error",reject);
        child.on("exit",(code)=>code===0?resolve():reject(new Error("Exporter failed.")));
      });
      const result=await importProductSnapshot(file,slug,{apply:true});
      console.log("Imported cohort snapshot "+result.snapshot.snapshotDate);
    }catch{failed=true;console.error("Cohort refresh failed; previous valid snapshots retained.");}
    try {
      const results=await syncProjects({source:"revenuecat",projectSlug:slug});
      console.log("RevenueCat: "+results.map(r=>r.status).join(", "));
      if(!results.length||results.some(r=>r.status!=="success"))failed=true;
    }catch{failed=true;console.error("RevenueCat sync failed; inspect sync logs.");}
  }finally{await fs.rm(temp,{recursive:true,force:true});}
  if(failed)process.exitCode=1;
}
main().catch(e=>{console.error(e instanceof Error?e.message:"Refresh failed.");process.exitCode=1;});
