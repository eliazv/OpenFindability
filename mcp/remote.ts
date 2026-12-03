import { createServer,type IncomingMessage,type ServerResponse } from "node:http";
import { dirname,join,resolve } from "node:path";
import { fileURLToPath } from "node:url";
import dotenv from "dotenv";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { createReadOnlyCatalog } from "./analytics-catalog";
import { createAnalyticsServices,registerAnalyticsTools,ANALYTICS_SCOPE } from "./analytics-tools";
import { authorize,protectedResource,readRemoteAuth } from "./remote-auth";

const root=resolve(dirname(fileURLToPath(import.meta.url)),"..");
// Remote process never loads the dashboard .env (which may contain release or finance credentials).
dotenv.config({path:resolve(root,process.env.MCP_REMOTE_ENV_FILE??".env.mcp"),quiet:true});
if(process.env.MCP_REMOTE_ENABLED!=="true")throw new Error("Remote MCP disabled. See docs/guide/private-mcp-setup.md.");
if(process.env.GOOGLE_SERVICE_ACCOUNT_FILE)process.env.GOOGLE_SERVICE_ACCOUNT_FILE=resolve(root,process.env.GOOGLE_SERVICE_ACCOUNT_FILE);
const auth=readRemoteAuth(process.env),port=Number(process.env.MCP_REMOTE_PORT??"8765");
if(!Number.isInteger(port)||port<1024||port>65535)throw new Error("Invalid MCP_REMOTE_PORT.");
if(auth.mode==="oauth"&&new URL(auth.resource).pathname!=="/mcp")throw new Error("MCP_REMOTE_RESOURCE must use canonical /mcp path.");
const path=process.env.MCP_REMOTE_DB_FILE;
const services=createAnalyticsServices(path?createReadOnlyCatalog(resolve(root,path)):undefined);
const origin=auth.mode==="oauth"?new URL(auth.resource).origin:undefined;
const hosts=new Set(["127.0.0.1:"+port,"localhost:"+port,...(origin?[new URL(origin).host]:[])]);
const metadata="/.well-known/oauth-protected-resource";
let inFlight=0;
function json(res:ServerResponse,status:number,value:unknown){if(res.headersSent){res.end();return;}res.writeHead(status,{"Content-Type":"application/json","Cache-Control":"no-store","X-Content-Type-Options":"nosniff"});res.end(JSON.stringify(value));}
async function readBody(req:IncomingMessage){
 const declared=Number(req.headers["content-length"]??0);if(declared>65536)throw new Error("body_limit");
 const chunks:Buffer[]=[];let size=0;
 for await(const part of req){const b=Buffer.from(part);size+=b.length;if(size>65536)throw new Error("body_limit");chunks.push(b);}
 return JSON.parse(Buffer.concat(chunks).toString("utf8")) as unknown;
}
const http=createServer(async(req,res)=>{
 res.setHeader("Cache-Control","no-store");res.setHeader("X-Content-Type-Options","nosniff");
 if(!hosts.has(req.headers.host??"")||(req.headers.origin&&req.headers.origin!==origin)){json(res,403,{error:"forbidden_origin_or_host"});return;}
 if(req.method==="GET"&&auth.mode==="oauth"&&(req.url===metadata||req.url===metadata+"/mcp")){json(res,200,protectedResource(auth));return;}
 if(req.url!=="/mcp"){json(res,404,{error:"not_found"});return;}
 if(inFlight>=4){res.setHeader("Retry-After","5");json(res,429,{error:"busy"});return;}
 inFlight++;
 try{
  if(!await authorize(req.headers.authorization,auth)){res.setHeader("WWW-Authenticate",auth.mode==="oauth"?'Bearer resource_metadata="'+origin+metadata+'", scope="'+ANALYTICS_SCOPE+'"':"Bearer");json(res,401,{error:"unauthorized"});return;}
  if(req.method!=="POST"){res.setHeader("Allow","POST");json(res,405,{error:"method_not_allowed"});return;}
  if(!req.headers["content-type"]?.toLowerCase().startsWith("application/json")){json(res,415,{error:"content_type"});return;}
  let body:unknown;try{body=await readBody(req);}catch(e){json(res,e instanceof Error&&e.message==="body_limit"?413:400,{error:"invalid_body"});return;}
  if(Array.isArray(body)){json(res,400,{error:"batch_not_supported"});return;}
  const server=new McpServer({name:"openfindability-private-analytics",version:"0.2.0"});
  registerAnalyticsTools(server,services,true,auth.mode==="oauth");
  const transport=new StreamableHTTPServerTransport({sessionIdGenerator:undefined,enableJsonResponse:true});
  res.once("close",()=>{void server.close().catch(()=>{});});
  await server.connect(transport);await transport.handleRequest(req,res,body);
 }catch{json(res,500,{error:"remote_mcp_failure"});}
 finally{inFlight--;}
});
http.requestTimeout=30000;http.headersTimeout=10000;
http.listen(port,"127.0.0.1",()=>console.error("Private analytics MCP listening on loopback port "+port));
for(const signal of ["SIGINT","SIGTERM"] as const)process.on(signal,()=>http.close(()=>process.exit(0)));
