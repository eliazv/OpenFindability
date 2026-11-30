# Guadagni mensili per progetto

La panoramica e le schede progetto mostrano per primi netto mensile stimato, ricavi spettanti, costi e quota fiscale. Il mese predefinito è l'ultimo mese solare chiuso. Le metriche di acquisizione conservano il proprio selettore di periodo; il mese economico è indicato separatamente.

Apri **Ricavi** nel progetto per cambiare mese, vedere i canali, aggiornare gli acquisti da RevenueCat, registrare costi/incassi, configurare il profilo fiscale ed esportare il report. Le operazioni modificano solo il database locale; la lettura RevenueCat è manuale. Nessuna chiamata ai provider avviene aprendo una pagina.

## Completare un progetto

1. In **Canali del progetto**, seleziona tutti i canali che producono ricavi. Puoi escludere un progetto dal riepilogo economico. La configurazione iniziale deriva dalle integrazioni: non certifica che tutti i canali reali siano censiti.
2. Aggiorna acquisti e abbonamenti da RevenueCat. La lettura salva il totale del mese in EUR sia lordo sia dopo imposte e commissioni store. Se non usi RevenueCat, inserisci un riepilogo mensile verificato dal report del fornitore.
3. Quando consentito dalla chiave API, OpenFindability verifica automaticamente la ripartizione RevenueCat per canale e sottrae gli eventuali annunci dall'aggregato prima di aggiungere AdMob. Se il dettaglio non è accessibile, mostra un intervallo prudente tra sovrapposizione completa e ricavi separati. Stripe già rappresentato in RevenueCat non va registrato anche nelle vendite dirette aggiuntive; anche questa ambiguità produce un intervallo finché viene chiarita.
4. Registra i costi del mese, incluse le quote di servizi annuali, costi comuni e IVA indetraibile pertinente; poi conferma la completezza. La conferma aggiorna lo stato della stima. I costi registrati vengono sottratti subito; eventuali costi non registrati rimangono esplicitamente esclusi.
5. Verifica il profilo fiscale annuale condiviso. Con ricavi osservati e un profilo utilizzabile, le card mostrano subito il netto dopo tasse stimato. Copertura parziale del mese e costi non confermati sono note sulla stima e non nascondono le cifre disponibili.

La pubblicità usa i guadagni dell'editore; non si applicano le commissioni acquisti Apple/Play anche agli Ads. La mediazione AdMob sostituisce il Network Report per progetto/giorno. Le date mancanti non diventano automaticamente giorni a zero: un report mensile verificato può certificare il totale quando la serie giornaliera è sparsa.

Un riepilogo manuale sostituisce quello dello stesso canale/mese; non si aggiunge a esso. Gli aggiornamenti RevenueCat preservano i riepiloghi manuali e quelli già riconciliati. Aggiungere vendite dirette accanto a RevenueCat richiede la conferma esplicita che siano escluse dal suo totale. Per rettificare un costo puoi rimuoverlo e inserirlo correttamente. I movimenti sono locali e non emettono fatture né modificano piattaforme esterne.

## Netto e fiscalità

Il netto dopo tasse stimato è `ricavi spettanti osservati − costi registrati − quota fiscale stimata`. Può essere negativo. La card specifica quando restano esclusi costi non registrati; il netto mensile con costi confermati è distinto tramite lo stato `netComplete`. Per i mesi in corso si usano i dati disponibili fino alla data indicata, senza proiezioni sui giorni mancanti. Gli incassi ricevuti sono separati: un payout può riguardare mesi precedenti e non genera un secondo ricavo.

Gli intervalli non sommano automaticamente fonti potenzialmente duplicate: il limite inferiore conta una sola volta l'aggregato RevenueCat, il superiore considera gli altri canali interamente separati. Imposte e netto vengono calcolati per ogni scenario, così i limiti restano coerenti anche con commissioni, rimborsi o base fiscale differente dal payout. La riconciliazione o l'evidenza del provider può ridurre l'intervallo a un solo importo.

Il profilo fiscale supporta il forfettario con INPS Artigiani, con due modalità:

- **Accantonamento prudenziale**: percentuale configurabile; il valore importato dal foglio rimane una convenzione di budgeting. In assenza di una base fiscale verificata per gli acquisti, la quota usa provvisoriamente i ricavi spettanti e lo segnala.
- **Previsione annuale**: imposta sostitutiva sul reddito forfettario meno i contributi obbligatori deducibili versati; contributi minimi personali più eccedenza e maternità aggiuntiva. La percentuale gestionale risultante si applica alla base fiscale dei canali. Gli incassi annuali devono comprendere tutta la P.IVA, consulenza inclusa. Nessun minimale duplicato per app.

La previsione annuale richiede la base fiscale verificata per acquisti e abbonamenti e il limite della fascia INPS coperta dal calcolo. Oltre tale limite il netto non viene calcolato: maggiorazioni e massimali INPS richiedono un profilo/calcolo specifico. L'export 2026 imposta il limite della prima fascia dalla circolare INPS 14/2026. Non è un motore per regime ordinario, altre gestioni o dichiarazioni fiscali.

