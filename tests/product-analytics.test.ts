import test from "node:test";
import assert from "node:assert/strict";
import { promises as fs } from "node:fs";
import path from "node:path";
import os from "node:os";
import { parseProductSnapshot, productWindows, fraction, latestProductSnapshot } from "../lib/analytics/product-analytics";
import { importProductSnapshot, readProductSnapshots } from "../lib/analytics/product-analytics-store";
import { collectRevenueCatProductCharts, revenueCatStoreSummary } from "../lib/analytics/product-revenuecat";

function fixture() {
  return {schemaVersion:1,project:"demo",source:"ga4_bigquery_native",snapshotDate:"2026-11-30",timezone:"Europe/Rome",
    coverage:{days:35,expected:35,extendedDays:null,extendedExpected:118},
    cohorts:{sync_limit:[],paywall:[],activation_d7:[],checkout:[],trial_usage:[],
      onboarding:[{platform:"ANDROID",first_opens:"20",onboarding_completed:"12",first_deadline:"10",milestone_3:"8"}],product_signals:[]}};
}

test("snapshot parses BigQuery counts and exposes mature windows",()=>{
  const parsed=parseProductSnapshot(fixture(),"demo");
  assert.equal(parsed.cohorts.onboarding[0].first_opens,20);
  assert.deepEqual(productWindows(parsed),{cohortStart:"2026-10-26",cohortEnd:"2026-11-22",observationEnd:"2026-11-29",signalsStart:"2026-11-02",extendedStart:"2026-08-04",extendedEnd:"2026-08-31"});
  assert.equal(fraction(0,0),null);
  assert.equal(latestProductSnapshot([parsed],"2026-11-29"),null);
});
test("rejects raw fields, undersized cohorts, impossible counts, duplicates and incompatible project",()=>{
  for(const row of [{...fixture().cohorts.onboarding[0],user_id:"raw"}, {...fixture().cohorts.onboarding[0],first_opens:"4"}, {...fixture().cohorts.onboarding[0],milestone_3:"11"}]){
    const f=fixture();f.cohorts.onboarding=[row];
    assert.throws(()=>parseProductSnapshot(f));
  }
  const f=fixture();f.cohorts.onboarding.push(f.cohorts.onboarding[0]);
  assert.throws(()=>parseProductSnapshot(f));
  assert.throws(()=>parseProductSnapshot(fixture(),"other"));
  assert.throws(()=>parseProductSnapshot({...fixture(),coverage:{...fixture().coverage,extendedDays:118}}));
});
test("dry-run does not write and valid dated snapshots can be imported",async()=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),"product-analytics-test-"));
  try{
    const file=path.join(root,"in.json");await fs.writeFile(file,JSON.stringify(fixture()));
    assert.equal((await importProductSnapshot(file,"demo",{root})).applied,false);
    assert.deepEqual(await readProductSnapshots("demo",root),{snapshots:[],invalidFiles:0});
    await importProductSnapshot(file,"demo",{root,apply:true});
    await importProductSnapshot(file,"demo",{root,apply:true});
    const result=await readProductSnapshots("demo",root);
    assert.equal(result.snapshots.length,1);assert.equal(result.invalidFiles,0);
    await assert.rejects(importProductSnapshot(file,"other",{root,apply:true}));
  }finally{await fs.rm(root,{recursive:true,force:true});}
});
test("RevenueCat unavailable charts do not become zero",async()=>{
  const fetcher:typeof fetch=async(input)=>{
    const url=String(input);
    return url.includes("trial_conversion_rate")?new Response(JSON.stringify({summary:{total:{"App Store":{"Trial Starts":30,"Completed Trials":24,"Conversions":18}}}}),{status:200}):new Response("",{status:403});
  };
  const charts=await collectRevenueCatProductCharts("project","test-key","2026-11-30",fetcher);
  const summary=revenueCatStoreSummary({_openfindability:{productRevenueCatCharts:charts}});
  assert.equal(summary?.unavailable,3);
  assert.equal(summary?.rows[0].conversions,18);
  assert.equal(summary?.rows[1].conversions,null);
  assert.equal(summary?.rows[0].currency,null);
});
