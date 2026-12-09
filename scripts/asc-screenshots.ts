// Upload App Store screenshots to the editable App Store version.
//
//   npx tsx scripts/asc-screenshots.ts --slug <slug> --dir <export dir> [--locales it=it,en=en-US] [--prune] [--apply]
//
// <export dir>/<device>/<folder locale>/NN.png, as written by Store Studio
// (studio/export.mjs). Devices: iphone-large → APP_IPHONE_67 (6.9"),
// iphone-medium → APP_IPHONE_61 (6.3"), ipad-13 → APP_IPAD_PRO_3GEN_129 (13").
// Without --apply only prints the plan (GET requests only). With --apply, for
// each target localization and display type the existing screenshots of that
// set are deleted and the new files uploaded in file-name order. --prune also
// removes screenshot sets of other display types in the same localizations
// (e.g. an old 6.5" set) so stale images are not shown on those devices.
// Only the editable version (PREPARE_FOR_SUBMISSION and similar) is touched.
import "dotenv/config";
import { createHash } from "node:crypto";
import { readFile, readdir, stat } from "node:fs/promises";
import path from "node:path";
import { getAscToken, getEditableAppStoreVersion, getAppStoreVersionLocalizations } from "@/lib/connectors/appstoreconnect";
import { requestAscJson } from "@/lib/connectors/asc-request";
import { readData } from "@/lib/store";

const DEVICES: Record<string, { type: string; sizes: [number, number][] }> = {
  "iphone-large": { type: "APP_IPHONE_67", sizes: [[1320, 2868], [1290, 2796], [1260, 2736]] },
  "iphone-medium": { type: "APP_IPHONE_61", sizes: [[1206, 2622], [1179, 2556]] },
  "ipad-13": { type: "APP_IPAD_PRO_3GEN_129", sizes: [[2064, 2752], [2048, 2732]] },
  "watch-416x496": { type: "APP_WATCH_SERIES_10", sizes: [[416, 496]] },
};

type Json = { data: any; included?: any[] };

function parseArgs(argv: string[]) {
  const args: { slug?: string; dir?: string; locales: Record<string, string>; prune: boolean; apply: boolean } = {
    locales: { it: "it", en: "en-US" }, prune: false, apply: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const key = argv[i];
    if (key === "--slug") args.slug = argv[++i];
    else if (key === "--dir") args.dir = argv[++i];
    else if (key === "--locales") args.locales = Object.fromEntries(argv[++i].split(",").map((pair) => pair.split("=") as [string, string]));
    else if (key === "--prune") args.prune = true;
    else if (key === "--apply") args.apply = true;
  }
  if (!args.slug || !args.dir) throw new Error("Usage: asc-screenshots.ts --slug <slug> --dir <export dir> [--locales it=it,en=en-US] [--prune] [--apply]");
  return {...args,slug:args.slug,dir:args.dir};
}

