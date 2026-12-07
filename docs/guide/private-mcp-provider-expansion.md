# Extended private MCP providers

No extra MCP server or dependency is required. Existing sync connectors still own persistence. Extended MCP has no write tools, does not initiate sync, and never returns raw payloads or credentials.

## Coverage
- Existing live GSC and GA4 tools remain unchanged.
- Live Umami report, ranked breakdown (pages/referrers/countries/devices/browsers/events), active visitors; UTC period dates. Set UMAMI_API_VERSION=2 or 3 to match installed version.
- Live RevenueCat current overview; read-only project key in MCP_REVENUECAT_KEYS_JSON (JSON keyed by slug), or REVENUECAT_API_KEY for one project. Year-to-date store-level chart summary (trials, conversions, refunds, revenue) via get_revenuecat_store_summary; historical observations through get_provider_daily. RevenueCat rolling revenue, MRR and subscriber counts must not be summed.
- Live AdMob/AdSense report up to 31 days, mapped to project. AdMob network and mediation are separate; keep currencies separate.
- Cached daily metrics for all existing snapshot sources; detailed Android installs/vitals, iOS downloads/retention, ASO keywords, ratings, ad mediation, GA4 landing, web performance and GEO observation windows and numeric metrics. Detailed GEO dimensions, product cohort data, provider-specific live store APIs and warehouse reports are follow-up work. Cached rows are not a live connection. Existing local growth tools remain.
- Connector inventory, sanitized sync status, cached SEO opportunities.

## Remote setup
Start from private-mcp-setup.md. In ignored .env.mcp set MCP_REMOTE_EXTENDED_ENABLED=true, MCP_REMOTE_DB_FILE to a consistent migrated snapshot, and MCP_REMOTE_PROJECT_SLUGS to comma-separated approved slugs. The extra tools use only those mappings. Google live tools, property inventories, explicit IDs and multi-property comparisons are restricted to the approved project mappings when a database catalog is configured. In database-free Google-only mode, use a dedicated principal restricted to approved properties. Use a sanitized snapshot and a dedicated principal with exactly the intended Google properties. Do not expose a dashboard DB containing release keys to an untrusted host; create a dedicated copy or export, protect it with restrictive filesystem permissions.

Set UMAMI_BASE_URL to the actual instance root or API root and UMAMI_API_KEY to a self-hosted API key (or valid access token for older versions). Use a read-only account with access to the intended sites. If the instance is private, place the MCP runtime on the same host/private network or join the host to the VPN. The client never connects to the VPN. Do not expose Umami publicly. Prefer TLS even on private networks; allow HTTP only on trusted isolated networking. Verify connectivity from the actual MCP runtime. If VPN is unavailable, the cached daily report remains usable as long as a fresh snapshot is available.

Set provider credentials only in the ignored remote env: RevenueCat read-only metrics permissions, AdMob/AdSense read-only report OAuth variables as documented in their setup guides. Never copy release credentials or put secrets in repo, URLs, logs or chat. No live sync writes occur. For local stdio, extended tools use the existing DB and environment; RevenueCat remote keys are deliberately not read from the database.

## Verification
pnpm typecheck; pnpm run test:mcp; pnpm run test:integrations; pnpm build. Then use MCP Inspector to compare Umami date range totals with dashboard, verify private connectivity, RevenueCat overview and both ad reports. Test forbidden slugs and unapproved OAuth identities; test with real ChatGPT/Claude clients. No private credentials or VPN routes are available in CI.

## Remaining
OAuth issuer and HTTPS deployment are separate prerequisites; this branch does not provision infrastructure. Add deployment-specific secret injection, rate limiting, health checks and monitored refresh of consistent snapshots. Validate all provider responses against production versions before enabling external access. 

See [local warehouse MCP](local-warehouse-mcp.md) for private DuckDB reports independent of MotherDuck.
