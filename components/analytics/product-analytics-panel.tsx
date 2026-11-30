import Link from "next/link";
import { Card, CardHeader, CardTitle, CardContent } from "@/components/ui/card";
import { completionSourceSummary, fraction, productWindows, type ProductSnapshot } from "@/lib/analytics/product-analytics";
import type { MetricSnapshot } from "@/lib/types";
import type { revenueCatStoreSummary } from "@/lib/analytics/product-revenuecat";
import type { ReactNode } from "react";

const fmt=new Intl.NumberFormat("it-IT");
const percent=new Intl.NumberFormat("it-IT",{style:"percent",maximumFractionDigits:1});
function rate(n:number,d:number){const r=fraction(n,d);return r===null?"—":percent.format(r);}
function cell(n:number,d?:number){return d===undefined?fmt.format(n):fmt.format(n)+" ("+rate(n,d)+")";}
function platform(value:string){return value==="ANDROID"?"Android":"iOS";}
function GridTable({title,columns,rows,note}:{title:string;columns:string[];rows:ReactNode[][];note?:string}){
  return <Card className="gap-2 py-4"><CardHeader><CardTitle className="text-base">{title}</CardTitle></CardHeader><CardContent className="space-y-2">
    {note&&<p className="text-xs text-muted-foreground">{note}</p>}
    {rows.length?<div className="overflow-x-auto"><table className="w-full text-sm"><thead><tr className="border-b">{columns.map((column,i)=><th key={column} scope="col" className={"px-2 py-2 font-medium whitespace-nowrap "+(i?"text-right":"text-left")}>{column}</th>)}</tr></thead><tbody>{rows.map((row,i)=><tr key={i} className="border-b last:border-0">{row.map((v,j)=><td key={j} className={"px-2 py-2 tabular-nums "+(j?"text-right":"text-left")}>{v}</td>)}</tr>)}</tbody></table></div>:<p className="text-sm text-muted-foreground">Nessun dato pubblicabile (coorte assente o inferiore a 5 utenti).</p>}
  </CardContent></Card>;
}
function money(n:number|null|undefined,currency:string|null|undefined){
  if(n==null||!Number.isFinite(n))return "—";
  if(!currency)return fmt.format(n)+" · valuta non nota";
  try{return new Intl.NumberFormat("it-IT",{style:"currency",currency}).format(n);}catch{return fmt.format(n)+" "+currency;}
}
function RevenueSummary({revenue}:{revenue?:MetricSnapshot}){
  if(!revenue)return <p className="text-sm text-muted-foreground">RevenueCat: nessuno snapshot disponibile.</p>;
  const metrics=[["MRR",money(revenue.mrr,revenue.currency)],["Abbonamenti attivi",revenue.activeSubscribers],["Trial attivi",revenue.activeTrials],["Ricavi 28 giorni",money(revenue.revenue,revenue.currency)]] as const;
  const stale=(Date.now()-Date.parse(revenue.date+"T00:00:00Z"))/86400000>3;
  return <div className="space-y-2"><p className="text-xs text-muted-foreground">RevenueCat · {revenue.date}{stale?" · dati in ritardo":""} · snapshot contabile separato dalle coorti GA4</p>
  <div className="grid grid-cols-2 gap-2 lg:grid-cols-4">{metrics.map(([label,value])=><Card key={label} className="gap-1 py-3"><CardContent><p className="text-xs text-muted-foreground">{label}</p><p className="text-xl font-semibold tabular-nums">{typeof value==="number"?fmt.format(value):value??"—"}</p></CardContent></Card>)}</div></div>;
}
const dimensionLabels:Record<string,string>={platform:"Piattaforma",app_version:"Versione",account_state:"Account",reminder_bucket:"Scadenze",quota_model:"Modello quota",quota_state:"Stato quota V2",active_cloud_bucket:"Cloud attive V2",source:"Origine",plan:"Piano"};

