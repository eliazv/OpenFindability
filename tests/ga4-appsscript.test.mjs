import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
const context=vm.createContext({});
vm.runInContext(readFileSync(new URL("../integrations/google-sheets-ga4/Code.gs",import.meta.url),"utf8"),context);
const result=(code)=>JSON.parse(JSON.stringify(vm.runInContext(code,context)));
test("GA4 export periods, aggregate overview and deterministic sorting",()=>{
 assert.deepEqual(result('ga4Dates_("2026-12-03",28)'),{startDate:"2026-11-03",endDate:"2026-11-30"});
 assert.deepEqual(result('ga4Reports_("2026-12-03")[1].dimensions'),[]);
 assert.equal(result('ga4Body_(ga4Reports_("2026-12-03")[2]).orderBys[0].metric.metricName'),"eventCount");
});
test("GA4 sheet rows retain coverage and numeric metrics",()=>{
 const row=result('ga4Rows_("123",ga4Reports_("2026-12-03")[0],{rowCount:2,metadata:{timeZone:"Europe/Rome",subjectToThresholding:true},rows:[{dimensionValues:[{value:"20261130"}],metricValues:[{value:"12"},{value:"14"},{value:"20"},{value:"3"}]}]},"timestamp")');
 assert.deepEqual(row,[["123","2026-11-30",12,14,20,3,"Europe/Rome","thresholded,top_rows_only","timestamp"]]);
 assert.deepEqual(result('ga4Replace_([["123",1],["456",2]],"123",[["123",3]])'),[["456",2],["123",3]]);
});
