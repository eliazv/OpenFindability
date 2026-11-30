import {z} from "zod";
import type {AppData, Project} from "@/lib/types";
import {METRICS, metricObservations} from "@/lib/dashboard/read-model";

export const monthSchema=z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/).refine(v=>Number(v.slice(0,4))>=2000&&Number(v.slice(0,4))<=2100,"Anno non supportato");
const money=z.number().finite().min(-1e10).max(1e10);
const positive=money.nonnegative();
export const profileSchema=z.object({
 year:z.number().int().min(2000).max(2100), mode:z.enum(["reserve","annual"]),
 reserveRate:z.number().min(0).max(1), coefficient:z.number().min(0).max(1),
 substituteRate:z.number().min(0).max(1), ivsRate:z.number().min(0).max(1),
 minimumIncome:positive, minimumContributions:positive, maternity:positive,
 annualReceipts:positive, deductiblePaidContributions:positive,
 supportedIncomeLimit:positive.nullish(),
 receiptLimit:positive.nullish(),
 asOf:z.iso.date(), provenance:z.string().min(1).max(1000),
});
export type FiscalProfile=z.infer<typeof profileSchema>;
export const settingsSchema=z.object({
 enabled:z.boolean(), expectedChannels:z.array(z.enum(["admob","adsense","purchases","direct"])).max(4),
 revenueCatContainsAds:z.boolean().nullable(),
 directSalesOutsideRevenueCat:z.boolean().default(false),
}).superRefine((s,c)=>{if(new Set(s.expectedChannels).size!==s.expectedChannels.length)c.addIssue({code:"custom",message:"Canali duplicati"});});
export type FinanceSettings=z.infer<typeof settingsSchema>;
export const monthSettingsSchema=z.object({costsReviewed:z.boolean()});
export const revenueSchema=z.object({
 projectSlug:z.string().min(1).max(150), month:monthSchema,
 channel:z.enum(["purchases","direct","admob","adsense"]),
 grossEur:money.nullable(), proceedsEur:money, taxableEur:money.nullish(), adsExcluded:z.boolean().optional(), reconciled:z.boolean(),
 source:z.string().min(1).max(300), through:z.iso.date(),
}).superRefine((r,c)=>{if(r.through.slice(0,7)!==r.month)c.addIssue({code:"custom",message:"Periodo ricavi non coerente"});});
export type MonthlyRevenue=z.infer<typeof revenueSchema>;
export const entrySchema=z.object({
 id:z.string().min(1).max(150), projectSlug:z.string().min(1).max(150).nullable(),
 month:monthSchema, kind:z.enum(["cost","payout"]), amountEur:money,
 label:z.string().min(1).max(300), date:z.iso.date().nullable(), reference:z.string().max(1000),
}).superRefine((r,c)=>{
 if(r.kind==="payout"&&(!r.date||r.date.slice(0,7)!==r.month||r.date>new Date().toISOString().slice(0,10)))c.addIssue({code:"custom",message:"Incasso senza data effettiva nel mese indicato"});
});
export type FinanceEntry=z.infer<typeof entrySchema>;
export type FinanceData={profiles:FiscalProfile[];settings:Record<string,FinanceSettings>;monthSettings:Record<string,{costsReviewed:boolean}>;revenues:MonthlyRevenue[];entries:FinanceEntry[];updatedAt?:string;issues:string[]};
export const emptyFinance=():FinanceData=>({profiles:[],settings:{},monthSettings:{},revenues:[],entries:[],issues:[]});
export function monthBounds(month:string){
 monthSchema.parse(month);const [y,m]=month.split("-").map(Number);
 return {from:month+"-01",to:new Date(Date.UTC(y,m,0)).toISOString().slice(0,10),days:new Date(Date.UTC(y,m,0)).getUTCDate()};
}
export function previousMonth(today=new Date().toISOString().slice(0,10)){
 const d=new Date(today.slice(0,7)+"-01T00:00:00Z");d.setUTCDate(0);return d.toISOString().slice(0,7);
}
const round=(v:number)=>Math.round((v+Number.EPSILON)*100)/100;
export function fiscalEstimate(p:FiscalProfile){
 const income=p.annualReceipts*p.coefficient;
 const contributions=round(p.minimumContributions+Math.max(0,income-p.minimumIncome)*p.ivsRate+p.maternity);
 const substitute=round(Math.max(0,income-p.deductiblePaidContributions)*p.substituteRate);
 const total=round(contributions+substitute);
 return {income:round(income),contributions,substitute,total,rate:p.mode==="reserve"?p.reserveRate:p.annualReceipts>0?total/p.annualReceipts:null};
}
export function defaultSettings(p:Project):FinanceSettings{
 return {enabled:!!(p.revenueCatProjectId||p.admobAppId||p.admobAppIdIos||p.adsenseSiteDomain),
 expectedChannels:[...(p.admobAppId||p.admobAppIdIos?["admob" as const]:[]),...(p.adsenseSiteDomain?["adsense" as const]:[]),...(p.revenueCatProjectId?["purchases" as const]:[])],revenueCatContainsAds:null,directSalesOutsideRevenueCat:false};
}
export type ChannelSummary={channel:string;value:number|null;gross:number|null;taxable:number|null;complete:boolean;reconciled:boolean;through?:string;note:string};
export function projectFinance(data:AppData,p:Project,finance:FinanceData,month:string){
 const range=monthBounds(month),settings=finance.settings[p.slug]??defaultSettings(p),issues:string[]=[...finance.issues];
 const profile=finance.profiles.find(x=>x.year===Number(month.slice(0,4)));
 const tax=profile?fiscalEstimate(profile):null;
 const channels:ChannelSummary[]=settings.expectedChannels.map(channel=>{
  const official=finance.revenues.find(x=>x.projectSlug===p.slug&&x.month===month&&x.channel===channel);
  if(official)return {channel,value:official.proceedsEur,gross:official.grossEur,taxable:official.taxableEur??(channel==="direct"?official.grossEur:channel==="admob"||channel==="adsense"?official.proceedsEur:null),complete:official.through===range.to,reconciled:official.reconciled,through:official.through,note:official.source};
  if(channel==="purchases"||channel==="direct")return {channel,value:null,gross:null,taxable:null,complete:false,reconciled:false,note:"Riepilogo mensile mancante"};
  const rows=metricObservations(data,p.id,channel==="admob"?METRICS.ads:METRICS.adsense).filter(r=>r.date>=range.from&&r.date<=range.to);
  const valid=rows.filter(r=>r.value!==null&&Number.isFinite(r.value)&&r.currency==="EUR");
  const complete=new Set(valid.map(r=>r.date)).size===range.days;
  const value=valid.length?round(valid.reduce((s,r)=>s+r.value!,0)):null;
  return {channel,value,gross:null,taxable:value,complete,reconciled:false,through:rows.map(r=>r.date).sort().at(-1),note:complete?"Guadagni editore stimati":"Copertura parziale o valuta diversa da EUR"};
 });
 // Provider evidence can exclude ads automatically. Without it, show bounds
 // ranging from full overlap to disjoint sources, rather than hiding values.
 const rc=finance.revenues.find(r=>r.projectSlug===p.slug&&r.month===month&&r.channel==="purchases"&&r.source==="RevenueCat");
 const hasRc=!!rc&&channels.some(c=>c.channel==="purchases"&&c.value!==null);
 const overlap=hasRc&&!rc?.adsExcluded&&settings.expectedChannels.some(c=>c==="admob"||c==="adsense")&&settings.revenueCatContainsAds!==false;
 if(overlap)issues.push("Intervallo prudente: la pubblicità potrebbe essere già inclusa in RevenueCat.");
 const directOverlap=hasRc&&settings.expectedChannels.includes("direct")&&!settings.directSalesOutsideRevenueCat;
 if(directOverlap)issues.push("Confermare che le vendite dirette aggiuntive siano escluse da RevenueCat (Stripe incluso).");
 if(!profile)issues.push("Profilo fiscale dell’anno non configurato.");
 if(profile&&profile.mode==="annual"&&profile.annualReceipts===0)issues.push("Incassi annuali P.IVA mancanti.");
 const unsupported=profile?.mode==="annual"&&(!profile.supportedIncomeLimit||profile.annualReceipts*profile.coefficient>profile.supportedIncomeLimit);
 const regimeExceeded=!!profile?.receiptLimit&&profile.annualReceipts>profile.receiptLimit;
 if(regimeExceeded)issues.push("Incassi oltre la soglia del profilo forfettario: verificare il regime applicabile.");
 if(unsupported)issues.push("Previsione annuale fuori dalla fascia INPS configurata o limite non verificato: usare l’accantonamento prudenziale.");
 if(profile&&profile.asOf<range.to)issues.push("Profilo fiscale aggiornato al "+profile.asOf+"; previsione da rivedere.");
 if(!channels.length)issues.push("Selezionare i canali di ricavo del progetto.");
 if(range.to>=new Date().toISOString().slice(0,10))issues.push("Mese non ancora chiuso: importi parziali.");
 for(const c of channels)if(!c.complete)issues.push("Dati incompleti: "+c.channel+".");
 const entries=finance.entries.filter(r=>r.projectSlug===p.slug&&r.month===month);
 const sharedCosts=finance.entries.filter(r=>r.projectSlug===null&&r.month===month&&r.kind==="cost");
 if(sharedCosts.length)issues.push("Costi comuni del mese ancora da attribuire ai progetti.");
 const costs=round(entries.filter(r=>r.kind==="cost").reduce((s,r)=>s+r.amountEur,0));
 const payouts=entries.filter(r=>r.kind==="payout"&&r.date!==null);
 const received=payouts.length?round(payouts.reduce((s,r)=>s+r.amountEur,0)):null;
 const costsReviewed=finance.monthSettings[p.slug+":"+month]?.costsReviewed===true;
 if(!costsReviewed)issues.push("Stima dopo i costi registrati; eventuali costi non registrati sono esclusi.");
 const available=channels.filter(c=>c.value!==null);
 const uncertain=available.filter(c=>(overlap&&(c.channel==="admob"||c.channel==="adsense"))||(directOverlap&&c.channel==="direct"));
 const fixed=available.filter(c=>!uncertain.includes(c));
 let scenarios=[{revenue:fixed.reduce((s,c)=>s+c.value!,0),taxable:fixed.reduce((s,c)=>s+(c.taxable??c.value!),0)}];
 for(const c of uncertain)scenarios=scenarios.flatMap(s=>[s,{revenue:s.revenue+c.value!,taxable:s.taxable+(c.taxable??c.value!)}]);
 const bounds=(values:number[])=>values.length?{low:round(Math.min(...values)),high:round(Math.max(...values))}:{low:null,high:null};
 const revenueBounds=bounds(available.length?scenarios.map(s=>s.revenue):[]);
 const observed=revenueBounds.low;
 const complete=channels.length>0&&channels.every(c=>c.complete)&&!overlap&&!directOverlap&&range.to<new Date().toISOString().slice(0,10);
 const revenue=observed;
 const fiscalBaseKnown=available.every(c=>c.taxable!==null);
 if(available.length&&!fiscalBaseKnown)issues.push("Base fiscale per canale da verificare; accantonamento provvisorio sui ricavi spettanti.");
 const canTax=available.length>0&&tax?.rate!==null&&tax?.rate!==undefined&&!unsupported&&!regimeExceeded&&(profile?.mode!=="annual"||fiscalBaseKnown);
 const taxScenarios=canTax?scenarios.map(s=>({...s,reserve:round(Math.max(0,s.taxable)*tax!.rate!)})):[];
 const reserveBounds=bounds(taxScenarios.map(s=>s.reserve));
 const netBounds=bounds(taxScenarios.map(s=>round(s.revenue-costs-s.reserve)));
 const reserve=reserveBounds.low,net=netBounds.low;
 const netComplete=net!==null&&complete&&costsReviewed&&!sharedCosts.length;
 const gross=channels.length&&channels.every(c=>c.gross!==null)&&!uncertain.length?round(channels.reduce((s,c)=>s+c.gross!,0)):null;
 const feeChannels=available.filter(c=>c.gross!==null);
 const fees=feeChannels.length?round(feeChannels.reduce((s,c)=>s+c.gross!-c.value!,0)):null;
 const through=available.map(c=>c.through).filter((d):d is string=>!!d).sort()[0];
 return {slug:p.slug,name:p.name,month,range,enabled:settings.enabled,settings,channels,profile,tax,issues,costs,costsReviewed,received,observed,revenue,revenueUpper:revenueBounds.high,gross,fees,reserve,reserveUpper:reserveBounds.high,net,netUpper:netBounds.high,netComplete,coverageComplete:complete,through,hasOverlapRange:uncertain.length>0,entries,updatedAt:finance.updatedAt,
  status:net===null?"incomplete" as const:netComplete?"estimated" as const:"partial" as const};
}
export type ProjectFinance=ReturnType<typeof projectFinance>;
export function portfolioFinance(models:ProjectFinance[]){
 const active=models.filter(m=>m.enabled),estimated=active.filter(m=>m.net!==null);
 const sum=(key:"net"|"revenue"|"costs"|"reserve",upper:"netUpper"|"revenueUpper"|"reserveUpper"|null)=>{
  const eligible=active.filter(m=>m[key]!==null);
  return {value:eligible.length?round(eligible.reduce((s,m)=>s+(m[key]??0),0)):null,upper:eligible.length?round(eligible.reduce((s,m)=>s+(upper?m[upper]??m[key]??0:m[key]??0),0)):null,count:eligible.length};
 };
 return {active,estimated,complete:active.filter(m=>m.netComplete),totals:{net:sum('net','netUpper'),revenue:sum('revenue','revenueUpper'),costs:sum('costs',null),reserve:sum('reserve','reserveUpper')}};
}
export function financeReport(m:ProjectFinance){
 const money=(n:number|null,upper?:number|null)=>n===null?"Non disponibile":n.toFixed(2)+(upper!==undefined&&upper!==null&&upper!==n?"–"+upper.toFixed(2):"")+" EUR";
 return [`# ${m.name} — guadagni ${m.month}`,``,"Netto gestionale stimato; fiscalità personale attribuita ai ricavi, non dichiarazione fiscale.",``,
  `| Voce | Importo |`,`|---|---:|`,`| Ricavi spettanti osservati | ${money(m.revenue,m.revenueUpper)} |`,`| Costi censiti | ${money(m.costs)} |`,`| Accantonamento fiscale | ${money(m.reserve,m.reserveUpper)} |`,`| Netto dopo tasse stimato | ${money(m.net,m.netUpper)} |`,`| Incassi ricevuti registrati | ${money(m.received)} |`,``,
  `Stima ${m.netComplete?'con costi confermati e copertura completa':'provvisoria sui dati disponibili; costi non registrati esclusi'}${m.through?'; dati fino al '+m.through:''}.`,
  ...m.channels.map(c=>`- ${c.channel}: ${money(c.value)}; ${c.complete?"periodo completo":"parziale"}; ${c.note}`),``,...m.issues.map(i=>"- "+i),``,m.profile?`Profilo ${m.profile.year}: ${m.profile.provenance}; aggiornato ${m.profile.asOf}. Modalità ${m.profile.mode}.`:"Profilo fiscale assente.",
  "Gli incassi non si sommano ai ricavi. Costi comuni non attribuiti e movimenti mancanti non sono inclusi.",""].join("\n");
}
