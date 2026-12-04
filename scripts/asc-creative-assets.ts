// Upload App Store creative assets (iOS 27+ product page header / search results
// artwork) to the Asset Library and assign them to the editable App Store version.
//
//   npx tsx scripts/asc-creative-assets.ts --slug <slug> \
//     [--header <png> --header-locales it,en-US,...] \
//     [--search <png|jpg> --search-locales it] [--apply]
//
// Header: 3840x1646 PNG. Search results: 3:2, 1920x1280 up to 3840x2560, PNG/JPEG.
// No alpha channel. Without --apply only GET requests are made and the plan is
// printed. With --apply: the image is reserved in the app's Asset Library
// (category CREATIVE_ASSETS), uploaded, committed, and once processed a
// placement (PRODUCT_PAGE_HEADER_ASSET / APP_STORE_SEARCH_RESULTS_ASSET) is
// created for each requested localization of the editable version. Existing
// placements of the same type on those localizations are removed first.
// Nothing is submitted for review: assigned assets go with the version submission.
import "dotenv/config";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { getAscToken, getEditableAppStoreVersion, getAppStoreVersionLocalizations } from "@/lib/connectors/appstoreconnect";
import { requestAscJson } from "@/lib/connectors/asc-request";
import { readData } from "@/lib/store";

type Json = { data: any; included?: any[] };
type Kind = "header" | "search";
const PLACEMENT: Record<Kind, string> = { header: "PRODUCT_PAGE_HEADER_ASSET", search: "APP_STORE_SEARCH_RESULTS_ASSET" };

function parseArgs(argv: string[]) {
  const args: { slug?: string; apply: boolean; files: Partial<Record<Kind, string>>; locales: Partial<Record<Kind, string[]>> } = { apply: false, files: {}, locales: {} };
  for (let i = 0; i < argv.length; i += 1) {
    const key = argv[i];
    if (key === "--slug") args.slug = argv[++i];
    else if (key === "--header") args.files.header = argv[++i];
    else if (key === "--search") args.files.search = argv[++i];
    else if (key === "--header-locales") args.locales.header = argv[++i].split(",");
    else if (key === "--search-locales") args.locales.search = argv[++i].split(",");
    else if (key === "--apply") args.apply = true;
  }
  if (!args.slug || (!args.files.header && !args.files.search)) {
    throw new Error("Usage: asc-creative-assets.ts --slug <slug> [--header <png> --header-locales a,b] [--search <file> --search-locales a,b] [--apply]");
  }
  return args;
}

/** Width/height/alpha of a PNG or baseline/progressive JPEG. */
function imageInfo(buffer: Buffer): { w: number; h: number; alpha: boolean; format: string } {
  if (buffer.readUInt32BE(0) === 0x89504e47) {
    const colorType = buffer[25];
    return { w: buffer.readUInt32BE(16), h: buffer.readUInt32BE(20), alpha: colorType === 4 || colorType === 6, format: "png" };
  }
  if (buffer[0] === 0xff && buffer[1] === 0xd8) {
    let o = 2;
    while (o < buffer.length) {
      const marker = buffer[o + 1];
      const len = buffer.readUInt16BE(o + 2);
      if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
        return { h: buffer.readUInt16BE(o + 5), w: buffer.readUInt16BE(o + 7), alpha: false, format: "jpeg" };
      }
      o += 2 + len;
    }
  }
  throw new Error("unsupported image (PNG or JPEG only)");
}

