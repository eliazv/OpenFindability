import assert from "node:assert/strict";
import test from "node:test";
import {emptyFinance,projectFinance,portfolioFinance,type FiscalProfile} from "../lib/finance/model";
import {collectMonthlyRevenue,revenueCatAdsEvidence} from "../lib/finance/revenuecat";
import type {Project,AppData} from "../lib/types";
const p:Project={id:'p',slug:'demo',name:'Demo',type:'app',admobAppId:'ads',revenueCatProjectId:'rc',createdAt:'2026-01-01',updatedAt:'2026-01-01'};
const profile:FiscalProfile={year:2026,mode:'reserve',reserveRate:.2,coefficient:.67,substituteRate:.15,ivsRate:.156,minimumIncome:18000,minimumContributions:2800,maternity:0,annualReceipts:60000,deductiblePaidContributions:2000,asOf:'2026-11-30',provenance:'Synthetic'};
function fixture(){const f=emptyFinance();f.profiles=[profile];f.revenues=[{projectSlug:p.slug,month:'2026-10',channel:'purchases',grossEur:100,proceedsEur:70,adsExcluded:true,source:'RevenueCat',reconciled:false,through:'2026-10-31'}];const data={projects:[p],metricSnapshots:Array.from({length:31},(_,i)=>({id:'d'+i,projectId:p.id,source:'admob',date:'2026-10-'+String(i+1).padStart(2,'0'),revenue:10,currency:'EUR',createdAt:'2026-11-01'})),admobMediationMetrics:[]} as AppData;return {f,data};}
test('provider exclusion evidence produces a single net without manual confirmation',()=>{
 const {f,data}=fixture(),m=projectFinance(data,p,f,'2026-10');
 assert.equal(m.revenue,380);assert.equal(m.net,304);assert.equal(m.netUpper,304);assert.equal(m.hasOverlapRange,false);assert.equal(m.costsReviewed,false);assert.equal(m.netComplete,false);assert.equal(m.fees,30);assert.equal(m.gross,null);
});
test('portfolio includes provisional estimates, with per-metric coverage',()=>{
 const {f,data}=fixture(),m=projectFinance(data,p,f,'2026-10'),result=portfolioFinance([m]);
 assert.equal(result.totals.net.value,304);assert.equal(result.totals.revenue.value,380);assert.equal(result.estimated.length,1);assert.equal(result.complete.length,0);assert.equal(result.totals.costs.value,0);
});
test('ad evidence reconciles complete channel sums, currency and selectors',()=>{
 const payload={yaxis_currency:'EUR',user_selectors:{revenue_type:'proceeds'},summary:{total:{Total:{Proceeds:80},Subscriptions:{Proceeds:70},Ads:{Proceeds:10}}}};
 assert.equal(revenueCatAdsEvidence(payload,80),10);
 assert.equal(revenueCatAdsEvidence({...payload,yaxis_currency:'USD'},80),null);
 assert.equal(revenueCatAdsEvidence(payload,90),null);
 assert.equal(revenueCatAdsEvidence({...payload,unsupported_params:{segment:'channel'}},80),null);
 assert.equal(revenueCatAdsEvidence({...payload,summary:{total:{Total:{Proceeds:80},Subscriptions:{Proceeds:80}}}},80),0);
 assert.equal(revenueCatAdsEvidence({...payload,summary:{total:{Total:{Proceeds:80}}}},80),null);
});
test('collector removes verified SDK ads once and preserves the original amounts',async()=>{
 const fetcher:typeof fetch=async input=>{const u=new URL(String(input));
  if(u.pathname.endsWith('/charts/revenue'))return new Response(JSON.stringify({yaxis_currency:'EUR',user_selectors:{revenue_type:'proceeds'},summary:{total:{Total:{Proceeds:80},Subscriptions:{Proceeds:70},Ads:{Proceeds:10}}}}));
  return new Response(JSON.stringify({start_date:'2026-10-01',end_date:'2026-10-31',currency:'EUR',revenue_type:u.searchParams.get('revenue_type'),value:u.searchParams.get('revenue_type')==='proceeds'?80:100}));};
 const result=await collectMonthlyRevenue({...p,revenueCatApiKey:'synthetic'},'2026-10','2026-11-29',fetcher);
 assert.equal(result.row.proceedsEur,70);assert.equal(result.row.grossEur,90);assert.equal(result.row.adsExcluded,true);assert.equal((result.rawJson as {proceeds:{value:number}}).proceeds.value,80);
});
test('negative refunds remain losses in a partial month',()=>{
 const {f,data}=fixture();f.settings[p.slug]={enabled:true,expectedChannels:['direct'],revenueCatContainsAds:false,directSalesOutsideRevenueCat:true};
 f.revenues=[{projectSlug:p.slug,month:'2026-10',channel:'direct',grossEur:-50,proceedsEur:-50,source:'Refund',reconciled:false,through:'2026-10-20'}];
 const m=projectFinance(data,p,f,'2026-10');assert.equal(m.net,-50);assert.equal(m.reserve,0);assert.equal(m.status,'partial');
});
