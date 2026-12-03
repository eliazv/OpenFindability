/**
 * Optional owner-authorized GA4 -> private Google Sheet.
 * Deploy as a separate Apps Script project. No public web app; no service account JSON.
 * Enable Analytics Admin API, Analytics Data API, and Google Sheets API in its Cloud project.
 * Set SPREADSHEET_ID in script properties (private workbook), then run setupGa4Sync().
 */
var OF_GA4 = {
  tz: "Europe/Rome",
  tabs: {
    GA4_Properties: ["property_id","name","account","enabled"],
    GA4_Daily: ["property_id","date","active_users","sessions","views","key_events","timezone","quality","fetched_at"],
    GA4_Overview: ["property_id","start_date","end_date","active_users","total_users","sessions","views","key_events","timezone","quality","fetched_at"],
    GA4_Events: ["property_id","start_date","end_date","event_name","event_count","key_events","total_users","timezone","quality","fetched_at"],
    GA4_Acquisition: ["property_id","start_date","end_date","channel","source_medium","sessions","engaged_sessions","key_events","session_key_event_rate","timezone","quality","fetched_at"],
    GA4_Landing: ["property_id","start_date","end_date","hostname","landing_page","sessions","engaged_sessions","key_events","session_key_event_rate","timezone","quality","fetched_at"],
    GA4_Coverage: ["property_id","report","start_date","end_date","returned_rows","provider_row_count","quality","fetched_at"],
    GA4_Status: ["property_id","status","attempted_at","message"]
  },
  batchSize: 8,
  maxRows: 20000
};
function ga4Workbook_() {
  var props=PropertiesService.getScriptProperties(), id=props.getProperty("SPREADSHEET_ID");
  var ss=id?SpreadsheetApp.openById(id):SpreadsheetApp.getActiveSpreadsheet();
  if(!ss)throw new Error("Set SPREADSHEET_ID to your private Google Sheet in Script Properties.");
  return ss;
}
function ga4Id_(s) {
  var id=String(s).replace(/^properties\//,"");
  if(!/^\d{1,20}$/.test(id))throw new Error("Invalid numeric GA4 property ID.");
  return id;
}
function ga4Fetch_(url,body) {
  var options={headers:{Authorization:"Bearer "+ScriptApp.getOAuthToken()},muteHttpExceptions:true,followRedirects:false};
  if(body){options.method="post";options.contentType="application/json";options.payload=JSON.stringify(body);}
  var r=UrlFetchApp.fetch(url,options),status=r.getResponseCode();
  if(status<200||status>=300)throw new Error("Google API HTTP "+status);
  return JSON.parse(r.getContentText());
}
function ga4Tab_(ss,name) {
  var head=OF_GA4.tabs[name],sheet=ss.getSheetByName(name)||ss.insertSheet(name);
  if(sheet.getLastRow()===0){sheet.getRange(1,1,1,head.length).setValues([head]);sheet.setFrozenRows(1);}
  else if(sheet.getRange(1,1,1,head.length).getValues()[0].join("|")!==head.join("|"))throw new Error("Unexpected headers in "+name+". Refusing to overwrite.");
  return sheet;
}
function ga4Read_(sheet,width){
  var count=sheet.getLastRow()-1;if(count<=0)return [];
  return sheet.getRange(2,1,count,width).getValues().filter(function(row){return row[0]!=="";}).map(function(row){return row.map(function(v){return v instanceof Date?Utilities.formatDate(v,"GMT","yyyy-MM-dd"):v;});});
}
function ga4Write_(ss,updates){
  var data=[],clear=[];
  Object.keys(updates).forEach(function(name){
    var sheet=ga4Tab_(ss,name),head=OF_GA4.tabs[name],rows=updates[name],old=sheet.getLastRow(),end=rows.length+1;
    if(rows.length>OF_GA4.maxRows)throw new Error("Sheet row safety limit reached for "+name);
    if(sheet.getMaxRows()<end)sheet.insertRowsAfter(sheet.getMaxRows(),end-sheet.getMaxRows());
    var col=String.fromCharCode(64+head.length);
    data.push({range:"'"+name+"'!A1:"+col+end,values:[head].concat(rows)});
    if(old>end)clear.push("'"+name+"'!A"+(end+1)+":"+col+old);
  });
  var base="https://sheets.googleapis.com/v4/spreadsheets/"+encodeURIComponent(ss.getId())+"/values:";
  // RAW is essential: event names and landing paths are external text, not formulas.
  if(data.length)ga4Fetch_(base+"batchUpdate",{valueInputOption:"RAW",data:data});
  if(clear.length)ga4Fetch_(base+"batchClear",{ranges:clear});
}
function ga4Inventory_(){
  var out=[],token="";
  for(var page=0;page<50;page++){
    var url="https://analyticsadmin.googleapis.com/v1beta/accountSummaries?pageSize=200"+(token?"&pageToken="+encodeURIComponent(token):"");
    var r=ga4Fetch_(url);
    (r.accountSummaries||[]).forEach(function(a){(a.propertySummaries||[]).forEach(function(p){if(p.property)out.push([ga4Id_(p.property),p.displayName||"",a.account||"",false]);});});
    token=r.nextPageToken||"";
    if(!token){var seen={};return out.filter(function(row){if(seen[row[0]])return false;seen[row[0]]=true;return true;});}
  }
  throw new Error("GA4 inventory exceeded pagination safety limit.");
}
function refreshGa4Properties(){
  var lock=LockService.getScriptLock();if(!lock.tryLock(1000))throw new Error("GA4 sync already running.");
  try{
    var ss=ga4Workbook_(),sheet=ga4Tab_(ss,"GA4_Properties"),old=ga4Read_(sheet,4),enabled={};
    old.forEach(function(r){enabled[String(r[0])]=r[3]===true||String(r[3]).toLowerCase()==="true";});
    var rows=ga4Inventory_().map(function(r){r[3]=enabled[r[0]]===true;return r;});
    ga4Write_(ss,{GA4_Properties:rows});
    Logger.log("Discovered "+rows.length+" GA4 properties. Enable only properties to export.");
  }finally{lock.releaseLock();}
}
function setupGa4Sync(){
  var ss=ga4Workbook_();PropertiesService.getScriptProperties().setProperty("SPREADSHEET_ID",ss.getId());
  Object.keys(OF_GA4.tabs).forEach(function(name){ga4Tab_(ss,name);});
  refreshGa4Properties();
  ScriptApp.getProjectTriggers().forEach(function(t){if(t.getHandlerFunction()==="syncGa4Daily")ScriptApp.deleteTrigger(t);});
  ScriptApp.newTrigger("syncGa4Daily").timeBased().everyDays(1).atHour(7).inTimezone(OF_GA4.tz).create();
  Logger.log("GA4 trigger installed. Enable desired properties then run syncGa4Daily.");
}
function ga4Dates_(today,days){
  // Conservative D-3 cutoff avoids treating incomplete current GA4 dates as final.
  var d=new Date(today+"T12:00:00Z");
  d.setUTCDate(d.getUTCDate()-3);
  var end=d.toISOString().slice(0,10);d.setUTCDate(d.getUTCDate()-(days-1));
  return {startDate:d.toISOString().slice(0,10),endDate:end};
}
function ga4Reports_(today){
  var daily=ga4Dates_(today,90),window=ga4Dates_(today,28);
  return [
    {tab:"GA4_Daily",period:daily,dimensions:["date"],metrics:["activeUsers","sessions","screenPageViews","keyEvents"],limit:100,sort:null},
    {tab:"GA4_Overview",period:window,dimensions:[],metrics:["activeUsers","totalUsers","sessions","screenPageViews","keyEvents"],limit:1,sort:null},
    {tab:"GA4_Events",period:window,dimensions:["eventName"],metrics:["eventCount","keyEvents","totalUsers"],limit:150,sort:"eventCount"},
    {tab:"GA4_Acquisition",period:window,dimensions:["sessionDefaultChannelGroup","sessionSourceMedium"],metrics:["sessions","engagedSessions","keyEvents","sessionKeyEventRate"],limit:100,sort:"sessions"},
    {tab:"GA4_Landing",period:window,dimensions:["hostName","landingPage"],metrics:["sessions","engagedSessions","keyEvents","sessionKeyEventRate"],limit:100,sort:"sessions"}
  ];
}
function ga4Body_(report){
  var body={dateRanges:[report.period],dimensions:report.dimensions.map(function(name){return {name:name};}),metrics:report.metrics.map(function(name){return {name:name};}),limit:report.limit,returnPropertyQuota:true};
  var order=report.dimensions.map(function(name){return {dimension:{dimensionName:name}};});
  if(report.sort)order.unshift({metric:{metricName:report.sort},desc:true});
  if(order.length)body.orderBys=order;
  return body;
}
function ga4Quality_(response){
  var m=response.metadata||{},flags=[];
  if(m.subjectToThresholding)flags.push("thresholded");
  if(m.dataLossFromOtherRow)flags.push("other_row");
  if((m.samplingMetadatas||[]).length)flags.push("sampled");
  if((response.rowCount||0)>(response.rows||[]).length)flags.push("top_rows_only");
  return flags.join(",")||"standard";
}
function ga4Rows_(id,report,response,at){
  var q=ga4Quality_(response),tz=(response.metadata||{}).timeZone||"";
  return (response.rows||[]).map(function(row){
    var dims=(row.dimensionValues||[]).map(function(v){return String(v.value===undefined?"":v.value);});
    var metrics=(row.metricValues||[]).map(function(v){var raw=v.value;var n=raw===undefined||raw===""?NaN:Number(raw);if(!Number.isFinite(n))throw new Error("Invalid GA4 metric");return n;});
    if(dims.length!==report.dimensions.length||metrics.length!==report.metrics.length)throw new Error("GA4 response shape mismatch.");
    if(report.tab==="GA4_Daily"){
      if(!/^\d{8}$/.test(dims[0]))throw new Error("Invalid GA4 date.");
      var date=dims[0].slice(0,4)+"-"+dims[0].slice(4,6)+"-"+dims[0].slice(6,8);
      return [id,date].concat(metrics,[tz,q,at]);
    }
    return [id,report.period.startDate,report.period.endDate].concat(dims,metrics,[tz,q,at]);
  });
}
function ga4Replace_(old,id,rows){return old.filter(function(r){return String(r[0])!==id;}).concat(rows);}
function syncGa4Daily(){
  var lock=LockService.getScriptLock();if(!lock.tryLock(1000))throw new Error("GA4 sync already running.");
  try{
    var ss=ga4Workbook_(),props=PropertiesService.getScriptProperties(),ids=ga4Read_(ga4Tab_(ss,"GA4_Properties"),4).filter(function(r){return r[3]===true||String(r[3]).toLowerCase()==="true";}).map(function(r){return ga4Id_(r[0]);});
    ids=Array.from(new Set(ids));if(!ids.length)return;
    var cursor=Number(props.getProperty("GA4_CURSOR")||0);if(!Number.isInteger(cursor)||cursor<0)cursor=0;cursor=cursor%ids.length;
    var reports=ga4Reports_(Utilities.formatDate(new Date(),OF_GA4.tz,"yyyy-MM-dd")),updates={};
    reports.map(function(r){return r.tab;}).concat(["GA4_Coverage","GA4_Status"]).forEach(function(name){updates[name]=ga4Read_(ga4Tab_(ss,name),OF_GA4.tabs[name].length);});
    var processed=0,started=Date.now();
    // Bound a single trigger invocation; large portfolios rotate fairly through the list.
    while(processed<Math.min(ids.length,OF_GA4.batchSize)&&Date.now()-started<240000){
      var id=ids[(cursor+processed)%ids.length],at=new Date().toISOString();
      try{
        var fresh={},coverage=[];
        reports.forEach(function(report){
          var response=ga4Fetch_("https://analyticsdata.googleapis.com/v1beta/properties/"+id+":runReport",ga4Body_(report));
          fresh[report.tab]=ga4Rows_(id,report,response,at);
          coverage.push([id,report.tab,report.period.startDate,report.period.endDate,fresh[report.tab].length,response.rowCount===undefined?fresh[report.tab].length:response.rowCount,ga4Quality_(response),at]);
        });
        // Only replace previously successful data after all five provider reports succeeded.
        Object.keys(fresh).forEach(function(name){updates[name]=ga4Replace_(updates[name],id,fresh[name]);});
        updates.GA4_Coverage=ga4Replace_(updates.GA4_Coverage,id,coverage);
        updates.GA4_Status=ga4Replace_(updates.GA4_Status,id,[[id,"success",at,""]]);
      }catch(e){
        var message=String(e&&e.message||"");var code=/^Google API HTTP \d{3}$/.test(message)?message:"Report failed; previous data retained.";
        updates.GA4_Status=ga4Replace_(updates.GA4_Status,id,[[id,"failed",at,code]]);
      }
      processed++;
    }
    ga4Write_(ss,updates);
    props.setProperty("GA4_CURSOR",String((cursor+processed)%ids.length));
  }finally{lock.releaseLock();}
}
