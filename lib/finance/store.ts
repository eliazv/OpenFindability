import {eq} from "drizzle-orm";
import {randomUUID} from "node:crypto";
import type {AppDb} from "@/lib/db/client";
import {getSqliteHandle} from "@/lib/db/client";
import {financeRecords,connectorRuns} from "@/lib/db/schema";
import {emptyFinance,profileSchema,settingsSchema,monthSettingsSchema,revenueSchema,entrySchema} from "./model";

const schemas={profile:profileSchema,settings:settingsSchema,monthSettings:monthSettingsSchema,revenue:revenueSchema,entry:entrySchema};
export type FinanceKind=keyof typeof schemas;
export function readFinance(database:AppDb){
 const result=emptyFinance();
 for(const row of database.select().from(financeRecords).all()){
  const parsed=schemas[row.kind as FinanceKind]?.safeParse(row.payload);
  if(!parsed?.success){result.issues.push("Record economico non valido: "+row.key);continue;}
  if(!result.updatedAt||row.fetchedAt>result.updatedAt)result.updatedAt=row.fetchedAt;
  switch(row.kind){
   case "profile":{
    result.profiles.push(profileSchema.parse(row.payload));
    const raw=row.rawJson as {issues?:unknown};
    if(Array.isArray(raw?.issues))result.issues.push(...raw.issues.filter((x):x is string=>typeof x==='string'));
    break;
   }
   case "settings":result.settings[row.projectSlug!]=settingsSchema.parse(row.payload);break;
   case "monthSettings":result.monthSettings[row.projectSlug+":"+row.month]=monthSettingsSchema.parse(row.payload);break;
   case "revenue":result.revenues.push(revenueSchema.parse(row.payload));break;
   case "entry":result.entries.push(entrySchema.parse(row.payload));break;
  }
 }
 return result;
}
export function saveFinance(database:AppDb,kind:FinanceKind,payload:unknown,rawJson:unknown=payload,projectSlug?:string,month?:string){
 const valid=schemas[kind].parse(payload);
 let key:string;
 switch(kind){
  case "profile":key="profile:"+profileSchema.parse(valid).year;break;
  case "settings":if(!projectSlug)throw new Error("Progetto richiesto");key="settings:"+projectSlug;break;
  case "monthSettings":if(!projectSlug||!month)throw new Error("Progetto e mese richiesti");key="month-settings:"+projectSlug+":"+month;break;
  case "revenue":{const r=revenueSchema.parse(valid);projectSlug=r.projectSlug;month=r.month;key="revenue:"+projectSlug+":"+month+":"+r.channel;break;}
  case "entry":{const r=entrySchema.parse(valid);projectSlug=r.projectSlug??undefined;month=r.month;key="entry:"+r.id;break;}
 }
 const at=new Date().toISOString();
 const native=getSqliteHandle(database);
 native.transaction(()=>{
  if(kind==='revenue'){
   const incoming=revenueSchema.parse(valid);
   const existing=database.select().from(financeRecords).where(eq(financeRecords.key,key)).get();
   if(existing){const prior=revenueSchema.parse(existing.payload);
    // Automatic estimates must not replace official/manual reconciliation.
    if(incoming.source==='RevenueCat'&&(prior.reconciled||prior.source!=='RevenueCat'||prior.through>incoming.through))return;
   }
  }
  database.insert(financeRecords).values({key,kind,projectSlug,month,payload:valid,rawJson,fetchedAt:at}).onConflictDoUpdate({target:financeRecords.key,set:{payload:valid,rawJson,fetchedAt:at,projectSlug,month}}).run();
  native.prepare("UPDATE _openfindability_store_revision SET revision=revision+1 WHERE id=1").run();
 }).immediate();
 return key;
}
export function logFinanceRun(database:AppDb,status:"success"|"failed"|"partial",stats:Record<string,unknown>,startedAt=new Date().toISOString()){
 const n=getSqliteHandle(database);n.transaction(()=>{
  database.insert(connectorRuns).values({id:randomUUID(),source:"finance",status,startedAt,finishedAt:new Date().toISOString(),stats}).run();
  n.prepare("UPDATE _openfindability_store_revision SET revision=revision+1 WHERE id=1").run();
 }).immediate();
}
export function deleteFinanceEntry(database:AppDb,id:string,slug:string){
 const row=database.select().from(financeRecords).where(eq(financeRecords.key,"entry:"+id)).get();
 if(!row||row.projectSlug!==slug)throw new Error("Movimento non trovato");
 const n=getSqliteHandle(database);n.transaction(()=>{database.delete(financeRecords).where(eq(financeRecords.key,row.key)).run();n.prepare("UPDATE _openfindability_store_revision SET revision=revision+1 WHERE id=1").run();}).immediate();
}