function validate(kind: Kind, info: ReturnType<typeof imageInfo>, file: string) {
  if (info.alpha) throw new Error(`${file}: has an alpha channel`);
  if (kind === "header") {
    if (info.format !== "png" || info.w !== 3840 || info.h !== 1646) throw new Error(`${file}: header must be a 3840x1646 PNG (got ${info.format} ${info.w}x${info.h})`);
  } else {
    const ok = info.w * 2 === info.h * 3 && info.w >= 1920 && info.w <= 3840;
    if (!ok) throw new Error(`${file}: search asset must be 3:2 between 1920x1280 and 3840x2560 (got ${info.w}x${info.h})`);
  }
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const data = await readData();
  const project = data.projects.find((p) => p.slug === args.slug);
  if (!project?.appStoreTrackId) throw new Error(`Project ${args.slug} has no App Store app ID.`);
  const appId = String(project.appStoreTrackId);

  const items: { kind: Kind; file: string; bytes: Buffer; locales: string[] }[] = [];
  for (const kind of ["header", "search"] as Kind[]) {
    const file = args.files[kind];
    if (!file) continue;
    const locales = args.locales[kind];
    if (!locales?.length) throw new Error(`--${kind}-locales is required with --${kind}`);
    const bytes = await readFile(file);
    validate(kind, imageInfo(bytes), file);
    items.push({ kind, file, bytes, locales });
  }

  const version = await getEditableAppStoreVersion(appId);
  if (!version) throw new Error("No editable App Store version: create one in App Store Connect first.");
  const localizations = await getAppStoreVersionLocalizations(version.id);
  const token = await getAscToken();
  const api = <T = Json>(p: string, init: RequestInit = {}) => requestAscJson<T>(p, token, init);
  const library = (await api(`apps/${appId}/assetLibrary`)).data;

  console.log(`${args.apply ? "APPLY" : "Dry run"}: version ${version.versionString} (${version.state}), asset library ${library.id}`);
  const existing = new Map<string, any[]>();
  for (const locale of new Set(items.flatMap((i) => i.locales))) {
    const loc = localizations.find((l) => l.locale === locale);
    if (!loc) throw new Error(`Version has no ${locale} localization (has: ${localizations.map((l) => l.locale).join(", ")}).`);
    const res = await api(`appStoreVersionLocalizations/${loc.id}/placements?limit=50`);
    existing.set(locale, res.data);
    for (const p of res.data) console.log(`  now ${locale} ${p.attributes?.placementType} (${p.attributes?.state})`);
  }
  for (const item of items) console.log(`  new ${item.kind} ${path.basename(item.file)} (${item.bytes.length} bytes) → ${item.locales.join(", ")}`);
  if (!args.apply) { console.log("Nothing changed. Add --apply to upload."); return; }

  for (const item of items) {
    const created = (await api(`appAssetLibraryImages`, { method: "POST", body: JSON.stringify({ data: {
      type: "appAssetLibraryImages",
      attributes: { category: "CREATIVE_ASSETS", fileName: path.basename(item.file), fileSize: item.bytes.length, referenceName: `${item.kind} ${path.basename(item.file, path.extname(item.file))} ${new Date().toISOString().slice(0, 19)}` },
      relationships: { assetLibrary: { data: { type: "appAssetLibraries", id: library.id } } } } }) })).data;
    for (const op of created.attributes.uploadOperations ?? []) {
      const headers = Object.fromEntries((op.requestHeaders ?? []).map((h: { name: string; value: string }) => [h.name, h.value]));
      const response = await fetch(op.url, { method: op.method, headers, body: Uint8Array.from(item.bytes.subarray(op.offset, op.offset + op.length)), signal: AbortSignal.timeout(180_000) });
      if (!response.ok) throw new Error(`Upload of ${path.basename(item.file)} failed: HTTP ${response.status}`);
    }
    await api(`appAssetLibraryImages/${created.id}`, { method: "PATCH", body: JSON.stringify({ data: {
      type: "appAssetLibraryImages", id: created.id, attributes: { uploaded: true } } }) });
    console.log(`  uploaded ${item.kind} image ${created.id} (md5 ${createHash("md5").update(item.bytes).digest("hex")})`);

    for (let attempt = 0; ; attempt += 1) {
      const attrs = (await api(`appAssetLibraryImages/${created.id}`)).data.attributes;
      const state = attrs?.state;
      if (state === "FAILED") throw new Error(`Apple rejected ${item.kind} image ${created.id}: ${JSON.stringify(attrs?.stateDetails ?? [])}`);
      if (state && !["AWAITING_UPLOAD", "UPLOAD_COMPLETE"].includes(state)) { console.log(`  processed: ${state}`); break; }
      if (attempt > 60) throw new Error(`Image ${created.id} still processing after 5 minutes (state ${state}).`);
      await new Promise((r) => setTimeout(r, 5000));
    }

    for (const locale of item.locales) {
      const loc = localizations.find((l) => l.locale === locale)!;
      for (const old of existing.get(locale) ?? []) {
        if (old.attributes?.placementType !== PLACEMENT[item.kind]) continue;
        await api(`appAssetLibraryPlacements/${old.id}`, { method: "DELETE" });
        console.log(`  removed old ${locale} ${PLACEMENT[item.kind]} ${old.id}`);
      }
      const placement = (await api(`appAssetLibraryPlacements`, { method: "POST", body: JSON.stringify({ data: {
        type: "appAssetLibraryPlacements", attributes: { placementType: PLACEMENT[item.kind] },
        relationships: {
          image: { data: { type: "appAssetLibraryImages", id: created.id } },
          appStoreVersionLocalization: { data: { type: "appStoreVersionLocalizations", id: loc.id } },
        } } }) })).data;
      console.log(`✓ ${locale} ${PLACEMENT[item.kind]} → ${placement.id} (${placement.attributes?.state ?? "?"})`);
    }
  }
}

main().catch((error) => { console.error(error instanceof Error ? error.message : error); process.exitCode = 1; });
