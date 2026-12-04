// In-App Events: inspect an event, upload its card/details images and submit it for review.
//
//   npx tsx scripts/asc-app-events.ts --slug <slug> [--event <appEventId>] [--locale it]
//     [--card <1920x1080 png>] [--details <1080x1920 png>] [--submit] [--apply]
//
// Without --apply only GET requests are made: the event, its localization, current media
// and the planned changes are printed. With --apply the given images replace the existing
// media of the same type (EVENT_CARD / EVENT_DETAILS_PAGE) on that localization, and with
// --submit the event is added to a new review submission and sent to App Review. Submission
// is refused unless both media types are present.
import "dotenv/config";
import { readFile, stat } from "node:fs/promises";
import path from "node:path";
import { getAscToken } from "@/lib/connectors/appstoreconnect";
import { requestAscJson } from "@/lib/connectors/asc-request";
import { readProjects } from "@/lib/store";

type Json = { data: any; included?: any[] };
type AssetType = "EVENT_CARD" | "EVENT_DETAILS_PAGE";
const SIZES: Record<AssetType, [number, number][]> = {
  EVENT_CARD: [[1920, 1080], [3840, 2160]],
  EVENT_DETAILS_PAGE: [[1080, 1920], [2160, 3840]],
};
const OPEN_SUBMISSION_STATES = new Set(["READY_FOR_REVIEW", "WAITING_FOR_REVIEW", "IN_REVIEW", "UNRESOLVED_ISSUES", "CANCELING", "COMPLETING"]);

function parseArgs(argv: string[]) {
  const args: { slug?: string; event?: string; locale: string; card?: string; details?: string; submit: boolean; apply: boolean } = { locale: "it", submit: false, apply: false };
  for (let i = 0; i < argv.length; i += 1) {
    const key = argv[i];
    if (key === "--slug") args.slug = argv[++i];
    else if (key === "--event") args.event = argv[++i];
    else if (key === "--locale") args.locale = argv[++i];
    else if (key === "--card") args.card = argv[++i];
    else if (key === "--details") args.details = argv[++i];
    else if (key === "--submit") args.submit = true;
    else if (key === "--apply") args.apply = true;
    else if (key !== "--") throw new Error(`Unknown argument ${key}`);
  }
  if (!args.slug) throw new Error("Usage: asc-app-events.ts --slug <slug> [--event <id>] [--locale it] [--card png] [--details png] [--submit] [--apply]");
  return args;
}

/** PNG only: reads the IHDR chunk; Apple rejects images with an alpha channel. */
export function pngInfo(bytes: Buffer): { width: number; height: number; alpha: boolean } {
  if (bytes.subarray(0, 8).toString("hex") !== "89504e470d0a1a0a" || bytes.subarray(12, 16).toString("ascii") !== "IHDR") {
    throw new Error("Event media must be a PNG file.");
  }
  const colorType = bytes[25];
  return { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20), alpha: colorType === 4 || colorType === 6 };
}

