import "dotenv/config";
import { buildLocalWarehouse,DEFAULT_WAREHOUSE } from "@/lib/integrations/local-warehouse";
import { resolve } from "node:path";
const args=process.argv.slice(2).filter(a=>a!=="--");
if(args.some(a=>a!=="--apply"))throw new Error("Usage: warehouse:local -- --apply");
const input=resolve("data/openfindability.db"),output=resolve(process.env.WAREHOUSE_LOCAL_FILE||DEFAULT_WAREHOUSE);
if(!args.includes("--apply"))console.log("Dry run: rebuild local warehouse. Add --apply.");
else buildLocalWarehouse(input,output).then(r=>console.log(JSON.stringify(r,null,2))).catch(()=>{console.error("Local warehouse rebuild failed. Check source migrations, disk space, lock and destination ownership.");process.exitCode=1;});
