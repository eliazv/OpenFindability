import { readFile } from "node:fs/promises";
import { createSign } from "node:crypto";
import { requestAscJson } from "@/lib/connectors/asc-request";

const TOKEN_TTL_SECONDS = 19 * 60; // Apple allows up to 20 minutes; refresh a minute early.

// Versions in these states are not yet live/submitted, so metadata writes only ever target them.
const EDITABLE_VERSION_STATES = new Set([
  "PREPARE_FOR_SUBMISSION",
  "DEVELOPER_REJECTED",
  "REJECTED",
  "METADATA_REJECTED",
  "INVALID_BINARY",
]);

type JsonApiResource = { id: string; type: string; attributes?: Record<string, unknown> };
type JsonApiDocument = { data: JsonApiResource };
type JsonApiListDocument = { data: JsonApiResource[]; links?: { next?: string } };

let cachedToken: { token: string; expiresAt: number } | null = null;

function base64Url(input: Buffer | string): string {
  return Buffer.from(input).toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

async function loadPrivateKey(): Promise<string> {
  const keyPath = process.env.ASC_PRIVATE_KEY_PATH?.trim();
  if (!keyPath) throw new Error("ASC_PRIVATE_KEY_PATH is not set.");
  return readFile(keyPath, "utf8");
}

// ES256 JWT signed with node:crypto only — no jsonwebtoken dependency needed.
// `dsaEncoding: "ieee-p1363"` makes Node emit the raw r||s signature JOSE/ES256 requires,
// instead of the DER-encoded signature crypto.sign() produces by default.
export async function getAscToken(): Promise<string> {
  if (cachedToken && cachedToken.expiresAt > Date.now()) {
    return cachedToken.token;
  }

  const issuerId = process.env.ASC_ISSUER_ID?.trim();
  const keyId = process.env.ASC_KEY_ID?.trim();
  if (!issuerId || !keyId) {
    throw new Error("ASC_ISSUER_ID and ASC_KEY_ID must be set in .env.");
  }

  const privateKey = await loadPrivateKey();
  const now = Math.floor(Date.now() / 1000);
  const header = { alg: "ES256", kid: keyId, typ: "JWT" };
  const payload = { iss: issuerId, iat: now, exp: now + TOKEN_TTL_SECONDS, aud: "appstoreconnect-v1" };

  const signingInput = `${base64Url(JSON.stringify(header))}.${base64Url(JSON.stringify(payload))}`;
  const signature = createSign("sha256")
    .update(signingInput)
    .sign({ key: privateKey, dsaEncoding: "ieee-p1363" });

  const token = `${signingInput}.${base64Url(signature)}`;
  cachedToken = { token, expiresAt: (now + TOKEN_TTL_SECONDS - 60) * 1000 };
  return token;
}

async function ascFetch<T>(path: string, init: RequestInit = {}): Promise<T> {
  const token = await getAscToken();
  return requestAscJson<T>(path, token, init);
}

async function ascFetchAllPages(path: string): Promise<JsonApiResource[]> {
  const results: JsonApiResource[] = [];
  let next: string | undefined = path;
  const visited = new Set<string>();
  while (next) {
    if (visited.has(next)) throw new Error("App Store Connect returned a repeated pagination URL.");
    visited.add(next);
    const page: JsonApiListDocument = await ascFetch<JsonApiListDocument>(next);
    if (!Array.isArray(page.data)) throw new Error("App Store Connect returned an invalid resource list.");
    results.push(...page.data);
    next = page.links?.next;
  }
  return results;
}

export type AscApp = { id: string; bundleId?: string; name?: string; sku?: string; primaryLocale?: string };

/** Includes expired/processing builds and all pages; never infer build numbers from store versions. */
export async function listAscBuilds(appId: string): Promise<import("@/lib/release-ios").IosBuild[]> {
  const builds = await ascFetchAllPages(`/apps/${encodeURIComponent(appId)}/builds?limit=200`);
  return builds.map((build) => ({
    id: build.id,
    version: String(build.attributes?.version ?? ""),
    processingState: build.attributes?.processingState as string | undefined,
    uploadedDate: build.attributes?.uploadedDate as string | undefined,
    rawJson: build,
  }));
}

export async function getAscApp(appId: string): Promise<AscApp> {
  const { data } = await ascFetch<JsonApiDocument>(`/apps/${encodeURIComponent(appId)}`);
  return { id: data.id, bundleId: data.attributes?.bundleId as string | undefined, name: data.attributes?.name as string | undefined };
}

export async function listAscApps(): Promise<AscApp[]> {
  const apps = await ascFetchAllPages("/apps?limit=200");
  return apps.map((app) => ({
    id: app.id,
    bundleId: app.attributes?.bundleId as string | undefined,
    name: app.attributes?.name as string | undefined,
    sku: app.attributes?.sku as string | undefined,
    primaryLocale: app.attributes?.primaryLocale as string | undefined,
  }));
}

export type AscVersionStatus = {
  id: string;
  versionString?: string;
  state?: string;
  platform?: string;
  createdDate?: string;
};

/** Read-only App Store version/review state; not an upload or submission. */
export async function listAppStoreVersionStatus(appId: string): Promise<AscVersionStatus[]> {
  const versions = await ascFetchAllPages(`/apps/${appId}/appStoreVersions?limit=200`);
  return versions.map((version) => ({
    id: version.id,
    versionString: version.attributes?.versionString as string | undefined,
    state: (version.attributes?.appVersionState ?? version.attributes?.appStoreState) as string | undefined,
    platform: version.attributes?.platform as string | undefined,
    createdDate: version.attributes?.createdDate as string | undefined,
  }));
}

export type AscAppInfoLocalization = {
  id: string;
  locale: string;
  name?: string;
  subtitle?: string;
  privacyPolicyUrl?: string;
};

export async function getAppInfoLocalizations(appId: string): Promise<AscAppInfoLocalization[]> {
  const appInfos = await ascFetchAllPages(`/apps/${appId}/appInfos`);
  // Apple can expose two appInfo resources at once when a new version is in progress: one
  // READY_FOR_SALE (the live one, read-only — writes 409 with "can not be modified in the
  // current state") and one PREPARE_FOR_SUBMISSION (the editable draft). Picking "the first"
  // is not reliable — prefer the editable one so callers can actually write to it; fall back
  // to the first result (e.g. the live one) when no draft exists, which is still fine for reads.
  const editable = appInfos.find((info) => {
    const state = (info.attributes?.appStoreState ?? info.attributes?.state) as string | undefined;
    return state && EDITABLE_VERSION_STATES.has(state);
  });
  const appInfoId = (editable ?? appInfos[0])?.id;
  if (!appInfoId) return [];

  const localizations = await ascFetchAllPages(`/appInfos/${appInfoId}/appInfoLocalizations`);
  return localizations.map((loc) => ({
    id: loc.id,
    locale: loc.attributes?.locale as string,
    name: loc.attributes?.name as string | undefined,
    subtitle: loc.attributes?.subtitle as string | undefined,
    privacyPolicyUrl: loc.attributes?.privacyPolicyUrl as string | undefined,
  }));
}

export async function updateAppInfoLocalization(
  localizationId: string,
  fields: { name?: string; subtitle?: string },
): Promise<void> {
  await ascFetch(`/appInfoLocalizations/${localizationId}`, {
    method: "PATCH",
    body: JSON.stringify({
      data: { type: "appInfoLocalizations", id: localizationId, attributes: fields },
    }),
  });
}

export type AscAppStoreVersion = { id: string; versionString?: string; state: string; platform?: string };

export async function getEditableAppStoreVersion(appId: string): Promise<AscAppStoreVersion | null> {
  const versions = await ascFetchAllPages(`/apps/${appId}/appStoreVersions?limit=50`);
  for (const version of versions) {
    const state = (version.attributes?.appVersionState ?? version.attributes?.appStoreState) as string | undefined;
    if (state && EDITABLE_VERSION_STATES.has(state)) {
      return {
        id: version.id,
        versionString: version.attributes?.versionString as string | undefined,
        state,
        platform: version.attributes?.platform as string | undefined,
      };
    }
  }
  return null;
}

export type AscVersionLocalization = {
  id: string;
  locale: string;
  description?: string;
  keywords?: string;
  promotionalText?: string;
  whatsNew?: string;
  marketingUrl?: string;
  supportUrl?: string;
};

export async function getAppStoreVersionLocalizations(versionId: string): Promise<AscVersionLocalization[]> {
  const localizations = await ascFetchAllPages(`/appStoreVersions/${versionId}/appStoreVersionLocalizations`);
  return localizations.map((loc) => ({
    id: loc.id,
    locale: loc.attributes?.locale as string,
    description: loc.attributes?.description as string | undefined,
    keywords: loc.attributes?.keywords as string | undefined,
    promotionalText: loc.attributes?.promotionalText as string | undefined,
    whatsNew: loc.attributes?.whatsNew as string | undefined,
    marketingUrl: loc.attributes?.marketingUrl as string | undefined,
    supportUrl: loc.attributes?.supportUrl as string | undefined,
  }));
}

export async function updateAppStoreVersionLocalization(
  localizationId: string,
  fields: { description?: string; keywords?: string; promotionalText?: string; whatsNew?: string },
): Promise<void> {
  await ascFetch(`/appStoreVersionLocalizations/${localizationId}`, {
    method: "PATCH",
    body: JSON.stringify({
      data: { type: "appStoreVersionLocalizations", id: localizationId, attributes: fields },
    }),
  });
}

// --- Product Page Optimization (icon/screenshots/app previews A/B tests) ---
// Apple has no simple "results/conversion rate" field on these resources — winners/metrics are
// only shown in the App Store Connect UI (App Analytics). This connector can list/create
// experiments and treatment shells, not read performance numbers.

export type AscExperimentRow = {
  id: string;
  name: string;
  state: string;
  elementType?: string;
  rawJson: unknown;
};

export async function listExperiments(appId: string): Promise<AscExperimentRow[]> {
  const experiments = await ascFetchAllPages(`/apps/${appId}/appStoreVersionExperimentsV2?limit=50`);
  return experiments.map((exp) => ({
    id: exp.id,
    name: (exp.attributes?.name as string | undefined) ?? "(unnamed)",
    state: (exp.attributes?.state as string | undefined) ?? "UNKNOWN",
    elementType: exp.attributes?.type as string | undefined,
    rawJson: exp,
  }));
}

export type AscExperimentTreatmentRow = { id: string; name: string; state?: string; rawJson: unknown };

export async function getExperimentTreatments(experimentId: string): Promise<AscExperimentTreatmentRow[]> {
  const treatments = await ascFetchAllPages(
    `/v2/appStoreVersionExperiments/${encodeURIComponent(experimentId)}/appStoreVersionExperimentTreatments`,
  );
  return treatments.map((t) => ({
    id: t.id,
    name: (t.attributes?.name as string | undefined) ?? "(unnamed)",
    state: t.attributes?.state as string | undefined,
    rawJson: t,
  }));
}

export type AscPlatform = "IOS" | "MAC_OS" | "TV_OS" | "VISION_OS";

/** v2 experiments belong to the app, not to an App Store version; trafficProportion is a percentage. */
export function buildCreateExperimentBody(appId: string, name: string, trafficProportion: number, platform: AscPlatform = "IOS") {
  if (!Number.isInteger(trafficProportion) || trafficProportion < 1 || trafficProportion > 100) {
    throw new Error("trafficProportion must be an integer between 1 and 100.");
  }
  return {
    data: {
      type: "appStoreVersionExperiments",
      attributes: { name, trafficProportion, platform },
      relationships: { app: { data: { type: "apps", id: appId } } },
    },
  };
}

/** appIconName must match an alternate app icon set shipped in an approved build. */
export function buildCreateTreatmentBody(experimentId: string, name: string, appIconName?: string) {
  return {
    data: {
      type: "appStoreVersionExperimentTreatments",
      attributes: appIconName ? { name, appIconName } : { name },
      relationships: {
        appStoreVersionExperimentV2: { data: { type: "appStoreVersionExperiments", id: experimentId } },
      },
    },
  };
}

export async function createExperiment(
  appId: string,
  name: string,
  trafficProportion: number,
  platform: AscPlatform = "IOS",
): Promise<AscExperimentRow> {
  const doc = await ascFetch<JsonApiDocument>("/v2/appStoreVersionExperiments", {
    method: "POST",
    body: JSON.stringify(buildCreateExperimentBody(appId, name, trafficProportion, platform)),
  });
  return {
    id: doc.data.id,
    name: (doc.data.attributes?.name as string | undefined) ?? name,
    state: (doc.data.attributes?.state as string | undefined) ?? "UNKNOWN",
    elementType: doc.data.attributes?.type as string | undefined,
    rawJson: doc.data,
  };
}

export async function createExperimentTreatment(
  experimentId: string,
  name: string,
  appIconName?: string,
): Promise<AscExperimentTreatmentRow> {
  const doc = await ascFetch<JsonApiDocument>("/appStoreVersionExperimentTreatments", {
    method: "POST",
    body: JSON.stringify(buildCreateTreatmentBody(experimentId, name, appIconName)),
  });
  return {
    id: doc.data.id,
    name: (doc.data.attributes?.name as string | undefined) ?? name,
    state: doc.data.attributes?.state as string | undefined,
    rawJson: doc.data,
  };
}