async function loadImage(file: string, type: AssetType) {
  const bytes = await readFile(file);
  const info = pngInfo(bytes);
  if (!SIZES[type].some(([w, h]) => w === info.width && h === info.height)) {
    throw new Error(`${path.basename(file)} is ${info.width}x${info.height}; ${type} needs ${SIZES[type].map(([w, h]) => `${w}x${h}`).join(" or ")}.`);
  }
  if (info.alpha) throw new Error(`${path.basename(file)} has an alpha channel: export it as opaque RGB.`);
  return { file, bytes, size: (await stat(file)).size, ...info };
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const project = (await readProjects()).find((p) => p.slug === args.slug);
  if (!project?.appStoreTrackId) throw new Error(`Project ${args.slug} has no App Store app ID.`);
  const appId = String(project.appStoreTrackId);
  const token = await getAscToken();
  const api = <T = Json>(p: string, init: RequestInit = {}) => requestAscJson<T>(p, token, init);

  const events = (await api(`apps/${appId}/appEvents?limit=50`)).data;
  const event = args.event ? events.find((e: any) => e.id === args.event) : events.length === 1 ? events[0] : undefined;
  if (!event) throw new Error(`Choose the event with --event: ${events.map((e: any) => `${e.id} "${e.attributes.referenceName}" [${e.attributes.eventState}]`).join(", ") || "none found"}`);
  const a = event.attributes;
  console.log(`${args.apply ? "APPLY" : "Dry run"}: "${a.referenceName}" (${event.id}) [${a.eventState}] badge=${a.badge} priority=${a.priority}`);
  for (const s of a.territorySchedules ?? []) console.log(`  ${s.territories.join(",")}: publish ${s.publishStart}, event ${s.eventStart} → ${s.eventEnd}`);

  const loc = (await api(`appEvents/${event.id}/localizations?limit=50`)).data.find((l: any) => l.attributes.locale === args.locale);
  if (!loc) throw new Error(`Event has no ${args.locale} localization.`);
  console.log(`  ${args.locale}: "${loc.attributes.name}" — ${loc.attributes.shortDescription}`);
  const media = async () => [
    ...(await api(`appEventLocalizations/${loc.id}/appEventScreenshots`)).data,
    ...(await api(`appEventLocalizations/${loc.id}/appEventVideoClips`)).data,
  ];
  const current = await media();
  for (const m of current) console.log(`  now ${m.attributes.appEventAssetType}: ${m.type} ${m.attributes.fileName ?? m.id} [${m.attributes.assetDeliveryState?.state ?? "?"}]`);

  const uploads = [
    ...(args.card ? [{ type: "EVENT_CARD" as const, ...(await loadImage(path.resolve(args.card), "EVENT_CARD")) }] : []),
    ...(args.details ? [{ type: "EVENT_DETAILS_PAGE" as const, ...(await loadImage(path.resolve(args.details), "EVENT_DETAILS_PAGE")) }] : []),
  ];
  for (const u of uploads) console.log(`  new ${u.type}: ${path.basename(u.file)} ${u.width}x${u.height} (${(u.size / 1048576).toFixed(1)} MB)`);
  if (args.submit) console.log("  then: submit the event to App Review");
  if (!args.apply) { console.log("Nothing changed. Add --apply to upload" + (args.submit ? " and submit." : ".")); return; }

  for (const u of uploads) {
    for (const old of current.filter((m: any) => m.attributes.appEventAssetType === u.type)) {
      await api(`${old.type}/${old.id}`, { method: "DELETE" });
      console.log(`  deleted old ${u.type} ${old.id}`);
    }
    const created = (await api(`appEventScreenshots`, { method: "POST", body: JSON.stringify({ data: {
      type: "appEventScreenshots",
      attributes: { fileName: path.basename(u.file), fileSize: u.size, appEventAssetType: u.type },
      relationships: { appEventLocalization: { data: { type: "appEventLocalizations", id: loc.id } } } } }) })).data;
    for (const op of created.attributes.uploadOperations ?? []) {
      const headers = Object.fromEntries((op.requestHeaders ?? []).map((h: { name: string; value: string }) => [h.name, h.value]));
      const response = await fetch(op.url, { method: op.method, headers, body: u.bytes.subarray(op.offset, op.offset + op.length), signal: AbortSignal.timeout(300_000) });
      if (!response.ok) throw new Error(`Upload part at ${op.offset} failed: HTTP ${response.status}`);
    }
    await api(`appEventScreenshots/${created.id}`, { method: "PATCH", body: JSON.stringify({ data: {
      type: "appEventScreenshots", id: created.id, attributes: { uploaded: true } } }) });
    for (let attempt = 0; ; attempt += 1) {
      const state = (await api(`appEventScreenshots/${created.id}`)).data.attributes.assetDeliveryState;
      if (state?.state === "FAILED") throw new Error(`Apple rejected ${u.type}: ${JSON.stringify(state.errors ?? [])}`);
      if (state?.state === "COMPLETE") { console.log(`  ✓ ${u.type} uploaded and processed (${created.id})`); break; }
      if (attempt > 60) throw new Error(`${u.type} still processing after 5 minutes (${state?.state}); check App Store Connect.`);
      await new Promise((r) => setTimeout(r, 5000));
    }
  }

  if (!args.submit) return;
  const types = new Set((await media()).map((m: any) => m.attributes.appEventAssetType));
  const missing = (["EVENT_CARD", "EVENT_DETAILS_PAGE"] as const).filter((t) => !types.has(t));
  if (missing.length) throw new Error(`Not submitted: missing ${missing.join(", ")}.`);
  const open = (await api(`reviewSubmissions?filter[app]=${appId}&limit=50`)).data.filter((s: any) => OPEN_SUBMISSION_STATES.has(s.attributes.state));
  if (open.length) throw new Error(`Not submitted: review submission ${open[0].id} is ${open[0].attributes.state}; finish or cancel it in App Store Connect first.`);
  const submission = (await api(`reviewSubmissions`, { method: "POST", body: JSON.stringify({ data: {
    type: "reviewSubmissions", attributes: { platform: "IOS" },
    relationships: { app: { data: { type: "apps", id: appId } } } } }) })).data;
  await api(`reviewSubmissionItems`, { method: "POST", body: JSON.stringify({ data: {
    type: "reviewSubmissionItems",
    relationships: {
      reviewSubmission: { data: { type: "reviewSubmissions", id: submission.id } },
      appEvent: { data: { type: "appEvents", id: event.id } },
    } } }) });
  const sent = (await api(`reviewSubmissions/${submission.id}`, { method: "PATCH", body: JSON.stringify({ data: {
    type: "reviewSubmissions", id: submission.id, attributes: { submitted: true } } }) })).data;
  console.log(`✓ Submitted "${a.referenceName}" for review: submission ${submission.id} [${sent.attributes.state}]`);
}

if (process.argv[1] && /asc-app-events\.ts$/.test(process.argv[1])) {
  main().catch((error) => { console.error(error instanceof Error ? error.message : error); process.exitCode = 1; });
}
