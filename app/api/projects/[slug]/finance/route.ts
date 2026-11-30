import {NextResponse} from "next/server";
import {randomUUID} from "node:crypto";
import {localRequestError} from "@/lib/dashboard/local-request";
import {db} from "@/lib/db/client";
import {readProjects,readDashboardData} from "@/lib/store";
import {saveFinance,readFinance,deleteFinanceEntry,logFinanceRun} from "@/lib/finance/store";
import {collectMonthlyRevenue} from "@/lib/finance/revenuecat";
import {monthSchema,projectFinance,previousMonth,financeReport,monthBounds} from "@/lib/finance/model";
export const runtime="nodejs";
export async function GET(request:Request,{params}:{params:Promise<{slug:string}>}){
 const denied=localRequestError(request);if(denied)return NextResponse.json({error:denied},{status:403});
 try{const {slug}=await params,data=await readDashboardData("revenue",slug),p=data.projects.find(p=>p.slug===slug);if(!p)return NextResponse.json({error:"Progetto non trovato"},{status:404});
  const url=new URL(request.url),month=monthSchema.parse(url.searchParams.get('month')??previousMonth()),m=projectFinance(data,p,readFinance(db),month);
  if(url.searchParams.get('format')==='md')return new Response(financeReport(m),{headers:{'Content-Type':'text/markdown; charset=utf-8','Content-Disposition':`attachment; filename="${slug}-${month}-guadagni.md"`}});
  return NextResponse.json(m);
 }catch{return NextResponse.json({error:"Mese non valido"},{status:400});}
}
export async function POST(request:Request,{params}:{params:Promise<{slug:string}>}){
 const denied=localRequestError(request,true);if(denied)return NextResponse.json({error:denied},{status:403});
 try{const {slug}=await params,p=(await readProjects()).find(p=>p.slug===slug);if(!p)return NextResponse.json({error:"Progetto non trovato"},{status:404});
  if(Number(request.headers.get('content-length')??0)>16000)throw new Error("Richiesta troppo grande");
  const body=await request.json();
  if(body.action==='sync'){
   const month=monthSchema.parse(body.month),through=new Date(Date.now()-86400000).toISOString().slice(0,10),at=new Date().toISOString();
   try{const result=await collectMonthlyRevenue(p,month,through);saveFinance(db,'revenue',result.row,result.rawJson);logFinanceRun(db,'success',{operation:'revenuecat-month',slug,month},at);}
   catch(e){logFinanceRun(db,'failed',{operation:'revenuecat-month',slug,month,error:e instanceof Error?e.message:'Errore'},at);throw e;}
  }
  else if(body.action==='revenue'){
   const month=monthSchema.parse(body.month),through=monthBounds(month).to;
   if(through>=new Date().toISOString().slice(0,10))throw new Error("Per un riepilogo completo seleziona un mese chiuso");
   saveFinance(db,'revenue',{projectSlug:slug,month,channel:body.channel,grossEur:body.grossEur,proceedsEur:body.proceedsEur,taxableEur:body.taxableEur,reconciled:body.reconciled,source:body.source,through},body);
  }
  else if(body.action==='profile')saveFinance(db,'profile',body.profile,body);
  else if(body.action==='settings')saveFinance(db,'settings',body.settings,body,slug);
  else if(body.action==='review')saveFinance(db,'monthSettings',{costsReviewed:body.costsReviewed},body,slug,monthSchema.parse(body.month));
  else if(body.action==='entry'){
   const month=monthSchema.parse(body.month),today=new Date().toISOString().slice(0,10);
   if(body.kind==='payout'&&(!body.date||body.date>today||body.date.slice(0,7)!==month))throw new Error("Per l’incasso serve una data effettiva nel mese selezionato");
   if(body.date&&body.date>today)throw new Error("Data futura non ammessa");
   saveFinance(db,'entry',{id:randomUUID(),projectSlug:slug,month,kind:body.kind,amountEur:body.amountEur,label:body.label,date:body.date,reference:body.reference},body);
   saveFinance(db,'monthSettings',{costsReviewed:false},body,slug,month);
  }else if(body.action==='delete'){deleteFinanceEntry(db,body.id,slug);saveFinance(db,'monthSettings',{costsReviewed:false},body,slug,monthSchema.parse(body.month));}
  else throw new Error("Azione non valida");
  return NextResponse.json({ok:true});
 }catch(e){return NextResponse.json({error:e instanceof Error?e.message:"Dati non validi"},{status:400});}
}
