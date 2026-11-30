# Product Analytics — native app cohorts

The project navigation includes **Prodotto** for non-web-only apps. RevenueCat overview and store charts are separate from GA4 observed users. GA4 snapshots are dated and stored in private `project/<slug>/product-analytics/`, not public Git. They are intentionally not yet replicated to MotherDuck. No individual events, identifiers or deadline content are imported.

## Refresh Scadenzario

1. Checkout both feature branches; install dependencies in both projects (including Scadenzario's tool dependencies). Configure the project slug `scadenzario`, its local Flutter repository path and RevenueCat V2 project/key with Charts permission.
2. Run `pnpm run test:product-analytics` and the normal typecheck/build in OpenFindability. In Scadenzario's tool directory run the analytics report and growth cohort Node tests.
3. Preview: `pnpm run product:refresh -- --slug scadenzario --credentials /path/service-account.json`. The service account needs read access to GA4 BigQuery exports and permission to execute jobs in EU. No network calls in dry-run.
4. Execute: `pnpm run product:refresh -- --slug scadenzario --credentials /path/service-account.json --extended-retention --apply`. Optional `--app-path /path/scadenziario` overrides the project's local path. Extended retention requires 118 days' export coverage. Query cost capped per query; review BigQuery usage.
5. The refresh can be invoked weekly by local Task Scheduler or cron after validation. It does not install a scheduler or upload credentials. Failed exports preserve previous valid snapshots; RevenueCat sync is attempted separately.
6. Alternatively export JSON from Scadenzario using `node tool/growth_cohort_snapshot.js --credentials <file> --json-output <output> --json-only`, then validate/import with `pnpm run product:import -- --slug scadenzario --file <output> --apply` (omit --apply for validation only).

## Semantics

- The native cohort covers 28 mature days with seven-day follow-up; 28/35 minimum observed export days; incomplete coverage is flagged. D90 uses an older fully observed cohort. Rates are conditional on observed events and consent.
- Distinct users across overlapping origin, version, platform and quota breakdowns cannot be summed. The minimum exposed cohort is five; absence means unavailable or below threshold, not zero.
- Checkout diagnostics classify first observed CTA outcomes; an SDK request is not a displayed store sheet; client purchase is not a financial transaction.
- RevenueCat charts include trial starts/completed/conversions, direct subscriptions, refunds and revenue by store from January 1 of the snapshot year when available. Missing permissions or unavailable chart data stay null, not zero; do not sum overlapping snapshots or assume currencies.
- Old advertising versions and the new local Analytics opt-in can change coverage: annotate rollout and avoid interpreting that as a conversion change. Web Umami remains separate.
- Future work: reconciled renewal/churn cohorts, verified web-to-paid attribution, longitudinal comparisons and optional warehouse replication. No additional analytics subscription required.

First production import, actual chart response validation, build/typecheck and scheduler setup remain workstation tasks.
