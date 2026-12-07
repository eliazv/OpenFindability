import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";

async function main(){
// Supply an already-issued read-only token in the environment, never the command line.
const endpoint=process.env.MCP_SMOKE_URL,token=process.env.MCP_SMOKE_TOKEN;
if(!endpoint||!token)throw new Error("Set MCP_SMOKE_URL and MCP_SMOKE_TOKEN in the environment.");
const url=new URL(endpoint);
if(url.pathname!=="/mcp"||url.username||url.password||url.search||url.hash||!(url.protocol==="https:"||(url.protocol==="http:"&&url.hostname==="127.0.0.1")))throw new Error("Use canonical HTTPS /mcp or loopback HTTP.");
const client=new Client({name:"openfindability-smoke",version:"1.0.0"});
try{
 await client.connect(new StreamableHTTPClientTransport(url,{requestInit:{headers:{Authorization:"Bearer "+token}}}));
 const names=new Set<string>();let cursor:string|undefined;
 do{const page=await client.listTools(cursor?{cursor}:{});for(const tool of page.tools){if(tool.annotations?.readOnlyHint!==true)throw new Error("Unexpected non-read-only tool: "+tool.name);names.add(tool.name);}cursor=page.nextCursor;}while(cursor);
 for(const name of ["list_projects","get_gsc_report","get_ga4_report"])if(!names.has(name))throw new Error("Missing required tool: "+name);
 if(process.env.MCP_SMOKE_EXTENDED==="true")for(const name of ["get_connector_inventory","get_project_kpi_summary","get_portfolio_kpi_summary","get_provider_daily"])if(!names.has(name))throw new Error("Missing extended tool: "+name);
 for(const name of ["list_projects",...(names.has("get_connector_inventory")?["get_connector_inventory"]:[])]){
  const result=await client.callTool({name,arguments:{}});if(result.isError)throw new Error("Call failed: "+name);console.log("OK "+name);
 }
 const slug=process.env.MCP_SMOKE_SLUG;
 if(slug&&names.has("get_project_kpi_summary")){
  const end=new Date(Date.now()-86400000).toISOString().slice(0,10),start=new Date(Date.now()-7*86400000).toISOString().slice(0,10);
  const result=await client.callTool({name:"get_project_kpi_summary",arguments:{slug,startDate:start,endDate:end}});if(result.isError)throw new Error("Project KPI call failed.");console.log("OK get_project_kpi_summary");
 }
 console.log("Discovered "+names.size+" read-only tools. "+[...names].sort().join(", "));
 console.log("Smoke checks passed; live providers and ChatGPT mobile still require separate validation.");
}finally{await client.close();}

}
void main().catch(()=>{console.error("MCP smoke check failed. Verify endpoint, authorization and server logs.");process.exitCode=1;});