Per le vendite dirette il lordo prima delle commissioni di pagamento può essere il ricavo fiscale: il campo **Ricavo fiscale EUR verificato** permette di rappresentarlo separatamente. Per gli acquisti store la base dipende dal rapporto contrattuale e dai documenti contabili; non si deduce automaticamente da un aggregato RevenueCat che include più canali.

I costi reali riducono il netto disponibile, ma non abbattono analiticamente il reddito forfettario. Gli acconti non sono un secondo costo fiscale. Il calcolo mensile è una ripartizione gestionale della previsione personale: il timing di maturazione dei ricavi può differire dagli incassi fiscali. Non sostituisce il consuntivo del commercialista.

Un profilo superato e i costi comuni ancora non attribuiti producono note; questi ultimi restano esclusi dal netto del singolo progetto finché vengono ripartiti. Il superamento della soglia del regime o un profilo annuale fuori dalla fascia supportata impediscono il calcolo fiscale. I totali del portafoglio includono le stime provvisorie e mostrano la copertura per ciascuna metrica; le conferme vengono conteggiate separatamente. Importi parziali non sono un totale completo dell'attività.

## Collegare Economy Sheet in sola lettura

Il foglio resta la fonte contabile. Usa il Python environment di Economy Sheet, che ha già i pacchetti Google, per esportare solo parametri fiscali e controlli sugli incassi:

```powershell
& '<economy-sheet>/.venv/Scripts/python.exe' scripts/export-economy-finance.py --repo '<economy-sheet>' --out data/finance/economy-sheet.json
npx tsx scripts/finance.ts import --file data/finance/economy-sheet.json
pnpm run db:backup
npx tsx scripts/finance.ts import --file data/finance/economy-sheet.json --apply
```

L'export usa lo scope Google `spreadsheets.readonly` e non scrive nel repository Economy Sheet. L'output può essere creato solo sotto `OpenFindability/data/`, ignorato da Git. Nessuna credenziale, anagrafica, patrimonio o transazione personale viene esportata.

Importa l'incassato annuale dall'input Fiscozen con la sua data, senza sostituirlo con una somma indiscriminata di righe Pagata. Le righe senza numero e con data futura vengono segnalate. I contributi versati dal tab Tasse sono una precompilazione da verificare sulle effettive date di pagamento prima della modalità annuale. Il profilo importato parte sempre in modalità prudenziale.

Il riferimento ai range di Config è esplicito e l'export fallisce se le etichette attese cambiano; un range dati pieno richiede l'aumento del limite, evitando troncamenti silenziosi. Il file grezzo è preservato nel database insieme al profilo importato. Importare nuovamente lo stesso anno aggiorna quel profilo: controlla la preview se lo hai modificato nella dashboard.

## CLI, report e agenti

```powershell
# Preview: nessuna chiamata RevenueCat e nessun salvataggio dei ricavi
npx tsx scripts/finance.ts sync --month 2026-10
# Un mese, tutti i progetti RevenueCat oppure --slug
pnpm run db:backup
npx tsx scripts/finance.ts sync --month 2026-10 --apply
npx tsx scripts/finance.ts report --slug demo --month 2026-10
pnpm run test:finance
```

Lo sync RevenueCat normale aggiorna anche i proceeds dell'ultimo mese chiuso. Un errore del riepilogo mensile non scarta l'overview: il run è parziale e può essere ritentato dalla pagina Ricavi. Le serie rolling 28 giorni e MRR rimangono indipendenti.

Il comando report ordinario, sezione `finance`, `monetization` o `all`, scrive anche il report guadagni dell'ultimo mese chiuso sotto `project/<slug>/reports/`. L'API locale `GET /api/projects/<slug>/finance?month=YYYY-MM` restituisce lo stesso modello; `format=md` scarica il report. MCP espone `get_project_finance` con slug e mese facoltativo.

L'import JSON ha `schemaVersion: 1` e array facoltativi `profiles`, `revenues`, `entries`, `settings`, `issues`. Le forme sono validate in `lib/finance/model.ts`. I riepiloghi sono univoci per progetto/mese/canale; gli ID movimento devono identificare stabilmente un singolo movimento. Non importare payout come ricavi, né contemporaneamente report economici equivalenti da fornitori diversi. I costi con projectSlug nullo sono comuni non ancora attribuiti: vengono segnalati ed esclusi dalle stime dei singoli progetti. Il campo `adsExcluded` dei riepiloghi RevenueCat registra l'esclusione degli annunci verificata dal provider.

Importi manuali in EUR devono già avere una conversione verificata; documenta cambio e documento nel riferimento. Il connettore RevenueCat richiede EUR al provider e verifica valuta, periodo e tipo di ricavo della risposta. Non somma valute diverse. La conservazione originale dei report store e la loro conversione fiscale restano nel sistema contabile.

Fonti: [RevenueCat metrics/revenue](https://www.revenuecat.com/docs/api-v2/charts-and-metrics), [definizioni revenue e proceeds](https://www.revenuecat.com/docs/dashboard-and-metrics/charts/revenue-chart), [INPS circolare 14/2026](https://www.inps.it/content/dam/inps-site/it/scorporati/circolari-e-messaggi/2026/02/Circolare_15162/Allegati/16561_Circolare-numero-14-del-09-02-2026.pdf).
