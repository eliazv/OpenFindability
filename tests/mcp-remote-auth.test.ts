import test from "node:test";
import assert from "node:assert/strict";
import { readRemoteAuth,authorize,validIntrospection,protectedResource,type RemoteAuth } from "../mcp/remote-auth";
const config:Extract<RemoteAuth,{mode:"oauth"}>={mode:"oauth",issuer:"https://identity.example.test",resource:"https://analytics.example.test/mcp",introspectionUrl:"https://identity.example.test/introspect",clientId:"test",clientSecret:"test",ownerSubject:"owner"};
const claims={active:true,iss:config.issuer,aud:config.resource,sub:"owner",exp:2000,scope:"analytics:read"};
test("OAuth validates every claim and the authorized owner",()=>{
 assert.equal(validIntrospection(claims,config,1000),true);
 for(const bad of [{active:false},{iss:"other"},{aud:"other"},{sub:"other"},{exp:999},{nbf:1001},{scope:"analytics:write"},{exp:undefined}])assert.equal(validIntrospection({...claims,...bad},config,1000),false);
 assert.equal(protectedResource(config).resource,config.resource);
});
test("missing config fails closed and bearer requires strong-length secret",async()=>{
 assert.throws(()=>readRemoteAuth({}));assert.throws(()=>readRemoteAuth({MCP_REMOTE_AUTH_MODE:"bearer",MCP_REMOTE_BEARER_TOKEN:"weak"}));
 const bearer=readRemoteAuth({MCP_REMOTE_AUTH_MODE:"bearer",MCP_REMOTE_BEARER_TOKEN:"a".repeat(43)});
 assert.equal(await authorize(undefined,bearer),false);assert.equal(await authorize("Bearer "+"b".repeat(43),bearer),false);assert.equal(await authorize("Bearer "+"a".repeat(43),bearer),true);
});
test("introspection denies wrong owner and upstream failure",async()=>{
 assert.equal(await authorize("Bearer token",config,async()=>Response.json({...claims,exp:Date.now()/1000+60})),true);
 assert.equal(await authorize("Bearer token",config,async()=>Response.json({...claims,sub:"other",exp:Date.now()/1000+60})),false);
 assert.equal(await authorize("Bearer token",config,async()=>{throw new Error("offline");}),false);
});