/** PNG width/height from the IHDR chunk, and whether it has an alpha channel. */
function pngInfo(buffer: Buffer): { w: number; h: number; alpha: boolean } {
  if (buffer.readUInt32BE(0) !== 0x89504e47) throw new Error("not a PNG");
  const colorType = buffer[25];
  return { w: buffer.readUInt32BE(16), h: buffer.readUInt32BE(20), alpha: colorType === 4 || colorType === 6 };
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const data = await readData();
  const project = data.projects.find((p) => p.slug === args.slug);
  if (!project?.appStoreTrackId) throw new Error(`Project ${args.slug} has no App Store app ID.`);
  const appId = String(project.appStoreTrackId);

  // Collect and validate local files before any request.
  const plan: { device: string; type: string; folder: string; locale: string; files: string[] }[] = [];
  for (const device of (await readdir(args.dir)).sort()) {
    const spec = DEVICES[device];
    if (!spec) { console.warn(`skip unknown device folder: ${device}`); continue; }
    for (const [folder, locale] of Object.entries(args.locales)) {
      const dir = path.join(args.dir, device, folder);
      let names: string[];
      try { names = (await readdir(dir)).filter((n) => /\.png$/i.test(n)).sort(); } catch { continue; }
      if (!names.length) continue;
      if (names.length > 10) throw new Error(`${dir}: ${names.length} files, App Store allows at most 10`);
      for (const name of names) {
        const info = pngInfo(await readFile(path.join(dir, name)));
        if (!spec.sizes.some(([w, h]) => w === info.w && h === info.h)) throw new Error(`${device}/${folder}/${name}: ${info.w}x${info.h} not accepted for ${spec.type}`);
        if (info.alpha) throw new Error(`${device}/${folder}/${name}: has an alpha channel (run the finalize step)`);
      }
      plan.push({ device, type: spec.type, folder, locale, files: names.map((n) => path.join(dir, n)) });
    }
  }
  if (!plan.length) throw new Error("No screenshots found.");

  const version = await getEditableAppStoreVersion(appId);
  if (!version) throw new Error("No editable App Store version: create one in App Store Connect first.");
  const localizations = await getAppStoreVersionLocalizations(version.id);
  const token = await getAscToken();
  const api = <T = Json>(p: string, init: RequestInit = {}) => requestAscJson<T>(p, token, init);

  console.log(`${args.apply ? "APPLY" : "Dry run"}: version ${version.versionString} (${version.state})`);
  const touched = new Set(plan.map((p) => p.locale));
  const sets = new Map<string, any[]>();
  for (const locale of touched) {
    const loc = localizations.find((l) => l.locale === locale);
    if (!loc) throw new Error(`Version has no ${locale} localization.`);
    const res = await api(`appStoreVersionLocalizations/${loc.id}/appScreenshotSets?include=appScreenshots&limit=50`);
    sets.set(locale, res.data);
    for (const s of res.data) console.log(`  now ${locale} ${s.attributes.screenshotDisplayType}: ${s.relationships?.appScreenshots?.data?.length ?? 0}`);
  }
  for (const item of plan) console.log(`  new ${item.locale} ${item.type}: ${item.files.length} (${item.device}/${item.folder})`);
  if (args.prune) {
    for (const [locale, list] of sets) {
      for (const s of list) if (!plan.some((p) => p.locale === locale && p.type === s.attributes.screenshotDisplayType)) console.log(`  prune ${locale} ${s.attributes.screenshotDisplayType}`);
    }
  }
  if (!args.apply) { console.log("Nothing changed. Add --apply to upload."); return; }

  for (const item of plan) {
    const loc = localizations.find((l) => l.locale === item.locale)!;
    let set = sets.get(item.locale)!.find((s) => s.attributes.screenshotDisplayType === item.type);
    if (!set) {
      set = (await api(`appScreenshotSets`, { method: "POST", body: JSON.stringify({ data: {
        type: "appScreenshotSets", attributes: { screenshotDisplayType: item.type },
        relationships: { appStoreVersionLocalization: { data: { type: "appStoreVersionLocalizations", id: loc.id } } } } }) })).data;
    } else {
      const old = await api(`appScreenshotSets/${set.id}/appScreenshots?limit=50`);
      for (const shot of old.data) await api(`appScreenshots/${shot.id}`, { method: "DELETE" });
    }
    const ids: string[] = [];
    for (const file of item.files) {
      const bytes = await readFile(file);
      const created = (await api(`appScreenshots`, { method: "POST", body: JSON.stringify({ data: {
        type: "appScreenshots", attributes: { fileName: path.basename(file), fileSize: (await stat(file)).size },
        relationships: { appScreenshotSet: { data: { type: "appScreenshotSets", id: set.id } } } } }) })).data;
      for (const op of created.attributes.uploadOperations ?? []) {
        const headers = Object.fromEntries((op.requestHeaders ?? []).map((h: { name: string; value: string }) => [h.name, h.value]));
        const response = await fetch(op.url, { method: op.method, headers, body: bytes.subarray(op.offset, op.offset + op.length), signal: AbortSignal.timeout(120_000) });
        if (!response.ok) throw new Error(`Upload of ${path.basename(file)} failed: HTTP ${response.status}`);
      }
      await api(`appScreenshots/${created.id}`, { method: "PATCH", body: JSON.stringify({ data: {
        type: "appScreenshots", id: created.id,
        attributes: { uploaded: true, sourceFileChecksum: createHash("md5").update(bytes).digest("hex") } } }) });
      ids.push(created.id);
    }
    // Wait for Apple's processing, then fix the order.
    for (const id of ids) {
      for (let attempt = 0; ; attempt += 1) {
        const state = (await api(`appScreenshots/${id}`)).data.attributes.assetDeliveryState?.state;
        if (state === "COMPLETE") break;
        if (state === "FAILED") throw new Error(`Apple rejected screenshot ${id} (${item.locale} ${item.type}).`);
        if (attempt > 60) throw new Error(`Screenshot ${id} still processing after 5 minutes.`);
        await new Promise((r) => setTimeout(r, 5000));
      }
    }
    await api(`appScreenshotSets/${set.id}/relationships/appScreenshots`, { method: "PATCH",
      body: JSON.stringify({ data: ids.map((id) => ({ type: "appScreenshots", id })) }) });
    console.log(`✓ ${item.locale} ${item.type}: ${ids.length} uploaded`);
  }
  if (args.prune) {
    for (const [locale, list] of sets) {
      for (const s of list) {
        if (plan.some((p) => p.locale === locale && p.type === s.attributes.screenshotDisplayType)) continue;
        await api(`appScreenshotSets/${s.id}`, { method: "DELETE" });
        console.log(`✓ pruned ${locale} ${s.attributes.screenshotDisplayType}`);
      }
    }
  }
}

main().catch((error) => { console.error(error instanceof Error ? error.message : error); process.exitCode = 1; });
