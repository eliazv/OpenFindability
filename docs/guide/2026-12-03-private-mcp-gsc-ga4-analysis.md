# MCP privato OpenFindability — Google Search Console, GA4 e analytics

Data: 2026-12-03. Stato: proposta architetturale, non implementazione.
Baseline: master @ `6b534ead79eb45c220093740892d77a54ae186a7`.
Questo documento è pubblico: non contiene ID reali delle proprietà, indirizzi del proprietario, credenziali, URL di un deployment privato o metriche effettive.

## 1. Decisione

Estendere il MCP TypeScript esistente, senza importare/forkare un intero progetto MCP esterno. Il valore aggiunto è la combinazione tra dati live dei provider, storico SQLite, mapping dei progetti e diagnosi già presenti. Mantenere stdio e la dashboard locali come modalità predefinita. Introdurre un secondo entrypoint remoto, opzionale, con solo strumenti di lettura aggregata, autenticazione verificata ad ogni richiesta e allowlist del proprietario. Non introdurre SaaS, fatturazione, crediti, multi-tenancy o abbonamenti. Non serve cambiare database per il primo rilascio.

Obiettivi:
- Scoprire tutte le proprietà GSC e GA4 autorizzate con le credenziali configurate, anche senza progetto locale.
- Interrogare una proprietà per ID, oppure un progetto per slug; confrontare più proprietà senza riconfigurare un progetto ad ogni richiesta.
- Usare API Google dirette per interrogazioni live e SQLite per analisi storiche; nessun intermediario commerciale.
- Collegare Codex/Claude e, dove il piano lo consente, ChatGPT. Conservare una soluzione funzionante per ChatGPT Plus con Drive/Sheets.
- Escludere accesso generico ai file, SQL arbitrario, credenziali, identificatori degli utenti finali, mutazioni dei provider e pubblicazione di app.

Non obiettivo: riprodurre database commerciali di backlink, SERP o volumi globali. I dati proprietari sono sufficienti per molte analisi, ma non per tutti i casi di competitor intelligence.

## 2. Analisi del codice attuale

| File/area | Stato verificato | Intervento |
| --- | --- | --- |
| [mcp/server.ts](../../mcp/server.ts) | 750 righe; McpServer + StdioServerTransport, discovery GSC live, tool GSC/Umami live, snapshot/report/diagnostica SQLite; mutazioni create/update/delete_project e record_intervention | Estrarre factory e registrazione modulare dei tool; profilo remote-readonly distinto e fail-closed. |
| [scripts/mcp-launch.mjs](../../scripts/mcp-launch.mjs) | Risolve tsx locale, cwd e tsconfig; stdio | Preservare launcher e compatibilità locale. |
| [package.json](../../package.json) | Node 24, pnpm, SDK MCP ^1.29.0, googleapis, Zod, Drizzle, better-sqlite3 | Riutilizzare SDK esistente; verificare API della versione lockata prima di aggiungere trasporto HTTP. |
| [lib/connectors/gsc.ts](../../lib/connectors/gsc.ts) | listGscSites, createGscClient, syncGscProject, pagedSearchAnalytics, queryDailyDetails; scope webmasters.readonly | Estrarre primitive di report riusabili con filtri, tipi e granularità espliciti; eliminare duplicazione getGoogleAuth/listing dal MCP. |
| [lib/gsc-project-links.ts](../../lib/gsc-project-links.ts) | Risoluzione mapping esplicito; evita associazioni troppo ampie per proprietà dominio | Mantenere mapping e distinguere discovery da configurazione. |
| [lib/connectors/ga4.ts](../../lib/connectors/ga4.ts) | ga4AccessToken, syncGa4Project e normalizeGa4Days; activeUsers, sessions, screenPageViews, keyEvents; filtro web su progetti web | Estrarre client riusabile runReport, discovery Admin API e report dinamici validati. |
| [lib/connectors/ga4-landing.ts](../../lib/connectors/ga4-landing.ts) | Landing/channel/device/hostname, compatibilità, paginazione, filtro host e qualità | Riusare per breakdown e conversioni, senza alterare semantica dei dati cached. |
| [lib/analytics/growth-intelligence.ts](../../lib/analytics/growth-intelligence.ts), [growth-diagnostics.ts](../../lib/analytics/growth-diagnostics.ts), [seo-comparison.ts](../../lib/analytics/seo-comparison.ts) | Analisi, anomalie, confronti, opportunità già presenti | Esporre selettivamente in remoto, senza duplicare scoring. |
| [lib/db/client.ts](../../lib/db/client.ts) | createDb esegue migrazioni e scrive metadati/revision, WAL; export db creato a import | NON usare createDb come handle remoto read-only; separare factory ed inizializzazione, usare snapshot coerente o lettore SQLite readonly senza migrazioni. |
| [lib/dashboard/local-request.ts](../../lib/dashboard/local-request.ts), [scripts/dashboard.mjs](../../scripts/dashboard.mjs), [SECURITY.md](../../SECURITY.md) | Dashboard loopback e controlli Host/Origin esplicitamente non equivalenti ad autenticazione | Non esporre Next.js, Studio o API locali tramite proxy/tunnel. |
| [docs/guide/mcp-server.md](mcp-server.md) | Guida stdio; più corta del catalogo reale | Aggiornare in implementazione con capability matrix, locale/remoto e setup. |
| [docs/guide/google-sheets-live-setup.md](google-sheets-live-setup.md) | Apps Script GSC e export OF_* in un foglio privato; attivazione manuale | Fallback Plus già disponibile, da verificare/estendere per GA4. |

