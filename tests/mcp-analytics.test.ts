import test from "node:test";
import assert from "node:assert/strict";
import { checkPeriod,propertyId,withinProperty,gaBody,scBody,createGaReports,createScReports,funnelBody } from "../lib/connectors/analytics-reports";
import type { createGscClient } from "../lib/connectors/gsc";
const period={startDate:"2026-01-01",endDate:"2026-01-28"};
test("strict dates, property IDs and URL boundaries",()=>{
 assert.throws(()=>checkPeriod("2026-02-31","2026-03-01"));assert.throws(()=>checkPeriod("2026-01-01","2025-01-01"));assert.throws(()=>checkPeriod("2024-01-01","2026-01-01"));
 assert.equal(propertyId("properties/123"),"123");assert.throws(()=>propertyId("123/../../x"));
 assert.equal(withinProperty("sc-domain:example.com","https://a.example.com/a"),true);
 assert.equal(withinProperty("sc-domain:example.com","https://evil-example.com/a"),false);
 assert.equal(withinProperty("https://example.com/blog/","https://example.com/blogger"),false);
});
test("GA4 validates dimensions, unique totals and stable order",()=>{
 const base={propertyId:"123",...period,dimensions:[],metrics:["activeUsers"],offset:0,limit:100};
 assert.deepEqual(gaBody(base).dimensions,[]);
 assert.throws(()=>gaBody({...base,dimensions:["userId"]}));assert.throws(()=>gaBody({...base,metrics:["activeUsers","activeUsers"]}));assert.throws(()=>gaBody({...base,offset:-1}));
 assert.deepEqual(gaBody({...base,dimensions:["date"]}).orderBys,[{dimension:{dimensionName:"date"}}]);
});
test("GSC search type and filters",()=>{
 const i={siteUrl:"sc-domain:example.com",...period,dimensions:["page"],type:"web" as const,dataState:"final" as const,offset:0,limit:100};
 assert.equal(scBody(i).startRow,0);assert.throws(()=>scBody({...i,type:"discover",dimensions:["query"]}));assert.equal(scBody({...i,dimensions:[]}).dimensions.length,0);
});
test("GA4 discovery pagination, property guard and report pagination",async()=>{
 const calls:string[]=[];
 const request:typeof fetch=async(input,init)=>{
  const url=String(input);calls.push(url);
  if(url.includes("accountSummaries"))return Response.json(url.includes("pageToken")?{accountSummaries:[{propertySummaries:[{property:"properties/456"}]}]}:{accountSummaries:[{propertySummaries:[{property:"properties/123"}]}],nextPageToken:"next"});
  assert.equal(JSON.parse(String(init?.body)).returnPropertyQuota,true);
  return Response.json({rows:[{metricValues:[{value:"10"}]}],rowCount:2,metadata:{timeZone:"Europe/Rome"}});
 };
 const ga=createGaReports(request,async()=>"test-token");
 assert.equal((await ga.list()).length,2);
 const i={propertyId:"123",...period,dimensions:[],metrics:["activeUsers"],limit:1,offset:0};
 assert.equal((await ga.report(i)).pagination.nextOffset,1);await assert.rejects(ga.report({...i,propertyId:"999"}));assert.equal(calls.length,3);
});
test("GSC discovery guard and position omitted for Discover",async()=>{
 let calls=0;
 const mock={sites:{list:async()=>({data:{siteEntry:[{siteUrl:"sc-domain:example.com",permissionLevel:"siteOwner"}]}})},searchanalytics:{query:async()=>{calls++;return {data:{rows:[{clicks:1,impressions:10,ctr:.1,position:0}]}};}}};
 const gsc=createScReports(async()=>mock as unknown as Awaited<ReturnType<typeof createGscClient>>);
 const i={siteUrl:"sc-domain:example.com",...period,dimensions:[],type:"discover" as const,dataState:"final" as const,limit:1,offset:0};
 assert.equal((await gsc.report(i)).rows[0].position,null);await assert.rejects(gsc.report({...i,siteUrl:"sc-domain:other.com"}));assert.equal(calls,1);
});

test("GA4 funnel uses sequential event filters, not unrelated event totals",()=>{
 const input={...period,steps:[{name:"Open",eventName:"session_start"},{name:"Purchase",eventName:"purchase"}],open:false};
 assert.equal(funnelBody(input).funnel.steps[1].filterExpression.funnelEventFilter.eventName,"purchase");
 assert.throws(()=>funnelBody({...input,steps:[input.steps[0]]}));
 assert.throws(()=>funnelBody({...input,steps:[input.steps[0],{name:"Bad",eventName:"invalid name"}]}));
});
