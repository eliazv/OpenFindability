# OpenFindability in ChatGPT mobile — deployment and acceptance

Goal: private read-only analytics from the normal ChatGPT chat on supported mobile surfaces, even when the developer PC is off. Desktop-only local plugins are not the target. No public dashboard, database, release credentials or arbitrary SQL.

## Supported connection paths (verify account availability first)

- Plus: try a private ChatGPT Site with a hosted MCP plugin; a Site can use external services only through a supported authenticated connection. Do not copy the full SQLite DB or provider keys into public site assets. Publish the Site privately and install the generated plugin. A Sites bridge has NOT been provisioned; confirm external API connectivity and supported authentication before building it. Do not assume mobile support until an actual mobile invocation works.
- Pro: custom MCP server read/retrieval, configured on ChatGPT web under Plugins → + → Add custom MCP server. Business/Enterprise/Edu support full MCP according to workspace permissions; this project intentionally exposes read-only tools.
- Direct connections require canonical HTTPS /mcp or supported Secure MCP Tunnel. OAuth mode requires an external compatible authorization server, PKCE, resource binding and introspection. Static bearer mode is for clients that support supplying an Authorization header; not a claim of ChatGPT compatibility.
- If neither is available on Plus, existing private Google Sheets export remains usable from chat, but is not equivalent to a live MCP connection.

Official docs: https://help.openai.com/en/articles/12584461-connecting-custom-mcp-servers-in-chatgpt ; https://help.openai.com/en/articles/20001547-hosting-a-plugin-with-chatgpt-sites ; https://developers.openai.com/plugins/deploy/connect-chatgpt

## Runtime

Deploy on an always-on trusted host with required private VPN connectivity. See ../../deploy/mcp/README.md and private-mcp-setup.md. Keep the existing stdio launcher unchanged. Start with a dedicated analytics-only service account and a consistent private read-only SQLite snapshot. Configure ignored .env.mcp (or restricted service environment):
- MCP_REMOTE_ENABLED=true
- MCP_REMOTE_AUTH_MODE=oauth (or bearer for trusted compatible clients only)
- MCP_REMOTE_DB_FILE, MCP_REMOTE_PROJECT_SLUGS (both required for database access)
- MCP_REMOTE_EXTENDED_ENABLED=true
- Optional MCP_REMOTE_WAREHOUSE_FILE and provider-specific read-only secrets.
- OAuth variables documented in private-mcp-setup.md. Never paste secrets into chat or Git.

The new property restriction covers explicit identifiers, inventories and multi-property comparisons when the catalog is configured. In database-free Google-only mode, the dedicated principal is the security boundary.

## Verification

Run pnpm typecheck, pnpm test:mcp, pnpm build on Node 24. With a deployed server and a valid short-lived token, set MCP_SMOKE_URL, MCP_SMOKE_TOKEN, optionally MCP_SMOKE_EXTENDED=true and MCP_SMOKE_SLUG; run pnpm mcp:smoke. The script prints only tool names and pass/fail, never data or tokens. Then exercise all live tools with real provider accounts using MCP Inspector and compare with dashboards. Verify unauthorized properties, expired tokens and absence of mutation tools.

Install plugin using the appropriate account flow. In a new mobile chat, mention @OpenFindability and try:
- List my projects and data freshness (list_projects/get_connector_inventory).
- Compare project KPIs for two explicit periods (get_project_kpi_summary or get_portfolio_kpi_summary, twice).
- Analyze Marafone subscription overview (get_revenuecat_overview); do not sum MRR or rolling revenue.
- Analyze VitaRomagna search traffic (get_gsc_report); compare with Umami only as a separate source.
- Identify missing provider data (get_connector_status and coverage).
Check tool invocation, project restrictions, correct periods, live vs cache and currency semantics. Record actual client results before considering the integration finished.

## Remaining backlog

- Real endpoint, identity provider, credentials, snapshot refresh and ChatGPT connection have not been provisioned in this change.
- Actual provider connectivity probe, product cohorts/churn, advanced growth diagnostics, finance (separate explicit scope), ASO/live store APIs, MotherDuck and controlled sync jobs require further implementation. Keep publishing/releases and project deletion out of remote read-only MCP.
- Site-specific bridge/packaging depends on the selected hosting and authentication path; no fake manifest or untested public endpoint.

## Site creation prompt (manual account step)

In Work on ChatGPT web, use @Sites: Create a private OpenFindability plugin hosted on a Site. Connect to my existing authenticated MCP service only through a supported server-side connection, reuse its read-only tool schemas, preserve project authorization, keep tokens in secrets, and return model-readable results. Do not copy data or credentials into client code, publish publicly, or invent an endpoint. First use mock data for tests; ask for the actual service URL and authentication setup through the appropriate settings. After publishing privately, verify installation and tool execution from a normal mobile chat. If external MCP bridging is not supported on this account, stop and use the direct custom MCP or Sheets path.
