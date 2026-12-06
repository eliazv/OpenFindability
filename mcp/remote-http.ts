import { createServer,type IncomingMessage,type ServerResponse } from "node:http";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { createAnalyticsServices,registerAnalyticsTools,ANALYTICS_SCOPE } from "./analytics-tools";
import { registerWarehouseTools,type createWarehouseReader } from "./warehouse-tools";
import { registerProviderTools } from "./provider-tools";
import type { ProviderCatalog } from "./provider-catalog";
import { authorize,protectedResource,type RemoteAuth } from "./remote-auth";

/** Independent resource-server HTTP boundary. No env, DB writes or listen side effects. */
export function createPrivateMcpHttpServer(auth:RemoteAuth,services:ReturnType<typeof createAnalyticsServices>,verify:typeof authorize=authorize,providers?:ProviderCatalog,warehouse?:ReturnType<typeof createWarehouseReader>){
 const origin=auth.mode==="oauth"?new URL(auth.resource).origin:undefined;
 const publicHost=origin?new URL(origin).host:undefined;
 const metadata="/.well-known/oauth-protected-resource";
 let inFlight=0;
 let windowStart=Date.now(),requests=0;
 function json(res:ServerResponse,status:number,value:unknown){if(res.headersSent){res.end();return;}res.writeHead(status,{"Content-Type":"application/json","Cache-Control":"no-store","X-Content-Type-Options":"nosniff"});res.end(JSON.stringify(value));}
 async function readBody(req:IncomingMessage){
  const declared=Number(req.headers["content-length"]??0);if(declared>65536)throw new Error("body_limit");
  const chunks:Buffer[]=[];let size=0;
  for await(const part of req){const b=Buffer.from(part);size+=b.length;if(size>65536)throw new Error("body_limit");chunks.push(b);}
  return JSON.parse(Buffer.concat(chunks).toString("utf8")) as unknown;
 }
 const http=createServer(async(req,res)=>{
  res.setHeader("Cache-Control","no-store");res.setHeader("X-Content-Type-Options","nosniff");
  const localPort=req.socket.localPort;
  const hosts=new Set(["127.0.0.1:"+localPort,"localhost:"+localPort,...(publicHost?[publicHost]:[])]);
  if(!hosts.has(req.headers.host??"")||(req.headers.origin&&req.headers.origin!==origin)){json(res,403,{error:"forbidden_origin_or_host"});return;}
  if(req.method==="GET"&&auth.mode==="oauth"&&(req.url===metadata||req.url===metadata+"/mcp")){json(res,200,protectedResource(auth));return;}
  if(req.url!=="/mcp"){json(res,404,{error:"not_found"});return;}
  if(inFlight>=4){res.setHeader("Retry-After","5");json(res,429,{error:"busy"});return;}
  inFlight++;
  try{
   if(!await verify(req.headers.authorization,auth)){res.setHeader("WWW-Authenticate",auth.mode==="oauth"?'Bearer resource_metadata="'+origin+metadata+'", scope="'+ANALYTICS_SCOPE+'"':"Bearer");json(res,401,{error:"unauthorized"});return;}
   if(Date.now()-windowStart>=60000){windowStart=Date.now();requests=0;}
   if(++requests>120){res.setHeader("Retry-After","60");json(res,429,{error:"rate_limited"});return;}
   if(req.method!=="POST"){res.setHeader("Allow","POST");json(res,405,{error:"method_not_allowed"});return;}
   if(!req.headers["content-type"]?.toLowerCase().startsWith("application/json")){json(res,415,{error:"content_type"});return;}
   let body:unknown;try{body=await readBody(req);}catch(e){json(res,e instanceof Error&&e.message==="body_limit"?413:400,{error:"invalid_body"});return;}
   if(Array.isArray(body)){json(res,400,{error:"batch_not_supported"});return;}
   const server=new McpServer({name:"openfindability-private-analytics",version:"0.2.0"});
   registerAnalyticsTools(server,services,true,auth.mode==="oauth");
   if(providers)registerProviderTools(server,providers,auth.mode==="oauth");
   if(warehouse)registerWarehouseTools(server,warehouse,auth.mode==="oauth");
   const transport=new StreamableHTTPServerTransport({sessionIdGenerator:undefined,enableJsonResponse:true});
   res.once("close",()=>{void server.close().catch(()=>{});});
   await server.connect(transport);await transport.handleRequest(req,res,body);
  }catch{json(res,500,{error:"remote_mcp_failure"});}
  finally{inFlight--;}
 });
 http.requestTimeout=30000;http.headersTimeout=10000;
 
 return http;
}
