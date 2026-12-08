import { parseCsv, parseNonnegativeInteger } from "@/lib/csv";
export const CHANNELS = ["google","facebook","massimo","mirco","instagram","tiktok","whatsapp","partner","locali","marafone","newsletter","territorio","store_search","store_browse","external_referral","unknown"] as const;
export type Channel = typeof CHANNELS[number];
export const CHANNEL_LABELS:Record<Channel,string>={google:"Google",facebook:"Facebook",massimo:"Massimo",mirco:"Mirco",instagram:"Instagram",tiktok:"TikTok",whatsapp:"WhatsApp",partner:"Partner",locali:"Locali e materiali",marafone:"Marafone",newsletter:"Newsletter / email",territorio:"QR territorio",store_search:"Ricerca nello store",store_browse:"Navigazione nello store",external_referral:"Referral esterni",unknown:"Non attribuiti"};
export type Metric = "web_store_clicks"|"play_listing_acquisitions"|"apple_first_downloads"|"ga4_new_users"|"ga4_android_attribution"|"ga4_android_d7"|"ga4_self_report";
export type AcquisitionRow = {channel:Channel;provider:"play"|"apple"|"ga4"|"umami";metric:Metric;campaign:string;source:string;value:number};
const promoChannels = new Set<string>(CHANNELS.slice(0,12));
export function channelFor(campaign:string, source:string):Channel {
 const c=campaign.trim().toLowerCase(),s=source.trim().toLowerCase();
 const named=c.split("-")[0];
 if (/^[a-z0-9][a-z0-9-]{0,39}$/.test(c) && promoChannels.has(named)) return named as Channel;
 if (c.startsWith("qr_")) return "territorio";
 if (/^social_(facebook|instagram|tiktok)$/.test(c)) return c.slice(7) as Channel;
 if (/^(booking_email|events_newsletter)$/.test(c)) return "newsletter";
 if (c==="partner_guide") return "partner";
 if (/^(google play|app store) search$/.test(s)) return "store_search";
 if (/^(google play explore|app store browse)$/.test(s)) return "store_browse";
 if (/^(google|facebook|instagram|tiktok|whatsapp|massimo|mirco|partner|marafone|newsletter|territorio|locali)$/.test(s)) return s as Channel;
 if (/^(third-party referrals|app referrer|web referrer)$/.test(s)) return "external_referral";
 return "unknown";
}
const safeCampaign=(s:string)=>/^[a-zA-Z0-9_-]{1,40}$/.test(s)?s:"";
const storeSource=(s:string)=>/^(Google Play search|Google Play explore|Third-party referrals|Other|App Store search|App Store browse|App referrer|Web referrer|Unavailable|Institutional purchase|App Clip)$/i.test(s)?s:"Other / unavailable";
function required(headers:string[], names:string[]) {for(const name of names) if(!headers.includes(name)) throw new Error("Missing required acquisition column: "+name);}
function count(value:string|undefined){const result=parseNonnegativeInteger(value);if(result===undefined)throw new Error("Invalid or suppressed acquisition count; report not imported.");return result;}
export function aggregate(rows:AcquisitionRow[]):AcquisitionRow[]{
 const map=new Map<string,AcquisitionRow>();
 for(const row of rows){const key=JSON.stringify([row.channel,row.provider,row.metric,row.campaign,row.source]);const prev=map.get(key);const value=(prev?.value??0)+row.value;if(!Number.isSafeInteger(value)||value<0)throw new Error("Invalid acquisition total");map.set(key,{...row,value});}
 return [...map.values()].sort((a,b)=>a.provider.localeCompare(b.provider)||a.channel.localeCompare(b.channel)||a.campaign.localeCompare(b.campaign)||a.source.localeCompare(b.source));
}
export function parsePlayAcquisition(csv:string,pkg:string,month:string):AcquisitionRow[]{
 const {headers,rows}=parseCsv(csv);const normalized=headers.map(h=>h.toLowerCase());
 required(normalized,["date","package name","traffic source","utm source","utm campaign","store listing acquisitions"]);
 const seen=new Set<string>(); const result:AcquisitionRow[]=[];
 for(const cells of rows){const get=(key:string)=>cells[normalized.indexOf(key)]??"";
 if(get("package name")!==pkg)continue;
 const date=get("date");if(!/^\d{4}-\d{2}-\d{2}$/.test(date))throw new Error("Invalid Play report date");
 if(!date.startsWith(month+"-"))continue;
 const source=get("traffic source"),utm=get("utm source"),campaign=get("utm campaign");
 const identity=JSON.stringify([date,source,get("search term"),utm,campaign]);if(seen.has(identity))throw new Error("Duplicate Play traffic-source row");seen.add(identity);
 // Never export raw search terms, arbitrary referrer URLs or user IDs.
 const channel=channelFor(campaign,utm)||"unknown";
 result.push({channel:channel==="unknown"?channelFor(campaign,source):channel,provider:"play",metric:"play_listing_acquisitions",campaign:safeCampaign(campaign),source:storeSource(source),value:count(get("store listing acquisitions"))});
 }
 return aggregate(result);
}
export function parseAppleAcquisition(tsv:string,appId:string,month:string):AcquisitionRow[]{
 const lines=tsv.replace(/^\uFEFF/,"").split(/\r?\n/).filter(Boolean);
 if(!lines.length)throw new Error("Empty Apple report");
 const headers=lines[0].split("\t").map(x=>x.trim().toLowerCase());
 required(headers,["date","app apple identifier","download type","source type","counts"]);
 const result:AcquisitionRow[]=[];
 for(const line of lines.slice(1)){const cells=line.split("\t");if(cells.length!==headers.length)throw new Error("Malformed Apple TSV");
 const get=(key:string)=>cells[headers.indexOf(key)]??"";
 if(get("app apple identifier")!==appId||get("date")!==month+"-01"||get("download type").toLowerCase()!=="first-time download")continue;
 const campaign=get("campaign"),source=get("source type");
 result.push({channel:channelFor(campaign,source),provider:"apple",metric:"apple_first_downloads",campaign:safeCampaign(campaign),source:storeSource(source),value:count(get("counts"))});
 }
 return aggregate(result);
}
export function summarize(rows:AcquisitionRow[]){
 const metrics:Metric[]=["web_store_clicks","play_listing_acquisitions","apple_first_downloads","ga4_new_users","ga4_android_attribution","ga4_android_d7"];
 return CHANNELS.map(channel=>[channel,...metrics.map(metric=>{const values=rows.filter(r=>r.channel===channel&&r.metric===metric);return values.length?values.reduce((sum,r)=>sum+r.value,0):null;})]);
}
