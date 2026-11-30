import test from "node:test";
import assert from "node:assert/strict";
import { promises as fs } from "node:fs";
import path from "node:path";
import os from "node:os";
import { completionSourceSummary, parseProductSnapshot, productWindows, fraction, latestProductSnapshot } from "../lib/analytics/product-analytics";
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
test("completion contract accepts all source/action combinations and rejects arbitrary values", async () => {
  const sources = ["card_button", "swipe", "detail", "desktop_row", "bulk_action", "notification", "other"];
  const actions = ["completed", "reactivated", "undone", "other"];
  const snapshot = {...fixture(), cohorts: {...fixture().cohorts, product_signals:
    ["ANDROID", "IOS"].flatMap(platform => sources.flatMap(source => actions.map(action => ({
      platform, event_name: "deadline_completion_action", segment: `${source}:${action}`, users: "5", events: "10",
    }))))}};
  const parsed = parseProductSnapshot(snapshot, "demo");
  assert.equal(parsed.cohorts.product_signals.length, 56);
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "completion-contract-"));
  try {
    const file = path.join(root, "export.json");
    await fs.writeFile(file, JSON.stringify(snapshot));
    await importProductSnapshot(file, "demo", {root, apply: true});
    assert.deepEqual((await readProductSnapshots("demo", root)).snapshots, [parsed]);
  } finally { await fs.rm(root, {recursive: true, force: true}); }
  for (const segment of ["card_button:clicked", "some_deadline:completed", "card_button:completed:raw"]) {
    assert.throws(() => parseProductSnapshot({...snapshot, cohorts: {...snapshot.cohorts,
      product_signals: [{...snapshot.cohorts.product_signals[0], segment}]}}));
  }
});

test("completion summaries keep suppressed rows unknown and lifecycle events separate", () => {
  const signal = (platform: string, segment: string, events: number) =>
    ({platform, event_name: "deadline_completion_action", segment, users: 5, events});
  const parsed = parseProductSnapshot({...fixture(), cohorts: {...fixture().cohorts, product_signals: [
    signal("ANDROID", "card_button:completed", 20), signal("ANDROID", "card_button:undone", 5),
    signal("IOS", "card_button:completed", 8), signal("IOS", "swipe:reactivated", 7),
    signal("ANDROID", "other:other", 5),
    {platform: "ANDROID", event_name: "scadenza_completed", segment: "all", users: 5, events: 100},
  ]}});
  assert.deepEqual(completionSourceSummary(parsed), [
    {platform: "ANDROID", source: "card_button", completed: 20, reactivated: null, undone: 5, undoRatio: 0.25},
    {platform: "IOS", source: "card_button", completed: 8, reactivated: null, undone: null, undoRatio: null},
    {platform: "IOS", source: "swipe", completed: null, reactivated: 7, undone: null, undoRatio: null},
  ]);
});

test("RevenueCat unavailable charts do not become zero",async()=>{
  const fetcher:typeof fetch=async(input)=>{
    const url=String(input);
    const query=new URL(url).searchParams;
    assert.equal(query.get("resolution"),"2");
    assert.equal(query.get("end_date"),"2026-11-30");
    assert.equal(query.get("aggregate"),"total");
    return url.includes("trial_conversion_rate")?new Response(JSON.stringify({summary:{total:{"App Store":{"Trial Starts":30,"Completed Trials":24,"Conversions":18}}}}),{status:200}):new Response("",{status:403});
  };
  const charts=await collectRevenueCatProductCharts("project","test-key","2026-11-30",fetcher);
  const summary=revenueCatStoreSummary({_openfindability:{productRevenueCatCharts:charts}});
  assert.equal(summary?.unavailable,3);
  assert.equal(summary?.rows[0].conversions,18);
  assert.equal(summary?.rows[1].conversions,null);
  assert.equal(summary?.rows[0].currency,null);
});

test("RevenueCat uses the provider chart currency without guessing from overview", () => {
  const summary=revenueCatStoreSummary({_openfindability:{productRevenueCatCharts:{schemaVersion:1,
    startDate:"2026-01-01",snapshotDate:"2026-11-30",charts:[{
      name:"revenue",status:"available",payload:{yaxis_currency:"EUR",summary:{total:{"App Store":{Revenue:42.5}}}},
    }]}}});
  assert.equal(summary?.rows[0].revenue,42.5);
  assert.equal(summary?.rows[0].currency,"EUR");
  assert.equal(summary?.rows[1].revenue,null);
});
