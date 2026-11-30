import "dotenv/config";
import {readFile,mkdir,writeFile} from "node:fs/promises";
import {z} from "zod";
import {db,getSqliteHandle} from "@/lib/db/client";
import {readProjects,readDashboardData} from "@/lib/store";
import {saveFinance,readFinance,logFinanceRun} from "@/lib/finance/store";
import {profileSchema,entrySchema,revenueSchema,settingsSchema,monthSchema,projectFinance,previousMonth,financeReport} from "@/lib/finance/model";
import {collectMonthlyRevenue} from "@/lib/finance/revenuecat";
const args=process.argv.slice(2).filter(x=>x!=="--"),command=args[0],apply=args.includes("--apply");
const opt=(key:string)=>{const i=args.indexOf(key);return i<0?undefined:args[i+1];};
async function main(){
 const projects=await readProjects(),slug=opt('--slug'),p=projects.find(p=>p.slug===slug),month=monthSchema.parse(opt('--month')??previousMonth());
 if(command==='import'){
  const file=opt('--file');if(!file)throw new Error("Specificare --file");
  const raw=JSON.parse(await readFile(file,'utf8'));
  const bundle=z.object({schemaVersion:z.literal(1),profiles:z.array(profileSchema).default([]),revenues:z.array(revenueSchema).default([]),entries:z.array(entrySchema).default([]),settings:z.array(z.object({projectSlug:z.string(),settings:settingsSchema})).default([]),issues:z.array(z.string()).default([])}).parse(raw);
  for(const slug of [...bundle.revenues.map(r=>r.projectSlug),...bundle.entries.flatMap(r=>r.projectSlug?[r.projectSlug]:[]),...bundle.settings.map(r=>r.projectSlug)])if(!projects.some(p=>p.slug===slug))throw new Error("Progetto sconosciuto: "+slug);
  const keys=[...bundle.profiles.map(p=>'profile:'+p.year),...bundle.revenues.map(r=>`revenue:${r.projectSlug}:${r.month}:${r.channel}`),...bundle.entries.map(e=>'entry:'+e.id),...bundle.settings.map(s=>'settings:'+s.projectSlug)];
  if(new Set(keys).size!==keys.length)throw new Error("Record duplicati nello stesso import");
  console.log(JSON.stringify({apply,records:keys,issues:bundle.issues},null,2));
  if(!apply)return;
  const n=getSqliteHandle(db);n.transaction(()=>{
   for(const r of bundle.profiles)saveFinance(db,'profile',r,raw);
   for(const r of bundle.revenues)saveFinance(db,'revenue',r,r);
   for(const r of bundle.entries)saveFinance(db,'entry',r,r);
   for(const r of bundle.settings)saveFinance(db,'settings',r.settings,r,r.projectSlug);
   logFinanceRun(db,bundle.issues.length?'partial':'success',{operation:'import',records:keys.length,issues:bundle.issues});
  }).immediate();
 }else if(command==='sync'){
  const selected=slug?(p?[p]:[]):projects.filter(p=>p.revenueCatProjectId);if(!selected.length)throw new Error("Nessun progetto RevenueCat");
  if(!apply){console.log(JSON.stringify({preview:true,month,projects:selected.map(p=>p.slug),requestsPerProject:3,action:'Legge RevenueCat; salva riepiloghi mensili EUR locali solo con --apply'},null,2));return;}
  const through=new Date(Date.now()-86400000).toISOString().slice(0,10);let failures=0;
  for(const project of selected){const at=new Date().toISOString();try{const result=await collectMonthlyRevenue(project,month,through);saveFinance(db,'revenue',result.row,result.rawJson);logFinanceRun(db,'success',{operation:'revenuecat-month',slug:project.slug,month},at);console.log(project.slug+': importato '+month);}catch(e){failures++;logFinanceRun(db,'failed',{operation:'revenuecat-month',slug:project.slug,month,error:e instanceof Error?e.message:'Errore'},at);console.error(project.slug+': '+(e instanceof Error?e.message:'Errore'));}}
  if(failures)process.exitCode=1;
 }else if(command==='report'){
  if(!p)throw new Error("Specificare --slug valido");const data=await readDashboardData('revenue',p.slug),m=projectFinance(data,p,readFinance(db),month),report=financeReport(m);
  const dir='project/'+p.slug+'/reports';await mkdir(dir,{recursive:true});const file=dir+'/'+new Date().toISOString().slice(0,10)+'-guadagni-'+month+'.md';await writeFile(file,report,'utf8');console.log(file);
 }else throw new Error("Uso: npx tsx scripts/finance.ts import --file f [--apply] | sync [--slug s] [--month YYYY-MM] [--apply] | report --slug s [--month YYYY-MM]");
}
main().catch(e=>{if(apply&&command==='import')logFinanceRun(db,'failed',{operation:'import',error:e instanceof Error?e.message:'Errore'});console.error(e instanceof Error?e.message:'Errore finance');process.exitCode=1;});
