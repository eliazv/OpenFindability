import "dotenv/config";
import { readProjects } from "@/lib/store";
import { importProductSnapshot } from "@/lib/analytics/product-analytics-store";

async function main() {
  const args=process.argv.slice(2).filter(x=>x!=="--");
  const option=(name:string)=>args[args.indexOf(name)+1];
  const slug=args.includes("--slug")?option("--slug"):undefined;
  const file=args.includes("--file")?option("--file"):undefined;
  if(!slug||slug.startsWith("--")||!file||file.startsWith("--"))throw new Error("Usage: pnpm run product:import -- --slug <slug> --file <aggregate.json> [--apply]");
  const project=(await readProjects()).find(p=>p.slug===slug);
  if(!project||project.type==="web")throw new Error("Unknown or non-app project.");
  const {snapshot,target,applied}=await importProductSnapshot(file,slug,{apply:args.includes("--apply")});
  console.log((applied?"Imported":"Validated (dry-run)")+" "+snapshot.snapshotDate+" · "+snapshot.coverage.days+"/35 export days · "+target);
}

main().catch(e=>{console.error(e instanceof Error?e.message:"Product analytics import failed.");process.exitCode=1;});
