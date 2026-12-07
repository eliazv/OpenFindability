# Private analytics MCP — setup and limitations

See [architecture analysis](2026-12-03-private-mcp-gsc-ga4-analysis.md). Existing stdio remains the default; no new dependencies, billing, DB migrations or public dashboard. Remote mode is opt-in and does not import the local MCP server or its write tools.

## Local

- Run pnpm install, pnpm typecheck, pnpm run test:mcp, pnpm run test:gsc and pnpm run test:integrations.
- Enable Search Console API, Analytics Data API and Analytics Admin API. Grant the Google service account permissions on each GSC property and Viewer on each GA4 property. Existing Google credentials are loaded from ignored .env/secrets. A Google account and a service account have different access; verify the inventory.
- Use the existing pnpm run mcp:start launcher via your client. New tools: list_ga4_properties, get_gsc_report, compare_gsc_periods, get_gsc_page_keywords, get_gsc_sitemaps, inspect_gsc_url, get_ga4_metadata, get_ga4_compatibility, get_ga4_report, get_ga4_preset (overview/acquisition/landing/events/devices/countries/screens), get_ga4_realtime, get_ga4_funnel, compare_analytics_properties, get_cached_analytics_daily.
- Reports accept either slug or explicit property, not both. Use property inventory first. Use explicit dates; GA4 max 366 days per report, GSC max 500 days per report and Google's retention limit. Page size 1–1000 and bounded offset. Compare up to eight properties independently; do not sum overlapping properties.
- GA4 dimensions/metrics are deliberately allowlisted; no raw events, user IDs, custom sensitive dimensions or unrestricted API proxy. Google rejects incompatible combinations. Empty dimensions gives provider aggregates; don't sum daily active users. GSC may return top rows only; CTR is a fraction. Reports include freshness and coverage warnings.

## Remote — do not expose until validated

Run a separate process with only required Google read-only credentials, no store/release credentials. The process reads ignored .env.mcp (or MCP_REMOTE_ENV_FILE), not the dashboard .env. Prefer a dedicated Google service account restricted to analytics properties for a remotely exposed host. Default MCP_REMOTE_ENABLED=false. Enable only after setup. Run pnpm run mcp:remote. Binds 127.0.0.1:8765 by default. Configure a TLS reverse proxy or supported secure tunnel exposing only /mcp and /.well-known/oauth-protected-resource (and /mcp suffix); upstream Host must be the configured canonical host or loopback. Do not expose Next.js, Studio or other APIs. Set request size/rate/time limits at the proxy, keep logs free of credentials and analytics payloads. Server supports stateless POST JSON Streamable HTTP; GET/DELETE are not supported. Client must support this mode. Limit four concurrent requests; provider report fanout sequential, timeouts and bounded pagination. Host must be powered on for live access.

Two explicitly configured modes:

- OAuth: external standards-compliant authorization server with PKCE S256, client registration/preconfigured client as supported, resource/audience binding, scope analytics:read, and RFC 7662 introspection returning active, iss, aud, sub, exp, scope and optional nbf. Configure exact MCP_REMOTE_RESOURCE (e.g. https://analytics.example.com/mcp), MCP_REMOTE_ISSUER, MCP_REMOTE_INTROSPECTION_URL, MCP_REMOTE_INTROSPECTION_CLIENT_ID/SECRET, MCP_REMOTE_OWNER_SUBJECT. The authorization server issues tokens; this implementation is a resource server, not an OAuth issuer. Tokens are introspected over HTTPS on every request and only owner subject is accepted; no cached allow decision or no-auth fallback. Configure exact client redirect URI and resource metadata per OpenAI docs. IdPs omitting issuer/audience/scope/expiry in introspection are rejected; select/configure a compatible IdP before use. Validate linking and discovery with actual client. Plus does not have guaranteed custom MCP support.
- Bearer: for trusted clients with static Authorization header support (not a promise of ChatGPT compatibility), set MCP_REMOTE_AUTH_MODE=bearer and MCP_REMOTE_BEARER_TOKEN to a cryptographically random 32+ byte base64url secret (node -e "console.log(require('node:crypto').randomBytes(32).toString('base64url'))"). Rotate and restrict to owner. This mode expects upstream Host rewritten to loopback. Never put tokens in URLs or git.

See [mobile ChatGPT setup and acceptance](chatgpt-mobile-mcp.md). When a remote database is configured, an explicit project allowlist is now required; direct Google IDs and inventory are restricted to mapped approved projects. Without a database, use a dedicated Google principal restricted to approved properties.

Optional MCP_REMOTE_DB_FILE points to a verified SQLite snapshot or a correctly mounted live DB (WAL/SHM requirements apply). Blank means live Google only. New read-only handle per read; no migrations or mutation. Only safe project fields and GSC/GA4/Umami daily aggregates are exposed. Use existing backup command to create consistent snapshot; do not copy just an active DB ignoring WAL. No remote finance, revenues, store writes, project admin, rawJson, arbitrary SQL or file operations.

## Plus fallback

Use existing private Google Sheets export (GA4 daily metrics plus new OF_Ga4Landing, OF_Ga4Channels and OF_Ga4Coverage tabs; run sync:ga4-landing before sheet:export -- --days 90 --apply). Alternatively, the optional [GA4 Apps Script collector](../../integrations/google-sheets-ga4/README.md) runs with the owner's Google OAuth and can refresh GA4 daily totals, true 28-day overview, top events, channels and landing pages even when the PC is off and [Apps Script workflow](google-sheets-live-setup.md). OpenSEO may still be useful as an interim reader. Do not buy a plan or deploy a remote endpoint solely for Plus until checking custom MCP access. [OpenAI setup](https://help.openai.com/en/articles/12584461-connecting-custom-mcp-servers-in-chatgpt).

## Release gates

Run offline suites and typecheck/build on Node 24, then compare live reports to provider UI for at least two GSC/GA4 properties. Verify anonymous/wrong owner/expired/wrong audience/revoked tokens fail, origin/host checks, tool inventory excludes all mutations, and database remains unchanged. This branch is not a deployed service. Further work: live validation of the experimental GA4 v1alpha funnel, OAuth provider deployment and real ChatGPT client test, broader cached growth analytics and additional providers after output/privacy audit. Do not claim these are shipped until validated.

References: [SDK v1](https://ts.sdk.modelcontextprotocol.io/server), [OpenAI authentication](https://developers.openai.com/plugins/build/auth), [GA4 Data API](https://developers.google.com/analytics/devguides/reporting/data/v1/basics), [GA4 quotas](https://developers.google.com/analytics/devguides/reporting/data/v1/quotas).

## Optional provider expansion
See [extended private MCP providers](private-mcp-provider-expansion.md) for opt-in Umami, RevenueCat, advertising and cached store analytics.
