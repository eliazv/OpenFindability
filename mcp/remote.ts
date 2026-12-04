import { dirname,join,resolve } from "node:path";
import { fileURLToPath } from "node:url";
import dotenv from "dotenv";
import { createReadOnlyCatalog } from "./analytics-catalog";
import { createAnalyticsServices } from "./analytics-tools";
import { createPrivateMcpHttpServer } from "./remote-http";
import { createProviderCatalog } from "./provider-catalog";
import { readRemoteAuth } from "./remote-auth";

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
const enabled=process.env.MCP_REMOTE_EXTENDED_ENABLED==="true";
const allowed=process.env.MCP_REMOTE_PROJECT_SLUGS?.split(",").map(s=>s.trim()).filter(Boolean);
if(enabled&&(!path||!allowed?.length))throw new Error("Extended MCP requires MCP_REMOTE_DB_FILE and explicit MCP_REMOTE_PROJECT_SLUGS.");
const providers=enabled&&path?createProviderCatalog(resolve(root,path),new Set(allowed)):undefined;
const http=createPrivateMcpHttpServer(auth,services,undefined,providers);
http.listen(port,"127.0.0.1",()=>console.error("Private analytics MCP listening on loopback port "+port));
for(const signal of ["SIGINT","SIGTERM"] as const)process.on(signal,()=>http.close(()=>process.exit(0)));
