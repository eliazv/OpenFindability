import test from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import type { AddressInfo } from "node:net";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { createPrivateMcpHttpServer } from "../mcp/remote-http";
import { createAnalyticsServices } from "../mcp/analytics-tools";
import type { RemoteAuth } from "../mcp/remote-auth";

async function withServer(auth:RemoteAuth,fn:(url:string)=>Promise<void>){
 const server=createPrivateMcpHttpServer(auth,createAnalyticsServices());
 server.listen(0,"127.0.0.1");await once(server,"listening");
 const url="http://127.0.0.1:"+(server.address() as AddressInfo).port;
 try{await fn(url);}finally{server.closeAllConnections();await new Promise<void>(resolve=>server.close(()=>resolve()));}
}
test("HTTP boundary denies anonymous, incorrect origin and wrong bearer token; authenticated client sees read-only registry",async()=>{
 const secret="a".repeat(43);
 await withServer({mode:"bearer",secret},async url=>{
  const headers={"Content-Type":"application/json","Accept":"application/json, text/event-stream"};
  const body=JSON.stringify({jsonrpc:"2.0",id:1,method:"tools/list",params:{}});
  assert.equal((await fetch(url+"/mcp",{method:"POST",headers,body})).status,401);
  assert.equal((await fetch(url+"/mcp",{method:"POST",headers:{...headers,Authorization:"Bearer wrong"},body})).status,401);
  assert.equal((await fetch(url+"/mcp",{method:"POST",headers:{...headers,Authorization:"Bearer "+secret,Origin:"https://evil.example"},body})).status,403);
  assert.equal((await fetch(url+"/mcp",{method:"GET",headers:{Authorization:"Bearer "+secret}})).status,405);
  const transport=new StreamableHTTPClientTransport(new URL(url+"/mcp"),{requestInit:{headers:{Authorization:"Bearer "+secret}}});
  const client=new Client({name:"http-test",version:"0.1.0"});
  try{await client.connect(transport);const {tools}=await client.listTools();assert.ok(tools.some(t=>t.name==="get_ga4_funnel"));assert.ok(tools.every(t=>t.annotations?.readOnlyHint===true));assert.ok(!tools.some(t=>t.name==="delete_project"));}
  finally{await client.close();}
 });
});
test("OAuth metadata discovery is public; data endpoints still require authentication",async()=>{
 const auth:RemoteAuth={mode:"oauth",issuer:"https://identity.example.test",resource:"https://analytics.example.test/mcp",introspectionUrl:"https://identity.example.test/introspect",clientId:"test",clientSecret:"test",ownerSubject:"owner"};
 await withServer(auth,async url=>{
  const metadata=await fetch(url+"/.well-known/oauth-protected-resource/mcp");
  assert.equal(metadata.status,200);assert.equal((await metadata.json()).resource,auth.resource);
  const denied=await fetch(url+"/mcp",{method:"POST",headers:{"Content-Type":"application/json"},body:"{}"});
  assert.equal(denied.status,401);assert.match(denied.headers.get("www-authenticate")??"",/oauth-protected-resource/);
 });
});
