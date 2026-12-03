import { timingSafeEqual } from "node:crypto";
import { ANALYTICS_SCOPE } from "./analytics-tools";
type Env=NodeJS.ProcessEnv;
export type RemoteAuth={mode:"bearer";secret:string}|{mode:"oauth";resource:string;issuer:string;introspectionUrl:string;clientId:string;clientSecret:string;ownerSubject:string};
function required(env:Env,key:string){const v=env[key]?.trim();if(!v)throw new Error("Missing "+key);return v;}
function httpsUrl(value:string){const u=new URL(value);if(u.protocol!=="https:"||u.username||u.password||u.search||u.hash)throw new Error("Expected HTTPS URL without credentials/query/fragment.");return value;}
export function readRemoteAuth(env:Env):RemoteAuth{
 if(env.MCP_REMOTE_AUTH_MODE==="bearer"){
  const secret=required(env,"MCP_REMOTE_BEARER_TOKEN");if(secret.length<43||!/^[A-Za-z0-9._~-]+$/.test(secret))throw new Error("Use a cryptographically random >=32-byte base64url bearer secret.");return {mode:"bearer",secret};
 }
 if(env.MCP_REMOTE_AUTH_MODE!=="oauth")throw new Error("Set explicit MCP_REMOTE_AUTH_MODE=oauth or bearer.");
 return {mode:"oauth",resource:httpsUrl(required(env,"MCP_REMOTE_RESOURCE")),issuer:httpsUrl(required(env,"MCP_REMOTE_ISSUER")),introspectionUrl:httpsUrl(required(env,"MCP_REMOTE_INTROSPECTION_URL")),clientId:required(env,"MCP_REMOTE_INTROSPECTION_CLIENT_ID"),clientSecret:required(env,"MCP_REMOTE_INTROSPECTION_CLIENT_SECRET"),ownerSubject:required(env,"MCP_REMOTE_OWNER_SUBJECT")};
}
export function bearerToken(header:string|undefined){const m=header?.match(/^Bearer ([A-Za-z0-9._~+\/-]+=*)$/i);return m&&m[1].length<=8192?m[1]:null;}
export function validIntrospection(data:unknown,config:Extract<RemoteAuth,{mode:"oauth"}>,now=Date.now()/1000){
 if(!data||typeof data!=="object")return false;
 const p=data as Record<string,unknown>;
 return p.active===true&&p.iss===config.issuer&&p.sub===config.ownerSubject&&typeof p.exp==="number"&&Number.isFinite(p.exp)&&p.exp>now&&
  (p.nbf===undefined||(typeof p.nbf==="number"&&p.nbf<=now))&&(p.aud===config.resource||(Array.isArray(p.aud)&&p.aud.includes(config.resource)))&&typeof p.scope==="string"&&p.scope.split(/\s+/).includes(ANALYTICS_SCOPE);
}
export async function authorize(header:string|undefined,config:RemoteAuth,request:typeof fetch=fetch){
 const token=bearerToken(header);if(!token)return false;
 if(config.mode==="bearer"){const a=Buffer.from(token),b=Buffer.from(config.secret);return a.length===b.length&&timingSafeEqual(a,b);}
 // RFC 7662: trust only the configured HTTPS authorization server. Never decode unverified token claims.
 // No authorization decision cache, so revocation is checked on each request.
 try{
  const basic=Buffer.from(encodeURIComponent(config.clientId)+":"+encodeURIComponent(config.clientSecret)).toString("base64");
  const res=await request(config.introspectionUrl,{method:"POST",headers:{Authorization:"Basic "+basic,"Content-Type":"application/x-www-form-urlencoded"},body:new URLSearchParams({token,token_type_hint:"access_token"}),signal:AbortSignal.timeout(5000),redirect:"error"});
  if(!res.ok){await res.body?.cancel();return false;}return validIntrospection(await res.json(),config);
 }catch{return false;}
}
export function protectedResource(config:Extract<RemoteAuth,{mode:"oauth"}>){return {resource:config.resource,authorization_servers:[config.issuer],scopes_supported:[ANALYTICS_SCOPE],bearer_methods_supported:["header"]};}
