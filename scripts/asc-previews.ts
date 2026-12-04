// Upload App Previews (videos) to the editable App Store version.
//
//   npx tsx scripts/asc-previews.ts --slug <slug> --file <video.mp4> --locale en-US [--type IPHONE_67] [--poster 00:00:05:00] [--apply]
//
// One video per call, into the preview set of the given display type of one
// localization. Without --apply only prints the plan (GET requests only).
// With --apply the existing previews of that set are deleted, the new file is
// uploaded through Apple's upload operations, committed with its MD5, and the
// script waits for Apple's processing. Only the editable version
// (PREPARE_FOR_SUBMISSION and similar) is touched.
//
// Apple: 15-30 s, H.264 or ProRes, 30 fps, AAC stereo. Portrait sizes:
// IPHONE_67 (6.9"/6.7") 886x1920, IPHONE_61 886x1920, IPAD_PRO_3GEN_129 1200x1600.
import "dotenv/config";
import { createHash } from "node:crypto";
import { readFile, stat } from "node:fs/promises";
import path from "node:path";
import { getAscToken, getEditableAppStoreVersion, getAppStoreVersionLocalizations } from "@/lib/connectors/appstoreconnect";
import { requestAscJson } from "@/lib/connectors/asc-request";
import { readData } from "@/lib/store";

type Json = { data: any; included?: any[] };
const TYPES = new Set(["IPHONE_67", "IPHONE_61", "IPHONE_65", "IPHONE_58", "IPHONE_55", "IPAD_PRO_3GEN_129", "IPAD_PRO_129"]);

function parseArgs(argv: string[]) {
  const args: { slug?: string; file?: string; locale?: string; type: string; poster?: string; apply: boolean } = { type: "IPHONE_67", apply: false };
  for (let i = 0; i < argv.length; i += 1) {
    const key = argv[i];
    if (key === "--slug") args.slug = argv[++i];
    else if (key === "--file") args.file = argv[++i];
    else if (key === "--locale") args.locale = argv[++i];
    else if (key === "--type") args.type = argv[++i];
    else if (key === "--poster") args.poster = argv[++i];
    else if (key === "--apply") args.apply = true;
  }
  if (!args.slug || !args.file || !args.locale) throw new Error("Usage: asc-previews.ts --slug <slug> --file <video.mp4> --locale <locale> [--type IPHONE_67] [--poster HH:MM:SS:FF] [--apply]");
  if (!TYPES.has(args.type)) throw new Error(`Unknown preview type ${args.type}`);
  if (args.poster && !/^\d\d:\d\d:\d\d:\d\d$/.test(args.poster)) throw new Error("--poster must be HH:MM:SS:FF (frames at 30 fps)");
  return args;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const file = path.resolve(args.file!);
  const size = (await stat(file)).size;
  if (!/\.(mp4|mov|m4v)$/i.test(file)) throw new Error("Preview must be .mp4, .mov or .m4v");
  if (size > 500 * 1024 * 1024) throw new Error("Preview larger than 500 MB");
  const mimeType = /\.mov$/i.test(file) ? "video/quicktime" : "video/mp4";

  const data = await readData();
  const project = data.projects.find((p) => p.slug === args.slug);
  if (!project?.appStoreTrackId) throw new Error(`Project ${args.slug} has no App Store app ID.`);
  const version = await getEditableAppStoreVersion(String(project.appStoreTrackId));
  if (!version) throw new Error("No editable App Store version: create one in App Store Connect first.");
  const loc = (await getAppStoreVersionLocalizations(version.id)).find((l) => l.locale === args.locale);
  if (!loc) throw new Error(`Version has no ${args.locale} localization.`);
  const token = await getAscToken();
  const api = <T = Json>(p: string, init: RequestInit = {}) => requestAscJson<T>(p, token, init);

  console.log(`${args.apply ? "APPLY" : "Dry run"}: version ${version.versionString} (${version.state}) ${args.locale} ${args.type}`);
  const sets = (await api(`appStoreVersionLocalizations/${loc.id}/appPreviewSets?include=appPreviews&limit=50`)).data;
  for (const s of sets) console.log(`  now ${s.attributes.previewType}: ${s.relationships?.appPreviews?.data?.length ?? 0}`);
  console.log(`  new ${args.type}: ${path.basename(file)} (${(size / 1048576).toFixed(1)} MB)${args.poster ? ` poster ${args.poster}` : ""}`);
  if (!args.apply) { console.log("Nothing changed. Add --apply to upload."); return; }

  let set = sets.find((s: any) => s.attributes.previewType === args.type);
  if (!set) {
    set = (await api(`appPreviewSets`, { method: "POST", body: JSON.stringify({ data: {
      type: "appPreviewSets", attributes: { previewType: args.type },
      relationships: { appStoreVersionLocalization: { data: { type: "appStoreVersionLocalizations", id: loc.id } } } } }) })).data;
  } else {
    const old = await api(`appPreviewSets/${set.id}/appPreviews?limit=10`);
    for (const p of old.data) { await api(`appPreviews/${p.id}`, { method: "DELETE" }); console.log(`  deleted old preview ${p.id}`); }
  }
  const bytes = await readFile(file);
  const created = (await api(`appPreviews`, { method: "POST", body: JSON.stringify({ data: {
    type: "appPreviews", attributes: { fileName: path.basename(file), fileSize: size, mimeType, ...(args.poster ? { previewFrameTimeCode: args.poster } : {}) },
    relationships: { appPreviewSet: { data: { type: "appPreviewSets", id: set.id } } } } }) })).data;
  for (const op of created.attributes.uploadOperations ?? []) {
    const headers = Object.fromEntries((op.requestHeaders ?? []).map((h: { name: string; value: string }) => [h.name, h.value]));
    const response = await fetch(op.url, { method: op.method, headers, body: bytes.subarray(op.offset, op.offset + op.length), signal: AbortSignal.timeout(300_000) });
    if (!response.ok) throw new Error(`Upload part at ${op.offset} failed: HTTP ${response.status}`);
  }
  await api(`appPreviews/${created.id}`, { method: "PATCH", body: JSON.stringify({ data: {
    type: "appPreviews", id: created.id,
    attributes: { uploaded: true, sourceFileChecksum: createHash("md5").update(bytes).digest("hex") } } }) });
  console.log(`  uploaded ${created.id}, waiting for Apple's processing…`);
  for (let attempt = 0; ; attempt += 1) {
    const a = (await api(`appPreviews/${created.id}`)).data.attributes;
    const asset = a.assetDeliveryState?.state, video = a.videoDeliveryState?.state;
    if (asset === "FAILED" || video === "FAILED") {
      throw new Error(`Apple rejected the preview: ${JSON.stringify(a.assetDeliveryState?.errors ?? a.videoDeliveryState?.errors ?? [])}`);
    }
    if (asset === "COMPLETE" && (!video || video === "COMPLETE")) { console.log(`✓ ${args.locale} ${args.type}: preview processed`); break; }
    if (attempt > 120) { console.log(`… still processing after 10 minutes (asset ${asset}, video ${video}); check App Store Connect later.`); break; }
    await new Promise((r) => setTimeout(r, 5000));
  }
}

main().catch((error) => { console.error(error instanceof Error ? error.message : error); process.exitCode = 1; });