Gap specifici: get_gsc_stats richiede slug configurato e limita il periodo a 90 giorni; recupera un sync live anche per una semplice domanda e poi taglia i dettagli. get_page_keywords/compare_periods sono orientati al progetto. Il catalogo list_projects non segnala GA4. Non esiste un tool dedicato per discovery proprietà GA4 o report GA4 live generico. Il server include get_project_finance e get_revenue_breakdown: non pubblicarli automaticamente; dati finanziari e recensioni richiedono scelte esplicite.

## 3. Alternative open source: cosa riusare

| Progetto | Utilità | Decisione |
| --- | --- | --- |
| [Google Analytics MCP ufficiale](https://github.com/googleanalytics/google-analytics-mcp) ([guida Google](https://developers.google.com/analytics/devguides/MCP)) | Python, Admin/Data API, discovery, report read-only, real-time e supporto remoto/OAuth documentato | Miglior riferimento GA4 e possibile secondo MCP locale subito; non introdurre un runtime Python obbligatorio per OpenFindability. Studiare i contratti dei tool, metadata, compatibilità e OAuth. |
| [mcp-gsc](https://github.com/AKzar1el/mcp-gsc) | Riferimento per MCP GSC e OAuth remoto | Valutare pattern di trasporto/autenticazione; non importare dipendenza da Workers o copiare un secondo connettore. |
| [google-search-console-mcp](https://github.com/acamolese/google-search-console-mcp) | Idee per diagnosi CTR, cannibalizzazione e cali | Confrontare con growth-diagnostics prima di aggiungere nuovi algoritmi. |
| [google-seo-mcp](https://github.com/Akxan/google-seo-mcp), [seo-stack-mcp](https://github.com/Raffaele86/seo-stack-mcp) | Cataloghi multi-provider e SEO tecnico | Backlog di funzionalità, non dipendenze runtime. |
| OpenSEO hosted | Ponte ChatGPT già utilizzabile, ma mapping per progetto e dipendenza da provider terzo | Non richiesto dal MCP privato; mantenere come soluzione temporanea se conveniente. |

La prima alternativa (Google ufficiale) è confermata da documentazione Google aggiornata; gli altri link sono candidati già individuati, non una revisione di sicurezza o benchmark della loro ultima release. Prima di importare codice controllare licenza alla revisione fissata, provenienza, manutenzione, dipendenze e threat model. Preferire implementazione indipendente sulle API ufficiali; non duplicare connettori già presenti.

## 4. Architettura proposta

```mermaid
flowchart TD
  C[Codex / Claude locale] --> S[stdio compatibile]
  H[Client MCP remoto supportato] --> A[HTTPS + OAuth / owner allowlist]
  A --> R[Remote read-only MCP]
  S --> T[Registro tool e servizi condivisi]
  R --> T
  T --> G[Google API: GSC / GA4]
  T --> D[SQLite locale o snapshot protetto]
  D --> E[Export privato Google Sheets]
  E --> P[ChatGPT Plus via Drive]
```

File proposti (nomi indicativi, da adattare):
- `mcp/server.ts`: entrypoint stdio compatibile; bootstrap senza stdout non-protocollo.
- `mcp/create-server.ts`: factory con dipendenze iniettate, profilo esplicito, schema/versione.
- `mcp/tools/{catalog,gsc,ga4,portfolio}.ts`: definizioni di tool selezionabili; separare `local-admin.ts`.
- `mcp/remote.ts`: Streamable HTTP, endpoint /mcp distinto, binding loopback dietro reverse proxy HTTPS o tunnel ufficiale supportato.
- `mcp/auth.ts`: verifica access token, scope, soggetto owner; dipendenze iniettabili per test. Usare un authorization server OIDC/OAuth maturo, non implementare crittografia/token server a mano.
- `lib/connectors/ga4-report.ts`: query GA4, metadata, compatibilità, discovery; condividere credenziali e normalizzazione con ga4.ts.
- `lib/connectors/gsc-report.ts`: contratto report parametrico, riuso createGscClient e paginazione.
- `lib/db/readonly.ts`: lettore senza migrazioni e senza import con side effect di scrittura; se processo separato usa snapshot da backup verificato. Mai copiare solo il file .db attivo ignorando WAL.
- `tests/mcp-*.test.ts`: unitari, contratti, auth, trasporto e regressioni.
- `.env.example`: variabili non segrete e default off; segreti esclusivamente a runtime.

Il trasporto remoto non deve eseguire il launcher locale né rendere disponibile l'intero registro stdio. Le annotazioni MCP readOnlyHint sono informative, non un controllo di sicurezza: le mutazioni non devono essere registrate affatto sul profilo remoto. Preservare gli strumenti locali esistenti, ma auditare slug/path traversal nei tool amministrativi e i side effect DB prima di qualsiasi riuso.

## 5. Contratti e catalogo minimo

Ogni query accetta un selettore esclusivo `slug` oppure `siteUrl` (GSC) / `propertyId` (GA4), non entrambi; il resolver convalida la proprietà contro la discovery autorizzata. Richieste multiple passano un elenco deduplicato con limite di lavoro e risultati parziali per proprietà. Nessun URL arbitrario destinato a fetch. Alias del progetto non equivalgono a permessi.

| Tool | Sorgente | Contenuto |
| --- | --- | --- |
| list_projects | cache | Slug, sorgenti disponibili, freschezza; nessun path/nota privata |
| list_gsc_properties | live | Identificatore esatto, permissionLevel, mapping eventuale |
| list_ga4_properties | live | Account, ID numerico, nome proprietà, mapping eventuale |
| get_gsc_report | live | Totali o breakdown per query/pagina/data/paese/device/searchAppearance; web/image/video/news/discover/googleNews secondo API |
| compare_gsc_periods | live/cache | Periodi espliciti; delta assoluti/relativi, CTR e posizione pesati |
| get_gsc_page_keywords | live | Filtro pagina esatto, query correlate |
| get_gsc_sitemaps | live | Stato sitemap e contatori disponibili |
| inspect_gsc_url | live | Ispezione singola, limitata alla proprietà; nessuna richiesta di indicizzazione |
| get_ga4_report | live | Date range, metriche/dimensioni, filtri validati, ordinamento, paginazione, metadata e quota |
| get_ga4_metadata | live/cache | Metriche/dimensioni supportate e custom definitions; TTL |
| get_ga4_realtime | live | Utenti attivi, eventi, pagine/schermate con dimensioni ammesse |
| get_ga4_funnel | live, P2 | Funnel aggregato con step e conversione; feature gate API e compatibilità |
| get_ga4_acquisition | live/cache | Canali, source/medium, landing, device e conversioni |
| get_ga4_events | live | eventName, eventCount, keyEvents; no user/event payload individuale |
| get_portfolio_summary, get_growth_snapshot, get_data_quality | cache | Riuso funzioni attuali con selezione sorgenti e freschezza |
| get_seo_diagnostics, get_conversion_opportunities, get_top_gainers_losers | cache | Diagnosi già implementate, con contesto e limiti |

Usare report predefiniti (overview, acquisition, landing, events, devices, countries, app screens) e un tool avanzato con allowlist/metadata per le combinazioni non coperte. Evitare decine di tool quasi uguali. L'eventuale accesso ad altri provider (Umami, Bing, Clarity, store, monetizzazione) va aggiunto per area dopo audit di ogni schema/output; finanza off di default.

Risposta comune: `source`, `property`, `projectSlug?`, `period`, `timeZone`, `fetchedAt`, `mode` (live/cache), `dataState`, `dimensions`, `metrics`, `rows`, `totals?`, `pagination`, `coverage`, `warnings`, `quota?`. Errori tipizzati: unauthorized, forbidden_property, invalid_query, incompatible_metrics, rate_limited, not_configured, upstream_error, partial. Niente stack trace o token. Limiti di sicurezza di payload, tempo, concorrenza e query complexity; paginazione invece di troncamento silenzioso. Non confondere limiti tecnici con paywall.

## 6. Google: accesso ai dati del proprietario

### Credenziali

Prima scelta: riutilizzare il service account attuale, con scope `webmasters.readonly` e `analytics.readonly`, aggiungendo accesso esplicito alle proprietà mancanti (GSC lettore con permessi sufficienti per il metodo; GA4 Visualizzatore). Non confondere l'account Google con il service account: la discovery mostra solo quanto autorizzato al principal realmente usato. Non è confermato che oggi il service account veda tutte le proprietà personali. Non copiare le credenziali di OpenSEO.

Abilitare Search Console API, Analytics Data API e Analytics Admin API nel progetto Google Cloud. Per GA4, discovery `GET https://analyticsadmin.googleapis.com/v1beta/accountSummaries`, paginare nextPageToken, leggere propertySummaries[].property e displayName. Se non copre proprietà condivise direttamente, verificare accessi e supportare property ID configurato e validato con API read-only. Distinguere property ID numerico da measurement ID G-... .

Alternativa P2, se aggiungere a mano molte proprietà è scomodo: OAuth Google personale, scope minimi, offline access e refresh token cifrati/secret store, revocabili. Verificare regole consent screen, test users e scadenza refresh token per app in testing; non promettere persistenza indefinita. Non serve un nuovo account OAuth per ogni sito. La credenziale provider non è quella del client MCP: non passare token Google al client o accettarli come token MCP.

### GSC

Discovery sites.list; Search Analytics query, sitemaps.list e URL Inspection. Consentire date esatte fino allo storico disponibile (~16 mesi), dataState final di default, Pacific time; selezione degli altri search type senza mescolare metriche non disponibili. Query dimensionless per i totali, non sommare top query; CTR = click/impression; posizione media pesata e non inventata per Discover. Le proprietà domain/prefix possono sovrapporsi: scelta primaria per portfolio, mai somme automatiche. Le query anonimizzate e il limite delle top rows sono intrinseci. Conservare i dati raccolti nel tempo oltre la finestra Google; non promettere recupero retroattivo oltre il limite.

### GA4

Admin API per inventory; Data API v1beta runReport, batchRunReports, runRealtimeReport, getMetadata, checkCompatibility. Paginazione offset/limit con ordinamento stabile e rowCount; verificare thresholding e cardinalità, timezone della proprietà e valuta. Usare report aggregato senza dimensione date per utenti unici nel periodo; non sommare utenti attivi giornalieri. Distinguere utenti/sessions/eventi, key events vs eventCount, GA4 vs Umami, web vs Android/iOS e proprietà multi-host (filtri host/platform/stream). Per funnel usare metodo ufficiale disponibile, non ricostruire percorsi individuali da aggregati. Non esporre identificativi utente, dati demografici sensibili o parametri potenzialmente PII. Filtrare/redigere query string e path sensibili ove necessario. I report non equivalgono all'intero raw event stream; BigQuery export è un'opzione separata con eventuali costi.

Quote: GSC API gratuita, con quote per carico e richieste; Google espone max 50.000 righe/giorno per tipo di ricerca in Search Analytics, non tutte le query. GA4 standard: Core 200.000 quota token per proprietà/giorno, 40.000/ora, 14.000/progetto/proprietà/ora e 10 richieste concorrenti/proprietà al momento della verifica. Sono unità di quota tecnica Google, non crediti acquistati da un intermediario. Usare returnPropertyQuota quando utile, backoff con jitter su 429/5xx, budget per batch, TTL metadata/discovery, limitare fan-out (es. 2–3 richieste concorrenti/proprietà), timeout e circuit breaker. Non ritentare 401/403 indiscriminatamente. Cache con chiave proprietà+tipo+periodo+filtri+identità autorizzata; mai fallback silenzioso da live a cache.

## 7. Remoto privato: sicurezza e deploy

Minaccia principale: una porta pubblica che espone un tool con le credenziali del proprietario, anche se il repo è open source. Solo il codice è pubblico; i dati e l'infrastruttura sono privati.

- Default `MCP_REMOTE_ENABLED=false`. Processo separato, non dashboard esposta. HTTPS tramite reverse proxy configurato esplicitamente per /mcp o Secure MCP Tunnel se supportato dal client/piano.
- Per client locali personali: stdio basta; opzionale bearer token ad alta entropia per client remoti che lo supportano, secret store, rotazione, confronto sicuro e revoca. Non mettere segreti nell'URL o nel repository.
- Per ChatGPT remoto: OAuth compatibile MCP (protected-resource metadata, authorization server metadata, PKCE, redirect URI validati, refresh token dove richiesto). Usare provider affidabile configurabile, verificare issuer, audience/resource, firma o introspezione, scadenza, scope `analytics:read` e subject stabile consentito. All'inizio allowlist di un solo owner tramite identificatore immutabile, non solo email non verificata. L'autorizzazione Google del proprietario a monte è separata dall'autenticazione client.
- Auth su ogni richiesta e sessione (initialize/tools/list/tools/call e GET/DELETE se supportati), 401/403 fail-closed; session ID non è auth. Nessuna fiducia su header forwarded arbitrari. Convalidare Origin, Host e limiti di richiesta; HTTPS, timeouts, rate limit, log redatti senza payload di analytics, credenziali o query sensibili.
- Evitare tool generici SQL/fetch/file, disabilitare tutte le mutazioni e gli strumenti di finanza nella prima release, filtrare output per proprietà consentite. Test di utenti non autorizzati, session hijack, token expired/revoked, wrong audience, SSRF, traversal e prompt injection nei dati. Trattare testi analytics come dati, mai istruzioni.
- Preferire un server esistente, utente OS dedicato, volume DB read-only o snapshot protetto e segreti minimi. Se i dati rimangono sul PC spento, il server remoto non può consultarli: scegliere un host sempre acceso per Google live e snapshot sincronizzati per cache. Non inventare cron/hosting già esistenti: il repo dichiara sync manuale. Un job automatico va approvato e configurato. Backup verificato, retention e cancellazione.
- Nessun sistema di billing. Costo incrementale potenzialmente nullo se infrastruttura e account sono già disponibili; hosting, storage, traffico, servizi di identità e piano ChatGPT possono comunque avere costi. Nessun impegno su uptime o gratuità assoluta.

## 8. Compatibilità effettiva dei client — decisione prima del deploy

Al 03/12/2026 [Help Center OpenAI](https://help.openai.com/en/articles/12584461-connecting-custom-mcp-servers-in-chatgpt) documenta MCP custom completo per Business/Enterprise/Edu e connessioni custom in lettura/fetch per Pro. Plus non è elencato come piano con accesso garantito alla creazione di un MCP privato. Verificare sul proprio account Plugins > + > Add custom MCP server; non acquistare altri servizi finché il requisito è chiarito. Non basta avere un endpoint HTTPS, OAuth o un tunnel per aggirare i permessi del piano.

- Codex/Claude: avviare subito il MCP stdio già presente e poi i nuovi tool GA4; nessun endpoint pubblico necessario. Verificare la configurazione del singolo client, non promettere supporto uniforme.
- ChatGPT con piano compatibile: endpoint HTTPS o tunnel e login owner-only; test reale di discovery e chiamata. Il tunnel è un trasporto, non un bypass di autenticazione/piano.
- ChatGPT Plus: fallback privato Drive/Sheets già documentato, esportando GA4 e GSC aggregati. Alternativa temporanea OpenSEO per letture Google verificate senza consumo crediti, non per ricerca dati commerciali. Non equivale a MCP privato live.
- Pubblicazione catalogo: progetto separato e non prerequisito. Richiede review, policy privacy, login isolato per utente, onboarding e token per i dati del singolo utente, revoca e gestione retention; mai pubblicare un'app che usa un service account personale per tutti. App pubblica non è una garanzia di approvazione o accesso privato.

Per fallback Sheets: usare Code.gs e export OF_* già presenti, aggiungere eventualmente tab dedicate GA4 (overview, channel/landing, event) via Apps Script Analytics Data API o export SQLite, rispettare separazione writer, aggiornamento/freshness, minimizzazione, accesso privato e quote. Testare con Drive già connesso. Non usare Apps Script web app pubblica come scorciatoia per MCP. Valutare in futuro warehouse solo se volume lo giustifica, senza dipendenze obbligatorie.

## 9. Piano di implementazione

| Fase | Lavori | Criteri di completamento |
| --- | --- | --- |
| P0 — locale | Backup; refactor tool factory; test parità stdio; GA4 inventory/report/metadata/acquisition/events; GSC property-selector e report parametrico; aggiornare list_projects e guida | Codex locale legge due proprietà senza creare progetti, periodi arbitrari, output tipizzato; test offline e zero regressioni. |
| P1 — letture avanzate | Cache e portfolio multi-property, quality/coverage; realtime GA4, sitemap/ispezione; report predefiniti | Totali controllati su UI/API Google; dataset con proprietà sovrapposte, giorni mancanti e utenti GA4 non additivi. |
| P1 — fallback Plus (in parallelo) | Validare foglio e trigger già documentati; proiezioni aggregate GA4; data freshness | ChatGPT può leggere foglio privato, niente segreti, dati aggiornati all'ultima sync e chiari limiti. |
| P2 — remoto (solo dopo gate client) | Processo HTTP, profilo allowlist, OAuth e threat model; lettore SQLite readonly; proxy/tunnel; smoke test | Login owner riuscito; richieste anonime e altri utenti respinte; tools/list non include mutazioni; client reale supportato può interrogare dati. |
| P3 — evoluzione | GA4 funnel, altri provider per capability, schedulazione opt-in, storico e possibile app catalogo | Nessun nuovo costo obbligatorio; scelta esplicita per ogni sorgente sensibile. |

Stima relativa: P0 è il miglior rapporto valore/lavoro, P2 è la parte più delicata (auth/deploy/compatibilità). Non serve completare P2 per usare il MCP nel coding quotidiano.

Test: fixture/mock googleapis e fetch, query validator, pagination, property resolver, pesi/aggregazione, error mapping, deadline/backoff, DB aperto readonly senza scritture, nessun admin tool remoto, richieste HTTP anonime/subject errato, spoofing Origin/Host/token, regressioni dei launcher. `pnpm typecheck`, `pnpm build`, `pnpm run test:gsc`, `pnpm run test:integrations`, `pnpm run test:reliability`, `pnpm run test:dashboard-analytics`, nuovi test MCP e `pnpm run audit:secrets`. Live smoke test manuale su due proprietà GSC e due GA4 realmente autorizzate, confrontando stessi periodi/filtri con UI, senza scritture. Verificare 401/403 e che il service account non abbia accesso eccessivo. Nessuna migrazione/schema necessaria finché la cache esistente basta.

## 10. Decisioni ancora aperte

1. Confermare le proprietà visibili al service account attuale e abilitare GA4 Admin API; concedere Viewer dove necessario. Il repo pubblico non permette verificare credenziali o database reali.
2. Confermare il supporto MCP custom sul piano/account ChatGPT effettivo prima di deploy remoto; se Plus non lo consente, procedere comunque con P0 + fallback.
3. Scegliere host sempre acceso e modalità autenticazione solo per P2. Preferire riutilizzo infrastruttura esistente, non presupporla.
4. Approvare singolarmente l'esposizione di ricavi, finanza, recensioni e altre sorgenti private. Per ora solo analytics aggregati.
5. Decidere se estendere OAuth Google personale o continuare con service account. Nessuna credenziale deve essere raccolta nella chat o nel repo.

## Fonti tecniche

- [OpenAI — Connecting custom MCP servers](https://help.openai.com/en/articles/12584461-connecting-custom-mcp-servers-in-chatgpt)
- [OpenAI — MCP server](https://developers.openai.com/plugins/build/mcp-server)
- [OpenAI — Authentication](https://developers.openai.com/plugins/build/auth)
- [Google — GSC pricing](https://developers.google.com/webmaster-tools/pricing), [limits](https://developers.google.com/webmaster-tools/limits), [Search Analytics data](https://developers.google.com/webmaster-tools/v1/how-tos/all-your-data)
- [Google — Analytics Data API](https://developers.google.com/analytics/devguides/reporting/data/v1/basics), [quotas](https://developers.google.com/analytics/devguides/reporting/data/v1/quotas)
- [Google — Analytics Admin API accountSummaries.list](https://developers.google.com/analytics/devguides/config/admin/v1/rest/v1beta/accountSummaries/list)
- [Google — MCP ufficiale](https://developers.google.com/analytics/devguides/MCP)

Conclusione: costruire su ciò che OpenFindability già possiede. I due veri interventi sono un livello di interrogazione GA4/GSC multi-property riusabile e un confine remoto autenticato separato. Per Plus usare il percorso Sheets già previsto, non una promessa di accesso MCP privato non supportata.