export function ProductAnalyticsPanel({slug,snapshots,selected,invalidFiles,revenue,storeSummary}:{slug:string;snapshots:ProductSnapshot[];selected:ProductSnapshot|null;invalidFiles:number;revenue?:MetricSnapshot;storeSummary:ReturnType<typeof revenueCatStoreSummary>}){
  const c=selected?.cohorts;
  const w=selected?productWindows(selected):null;
  const stale=selected?(Date.now()-Date.parse(selected.snapshotDate+"T00:00:00Z"))/86400000>10:false;
  const checkout=c?.checkout.filter(r=>r.dimension==="platform")??[];
  const breakdown=c?.checkout.filter(r=>r.dimension!=="platform")??[];
  return <div className="space-y-4">
    <RevenueSummary revenue={revenue}/>
    {storeSummary?<GridTable title="Conversione trial per store · RevenueCat" columns={["Store","Prove avviate","Prove concluse","Convertite","Convertite / concluse","Abbonamenti diretti","Rimborsi","Ricavi (provider)"]} rows={storeSummary.rows.map(r=>[r.store,r.trialStarts??"—",r.completedTrials??"—",r.conversions??"—",r.conversions!==null&&r.completedTrials!==null&&r.conversions<=r.completedTrials?rate(r.conversions,r.completedTrials):"—",r.directSubscriptions??"—",r.refunds??"—",money(r.revenue,r.currency)])} note={"Dal "+storeSummary.startDate+" allo snapshot "+storeSummary.snapshotDate+" · totali provider, non sommare tra snapshot. "+storeSummary.unavailable+" report non disponibili (UTC); — significa mancante."}/>:<p className="text-xs text-muted-foreground">Breakdown trial/paid per store non disponibile: sincronizza RevenueCat con permesso charts_metrics:charts:read.</p>}
    <div className="flex flex-wrap justify-between items-end gap-3">
      <div><h2 className="text-lg font-semibold">Utilizzo e conversione</h2><p className="text-xs text-muted-foreground">GA4 nativo · utenti-piattaforma con consenso, non persone uniche tra dispositivi.</p></div>
      {snapshots.length>0&&<form method="get" className="flex items-center gap-2"><label className="text-sm" htmlFor="snapshot">Snapshot</label><select className="rounded border bg-background px-2 py-1.5 text-sm" name="snapshot" id="snapshot" defaultValue={selected?.snapshotDate??snapshots[0].snapshotDate}>{snapshots.map(s=><option key={s.snapshotDate}>{s.snapshotDate}</option>)}</select><button className="rounded border px-3 py-1.5 text-sm">Mostra</button></form>}
    </div>
    {!!invalidFiles&&<p className="text-sm text-destructive">{invalidFiles} snapshot non validi esclusi.</p>}
    {!selected||!c||!w?<Card><CardContent className="space-y-2"><p className="text-sm">Nessuno snapshot prodotto disponibile per la selezione.</p><p className="text-xs text-muted-foreground">Importa l'export aggregato dalla CLI: <code>pnpm run product:import -- --slug {slug} --file &lt;file.json&gt; --apply</code></p>{snapshots.length>0&&<Link className="text-sm underline" href={"/project/"+slug+"/product"}>Ultimo snapshot</Link>}</CardContent></Card>:<>
      <p className="text-xs text-muted-foreground">Coorte 28 giorni: {w.cohortStart} – {w.cohortEnd} · osservazione fino al {w.observationEnd} · export {selected.coverage.days}/35 giorni{stale?" · aggiornamento in ritardo":""}.{selected.coverage.days<35?" Copertura parziale: non confrontare direttamente i tassi.":""}</p>
      <GridTable title="Attivazione nei primi 7 giorni" columns={["Piattaforma","Primo avvio","Onboarding","Prima scadenza","3 scadenze"]} rows={c.onboarding.map(r=>[platform(r.platform),cell(r.first_opens),cell(r.onboarding_completed,r.first_opens),cell(r.first_deadline,r.first_opens),cell(r.milestone_3,r.first_opens)])} note="Onboarding e prima scadenza non sono necessariamente sequenziali."/>
      <GridTable title="Esiti checkout" columns={["Piattaforma","CTA","Richiesta store","Trial","Acquisto client","Annullato","Errore","Senza esito"]} rows={checkout.map(r=>[platform(r.platform),cell(r.users_cta),cell(r.users_store_requested,r.users_cta),cell(r.users_trial,r.users_cta),cell(r.users_client_purchase,r.users_cta),cell(r.users_cancelled,r.users_cta),cell(r.users_failed,r.users_cta),cell(r.users_no_outcome,r.users_cta)])} note="Prima CTA per utente-piattaforma; prima risposta entro 24h o CTA successiva. Richiesta SDK non è apertura confermata, né pagamento."/>
      <details className="rounded-lg border p-3"><summary className="cursor-pointer text-sm font-medium">Checkout per versione, origine, account e quota ({breakdown.length})</summary><div className="mt-3"><GridTable title="Segmenti checkout" columns={["Piattaforma","Dimensione","Segmento","CTA","Trial","Acquisto client","Errore","Senza esito"]} rows={breakdown.map(r=>[platform(r.platform),dimensionLabels[r.dimension]??r.dimension,r.segment,cell(r.users_cta),cell(r.users_trial,r.users_cta),cell(r.users_client_purchase,r.users_cta),cell(r.users_failed,r.users_cta),cell(r.users_no_outcome,r.users_cta)])} note="Dimensioni sovrapposte: non sommare." /></div></details>
      <GridTable title="Paywall per origine" columns={["Piattaforma","Origine","Esposti","CTA","Trial","Acquisto client"]} rows={c.paywall.map(r=>[platform(r.platform),r.origin,cell(r.users_paywall),cell(r.users_cta_after_view,r.users_paywall),cell(r.users_trial_after_cta,r.users_paywall),cell(r.users_client_purchase_after_cta,r.users_paywall)])} note="Coorti per origine sovrapposte; trial e acquisto client non sono contabilità RevenueCat."/>
      <GridTable title="Limite cloud" columns={["Piattaforma","Sheet","Scelta PRO","Video (storico)","Dismiss","Paywall","CTA","Trial"]} rows={c.sync_limit.map(r=>[platform(r.platform),cell(r.users_sheet),cell(r.users_choose_pro,r.users_sheet),cell(r.users_choose_video,r.users_sheet),cell(r.users_dismiss,r.users_sheet),cell(r.users_paywall_from_pro,r.users_sheet),cell(r.users_cta_from_paywall,r.users_sheet),cell(r.users_trial_after_cta,r.users_sheet)])} note="Scelte non esclusive; le vecchie versioni possono ancora offrire video."/>
      <GridTable title="Ritorno operativo D1–7" columns={["Piattaforma","Attivati","Ritornati"]} rows={c.activation_d7.map(r=>[platform(r.platform),cell(r.activated_users),cell(r.returned_1_to_7_days,r.activated_users)])} note="Dopo prima scadenza; crea/modifica/completa o apre una notifica."/>
      <GridTable title="Ritorno operativo fino a 90 giorni" columns={["Piattaforma","Attivati","D1–7","D8–30","D31–60","D61–90"]} rows={(c.activation_d90??[]).map(r=>[platform(r.platform),cell(r.activated_users),cell(r.returned_d1_7,r.activated_users),cell(r.returned_d8_30,r.activated_users),cell(r.returned_d31_60,r.activated_users),cell(r.returned_d61_90,r.activated_users)])} note={c.activation_d90?"Coorte "+w.extendedStart+" – "+w.extendedEnd+"; finestre indipendenti, non sommare.":"Non calcolato: export esteso non richiesto o incompleto ("+(selected.coverage.extendedDays??"—")+"/118)."} />
      <GridTable title="Utilizzo durante i primi 7 giorni di trial osservato" columns={["Piattaforma","Trial","Creazione","Completamento","Template","Notifiche","Import","Export","Calendario","Team creato","Team join","Digest email","Campi","API"]} rows={c.trial_usage.map(r=>[platform(r.platform),cell(r.observed_trials),...[r.users_created,r.users_completed,r.users_template,r.users_notification,r.users_imported,r.users_exported,r.users_calendar_link,r.users_team_created,r.users_team_joined,r.users_email_digest,r.users_custom_fields,r.users_api_key].map(n=>cell(n,r.observed_trials))])} note="Azioni successive al trial_start osservato con package_id. Non necessariamente funzioni esclusive PRO; non è il tasso trial→pagante."/>
      <GridTable title="Segnali prodotto" columns={["Piattaforma","Evento","Segmento","Utenti","Eventi"]} rows={c.product_signals.map(r=>[platform(r.platform),r.event_name,r.segment,cell(r.users),cell(r.events)])} note={"Eventi indipendenti nei 28 giorni "+w.signalsStart+" – "+w.observationEnd+". Apertura notifica non equivale a consegna."}/>
      <GridTable title="Completamento per origine" columns={["Piattaforma", "Origine", "Completamenti", "Riattivazioni", "Annullamenti", "Annullamenti / completamenti"]}
        rows={completionSourceSummary(selected).map(r => [platform(r.platform), r.source,
          r.completed === null ? "—" : cell(r.completed), r.reactivated === null ? "—" : cell(r.reactivated),
          r.undone === null ? "—" : cell(r.undone), r.undoRatio === null ? "—" : percent.format(r.undoRatio)])}
        note="Transizioni riuscite, separate dall’evento storico scadenza_completed: non sommare. Il rapporto aggregato non misura errori certi né coppie abbinate; può superare il 100%. Righe assenti o sotto 5 utenti restano sconosciute, non zero. Confrontare versioni e consenso omogenei." />
    </>}
    <Link className="text-sm underline" href={"/project/"+slug+"/revenue"}>Storico ricavi e MRR</Link>
  </div>;
}
