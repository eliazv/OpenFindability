import {test} from "node:test";
import assert from "node:assert/strict";
import {parsePlayAcquisition,parseAppleAcquisition,summarize,channelFor} from "../lib/connectors/store-acquisition";
test("Play sources are disjoint and unknown metrics stay missing",()=>{
 const csv="Date,Package name,Traffic source,Search term,UTM source,UTM campaign,Store listing acquisitions,Store listing visitors\n2026-11-01,com.test,Google Play search,foo,,,4,9\n2026-11-02,com.test,Third-party referrals,,vitaromagna_web,massimo-imola,3,7";
 const rows=parsePlayAcquisition(csv,"com.test","2026-11");assert.equal(rows.find(r=>r.channel==="massimo")?.value,3);assert.equal(rows.find(r=>r.channel==="store_search")?.value,4);assert.equal(summarize(rows).find(r=>r[0]==="massimo")?.[3],null);
 assert.throws(()=>parsePlayAcquisition(csv+"\n2026-11-02,com.test,Third-party referrals,,vitaromagna_web,massimo-imola,3,7","com.test","2026-11"));
});
test("Apple only first downloads of the selected monthly report",()=>{
 const tsv="Date\tApp Apple Identifier\tDownload Type\tSource Type\tCampaign\tCounts\n2026-11-01\t1\tFirst-time Download\tWeb referrer\tfacebook-cesena\t5\n2026-11-01\t1\tRedownload\tWeb referrer\tfacebook-cesena\t40";
 assert.equal(parseAppleAcquisition(tsv,"1","2026-11")[0].value,5);
 assert.equal(channelFor("qr_imola-20261111","Third-party referrals"),"territorio");
 assert.equal(channelFor("","App Store search"),"store_search");
});

import {parseUmamiAcquisition} from "../lib/connectors/umami-acquisition";
test("Umami channel counts stay separate and reject duplicates",()=>{const rows=parseUmamiAcquisition([{value:"massimo",total:2},{value:"unknown",total:1}]);assert.equal(rows.find(r=>r.channel==="massimo")?.value,2);assert.equal(rows[0].metric,"web_store_clicks");assert.throws(()=>parseUmamiAcquisition([{value:"google",total:2},{value:"google",total:1}]));});
