import { exec, execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve, sep } from "node:path";
import { promisify } from "node:util";
import type { CodemagicClient } from "@/lib/connectors/codemagic";
import type { LocalIosProject } from "@/lib/release-ios-project";
import { validateIosConfig, type IosReleaseConfig } from "@/lib/release-ios";

const run = promisify(execFile);
// Flutter is a .bat on Windows, so it needs a shell; these commands are constant strings.
const runShell = promisify(exec);

/** Used when the app declares no Xcode version. Must exist on the Codemagic machines. */
export const DEFAULT_XCODE_VERSION = "27.0";

export type NativeTarget = { name: string; productType: string; bundleId?: string; entitlements?: string; team?: string; marketingVersion?: string };
export type Overrides = { xcode?: string; flutter?: string; node?: string; webBuildScript?: string; firebaseSdk?: string };

const SHIPPED_PRODUCTS = ["com.apple.product-type.application", "com.apple.product-type.app-extension"];

function unquote(value: string | undefined): string | undefined {
  return value?.trim().replace(/^"|"$/g, "");
}

function setting(block: string, name: string): string | undefined {
  return unquote(new RegExp("\\b" + name + "\\s*=\\s*([^;]+);").exec(block)?.[1]);
}

/** Objects of one pbxproj section by ID. Reads the text only: nothing in the app runs. */
function section(source: string, isa: string): Map<string, string> {
  const body = new RegExp("/\\* Begin " + isa + " section \\*/([\\s\\S]*?)/\\* End " + isa + " section \\*/").exec(source)?.[1] ?? "";
  const objects = new Map<string, string>();
  const starts = /^[\t ]*([A-F0-9]{24})\b[^=\r\n]*=\s*\{/gm;
  for (let match; (match = starts.exec(body));) {
    const start = starts.lastIndex;
    let depth = 1, quoted = false, escaped = false, comment = false, lineComment = false;
    let cursor = start;
    for (; cursor < body.length && depth; cursor++) {
      const ch = body[cursor], next = body[cursor + 1];
      if (lineComment) { if (ch === '\n') lineComment = false; continue; }
      if (comment) { if (ch === '*' && next === '/') { comment = false; cursor++; } continue; }
      if (quoted) {
        if (escaped) escaped = false;
        else if (ch === '\\') escaped = true;
        else if (ch === '"') quoted = false;
        continue;
      }
      if (ch === '/' && next === '*') { comment = true; cursor++; }
      else if (ch === '/' && next === '/') { lineComment = true; cursor++; }
      else if (ch === '"') quoted = true;
      else if (ch === '{') depth++;
      else if (ch === '}') depth--;
    }
    if (depth) throw new Error(`Unclosed ${isa} object ${match[1]}`);
    objects.set(match[1], body.slice(start, cursor - 1));
    starts.lastIndex = cursor;
  }
  return objects;
}

/** App and extension targets with their Release settings; test targets are left out. */
export function parseNativeTargets(pbxproj: string): NativeTarget[] {
  const lists = section(pbxproj, "XCConfigurationList");
  const configurations = section(pbxproj, "XCBuildConfiguration");
  const targets: NativeTarget[] = [];
  for (const block of section(pbxproj, "PBXNativeTarget").values()) {
    const name = setting(block, "name");
    const productType = setting(block, "productType");
    if (!name || !productType || !SHIPPED_PRODUCTS.includes(productType)) continue;
    const listId = /buildConfigurationList = ([A-F0-9]{24})/.exec(block)?.[1];
    const ids = /buildConfigurations = \(([\s\S]*?)\)/.exec(lists.get(listId ?? "") ?? "")?.[1] ?? "";
    const release = [...ids.matchAll(/[A-F0-9]{24}/g)].map((id) => configurations.get(id[0]) ?? "")
      .find((configuration) => setting(configuration, "name") === "Release") ?? "";
    targets.push({ name, productType, bundleId: setting(release, "PRODUCT_BUNDLE_IDENTIFIER"),
      entitlements: setting(release, "CODE_SIGN_ENTITLEMENTS"), team: setting(release, "DEVELOPMENT_TEAM"),
      marketingVersion: setting(release, "MARKETING_VERSION") });
  }
  return targets.sort((a, b) => Number(b.productType.endsWith(".application")) - Number(a.productType.endsWith(".application")));
}

function decodeXml(value: string): string {
  return value.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, "&");
}

/** Entitlements the signed build must carry. Development push becomes production on App Store builds. */
export function parseEntitlements(plist: string): Record<string, unknown> {
  const result: Record<string, unknown> = {};
  for (const match of plist.matchAll(/<key>([^<]+)<\/key>\s*(<string>([^<]*)<\/string>|<true\/>|<false\/>|<array\/>|<array>([\s\S]*?)<\/array>)/g)) {
    const [, key, raw, text, items] = match;
    if (text !== undefined) result[key] = decodeXml(text);
    else if (raw === "<true/>") result[key] = true;
    else if (raw === "<false/>") result[key] = false;
    else result[key] = [...(items ?? "").matchAll(/<string>([^<]*)<\/string>/g)].map((item) => decodeXml(item[1]));
  }
  if ("aps-environment" in result) result["aps-environment"] = "production";
  return result;
}

function exactVersion(value: string | undefined): string | undefined {
  const version = value?.trim().replace(/^v/, "");
  return version && /^\d+\.\d+\.\d+$/.test(version) ? version : undefined;
}

async function optional(path: string): Promise<string | undefined> {
  try { return await readFile(path, "utf8"); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined; throw error; }
}

async function workflowText(gitRoot: string): Promise<string> {
  const directory = join(gitRoot, ".github", "workflows");
  const names = await readdir(directory).catch(() => [] as string[]);
  return (await Promise.all(names.map((name) => readFile(join(directory, name), "utf8")))).join("\n");
}

async function flutterVersion(appPath: string, gitRoot: string, workflows: string): Promise<string | undefined> {
  for (const directory of [appPath, gitRoot]) {
    const fvm = await optional(join(directory, ".fvmrc"));
    const pinned = fvm ? exactVersion(/"flutter"\s*:\s*"([^"]+)"/.exec(fvm)?.[1]) : undefined;
    if (pinned) return pinned;
  }
  const fromWorkflow = exactVersion(/flutter-version:\s*['"]?([0-9.]+)/.exec(workflows)?.[1]);
  let local: string | undefined;
  try {
    const { stdout } = await runShell("flutter --version --machine", { timeout: 60_000 });
    local = exactVersion(JSON.parse(stdout).frameworkVersion);
  } catch { return fromWorkflow; }
  if (!fromWorkflow) return local;
  // The build enforces pubspec.lock, and SDK-pinned packages tie it to a Flutter version:
  // a workflow can name a version the committed lockfile does not satisfy.
  try {
    await runShell("flutter pub get --enforce-lockfile --dry-run", { cwd: appPath, timeout: 180_000 });
    return local;
  } catch { return fromWorkflow; }
}

async function nodeVersion(appPath: string, gitRoot: string, workflows: string): Promise<string | undefined> {
  const nvm = (await optional(join(appPath, ".nvmrc"))) ?? (await optional(join(gitRoot, ".nvmrc")))
    ?? (await optional(join(appPath, ".node-version"))) ?? (await optional(join(gitRoot, ".node-version")));
  return exactVersion(nvm) ?? exactVersion(/node-version:\s*['"]?([0-9.]+)/.exec(workflows)?.[1]);
}

async function git(cwd: string, ...args: string[]): Promise<string> {
  return (await run("git", ["-C", cwd, ...args], { timeout: 60_000 })).stdout.trim();
}

function repositoryFromRemote(url: string): string {
  const match = /github\.com[/:]([^/]+\/[^/]+?)(?:\.git)?$/.exec(url.trim());
  if (!match) throw new Error("The origin remote is not a GitHub repository.");
  return match[1];
}

/** Builds the full release config from the app folder, so adding an app needs no hand-written JSON. */
export async function buildIosConfig(local: LocalIosProject, appId: number, overrides: Overrides = {}): Promise<IosReleaseConfig> {
  const native = local.framework === "flutter" ? "ios/Runner.xcodeproj" : "ios/App/App.xcodeproj";
  const pbxproj = await readFile(join(local.path, native, "project.pbxproj"), "utf8");
  const targets = parseNativeTargets(pbxproj);
  const main = targets[0];
  if (!main?.productType.endsWith(".application") || targets.some((target) => !target.bundleId))
    throw new Error("Could not read the app target and bundle IDs from the Xcode project.");
  if (!main.team) throw new Error("DEVELOPMENT_TEAM is not set on the Release app target.");

  const requiredEntitlements: Record<string, Record<string, unknown>> = {};
  for (const target of targets) {
    if (!target.entitlements) continue;
    const plist = await readFile(join(local.path, dirname(native), target.entitlements), "utf8");
    const entitlements = parseEntitlements(plist);
    if (Object.keys(entitlements).length) requiredEntitlements[target.bundleId!] = entitlements;
  }

  const gitRoot = resolve(await git(local.path, "rev-parse", "--show-toplevel"));
  const workflows = await workflowText(gitRoot);
  const xcode = overrides.xcode ?? /Xcode_(\d+(?:\.\d+)+)/.exec(workflows)?.[1] ?? DEFAULT_XCODE_VERSION;
  const directory = relative(gitRoot, resolve(local.path)).split(sep).join("/");
  const config: IosReleaseConfig = {
    repository: repositoryFromRemote(await git(local.path, "remote", "get-url", "origin")),
    appId, teamId: main.team, bundleIds: targets.map((target) => target.bundleId!), framework: local.framework,
    workingDirectory: directory || ".", xcodeVersion: xcode,
    scheme: local.framework === "flutter" ? "Runner" : "App",
    targets: Object.fromEntries(targets.map((target) => [target.name, target.bundleId!])),
    requiredEntitlements,
  };
  if (local.framework === "flutter") {
    config.flutterVersion = overrides.flutter ?? await flutterVersion(local.path, gitRoot, workflows);
    if (!config.flutterVersion) throw new Error("Could not find the Flutter version: pass --flutter x.y.z.");
  } else {
    config.nodeVersion = overrides.node ?? await nodeVersion(local.path, gitRoot, workflows);
    if (!config.nodeVersion) throw new Error("Could not find the Node version: pass --node x.y.z.");
    config.webBuildScript = overrides.webBuildScript ?? "build";
    config.xcodeProject = "ios/App/App.xcodeproj";
    config.workspace = "ios/App/App.xcworkspace";
  }
  if (overrides.firebaseSdk) config.firebaseSdkVersion = overrides.firebaseSdk;
  return validateIosConfig(config);
}

const DEPLOY_KEY_TITLE = "openfindability-codemagic";
const CERTIFICATE_KEY_PATH = "secrets/appstoreconnect/ios_distribution_private_key";

export function deployKeyVariable(slug: string): string {
  return "SOURCE_KEY_" + slug.toUpperCase().replace(/-/g, "_");
}

async function generateKey(type: "ed25519" | "rsa", file: string): Promise<void> {
  await run("ssh-keygen", ["-t", type, ...(type === "rsa" ? ["-b", "2048", "-m", "PEM"] : []), "-N", "", "-q", "-C", DEPLOY_KEY_TITLE, "-f", file], { timeout: 60_000 });
}

/** A new key pair replaces our previous key, so a failed run can simply be repeated. */
async function createDeployKey(repository: string): Promise<string> {
  const keys = JSON.parse((await run("gh", ["api", "repos/" + repository + "/keys"], { timeout: 60_000 })).stdout) as { id: number; title: string }[];
  const directory = await mkdtemp(join(tmpdir(), "ios-deploy-key-"));
  try {
    const file = join(directory, "key");
    await generateKey("ed25519", file);
    const publicKey = (await readFile(file + ".pub", "utf8")).trim();
    await run("gh", ["api", "-X", "POST", "repos/" + repository + "/keys", "-f", "title=" + DEPLOY_KEY_TITLE, "-f", "key=" + publicKey, "-F", "read_only=true", "--silent"], { timeout: 60_000 });
    for (const key of keys.filter((candidate) => candidate.title === DEPLOY_KEY_TITLE))
      await run("gh", ["api", "-X", "DELETE", "repos/" + repository + "/keys/" + key.id, "--silent"], { timeout: 60_000 });
    return await readFile(file, "utf8");
  } finally { await rm(directory, { recursive: true, force: true }); }
}

async function certificateKey(): Promise<string> {
  // Keep an existing key: the distribution certificate on Apple is tied to it.
  const existing = await optional(CERTIFICATE_KEY_PATH);
  if (existing) return existing;
  await generateKey("rsa", CERTIFICATE_KEY_PATH);
  await rm(CERTIFICATE_KEY_PATH + ".pub", { force: true });
  return await readFile(CERTIFICATE_KEY_PATH, "utf8");
}

export function appEnvVariable(slug: string): string {
  return "APP_ENV_" + slug.toUpperCase().replace(/-/g, "_");
}

/**
 * Only the VITE_* lines of a Capacitor/Vite .env: Vite inlines exactly these into the
 * public JS bundle, so they are already public. Tokens and service accounts that live
 * in the same file never leave this machine.
 */
export function publicViteEnv(dotenv: string): string {
  const lines = dotenv.split(/\r?\n/).filter((line) => /^\s*VITE_[A-Z0-9_]*\s*=/.test(line));
  return lines.length ? lines.map((line) => line.trim()).join("\n") + "\n" : "";
}

export function declaresEnvAsset(pubspec: string): boolean {
  return /^\s*-\s*\.env\s*$/m.test(pubspec);
}

/** Adds only what is missing on Codemagic and GitHub, and reports names, never values. */
export async function ensureCodemagicAccess(client: CodemagicClient, slug: string, repository: string, appPath: string, env: NodeJS.ProcessEnv = process.env): Promise<string[]> {
  const added: string[] = [];
  const signingGroup = await client.ensureVariableGroup("ios_signing");
  const signing = await client.listVariableNames(signingGroup);
  const sources: [string, () => Promise<string | undefined>][] = [
    ["ASC_KEY_ID", async () => env.ASC_KEY_ID?.trim()],
    ["ASC_ISSUER_ID", async () => env.ASC_ISSUER_ID?.trim()],
    ["ASC_KEY_CONTENT", async () => env.ASC_PRIVATE_KEY_PATH ? readFile(env.ASC_PRIVATE_KEY_PATH.trim(), "utf8") : undefined],
    ["CERTIFICATE_PRIVATE_KEY", certificateKey],
  ];
  const missing: { name: string; value: string }[] = [];
  for (const [name, read] of sources) {
    if (signing.includes(name)) continue;
    const value = await read();
    if (!value) throw new Error(name + " is not available locally: check the App Store Connect values in .env.");
    missing.push({ name, value });
  }
  await client.addSecrets(signingGroup, missing);
  added.push(...missing.map((variable) => variable.name));

  const sourceGroup = await client.ensureVariableGroup("ios_source");
  const variable = deployKeyVariable(slug);
  if (!(await client.listVariableNames(sourceGroup)).includes(variable)) {
    await client.addSecrets(sourceGroup, [{ name: variable, value: await createDeployKey(repository) }]);
    added.push(variable);
  }
  // Flutter bundles this file into the app, so it can only hold values already public in the IPA.
  const pubspec = await optional(join(appPath, "pubspec.yaml"));
  if (pubspec && declaresEnvAsset(pubspec)) {
    const name = appEnvVariable(slug);
    const value = await optional(join(appPath, ".env"));
    if (!value) throw new Error("pubspec.yaml declares .env but the file is missing at " + appPath + ".");
    if (!(await client.listVariableNames(sourceGroup)).includes(name)) {
      await client.addSecrets(sourceGroup, [{ name, value }]);
      added.push(name);
    }
  } else if (!pubspec && (await optional(join(appPath, "package.json")))?.includes("@capacitor/")) {
    // The runner writes it back as .env before `npm run build` (Fastfile write_web_env).
    const dotenv = await optional(join(appPath, ".env"));
    const value = dotenv ? publicViteEnv(dotenv) : "";
    const name = appEnvVariable(slug);
    if (value && !(await client.listVariableNames(sourceGroup)).includes(name)) {
      await client.addSecrets(sourceGroup, [{ name, value }]);
      added.push(name);
    }
  }
  return added;
}

/** Only code already on GitHub can be built, so a clean pushed HEAD is the commit to release. */
export async function resolvePushedSha(path: string, repository: string): Promise<string> {
  if (repositoryFromRemote(await git(path, "remote", "get-url", "origin")).toLowerCase() !== repository.toLowerCase())
    throw new Error("The folder's origin remote is not the configured repository " + repository + ".");
  if (await git(path, "status", "--porcelain")) throw new Error("Uncommitted changes at --path: commit and push them, or pass --sha.");
  const branch = await git(path, "branch", "--show-current");
  if (!branch) throw new Error("Detached HEAD at --path: pass --sha.");
  const head = await git(path, "rev-parse", "HEAD");
  const remote = (await git(path, "ls-remote", "origin", "refs/heads/" + branch)).split(/\s/)[0];
  if (remote !== head) throw new Error("Branch " + branch + " is not in sync with GitHub: push or pull it, or pass --sha.");
  return head;
}

/** Runs before any paid minute: only meaningful when this PC has the SDK the build is pinned to. */
export async function flutterLockProblem(local: LocalIosProject, pinned: string | undefined): Promise<string | undefined> {
  if (local.framework !== "flutter" || !pinned) return undefined;
  try {
    const { stdout } = await runShell("flutter --version --machine", { timeout: 60_000 });
    if (exactVersion(JSON.parse(stdout).frameworkVersion) !== pinned) return undefined;
  } catch { return undefined; }
  try {
    await runShell("flutter pub get --enforce-lockfile --dry-run", { cwd: local.path, timeout: 180_000 });
    return undefined;
  } catch { return "pubspec.lock does not satisfy pubspec.yaml with Flutter " + pinned + ": run flutter pub get and commit the lockfile."; }
}

const FIREBASE_PODS: Record<string, string> = {
  firebase_core: "FirebaseCore", firebase_analytics: "FirebaseAnalytics", firebase_auth: "FirebaseAuth",
  firebase_messaging: "FirebaseMessaging", firebase_crashlytics: "FirebaseCrashlytics", firebase_storage: "FirebaseStorage",
  firebase_remote_config: "FirebaseRemoteConfig", firebase_app_check: "FirebaseAppCheck",
  cloud_firestore: "FirebaseFirestore", cloud_functions: "FirebaseFunctions",
};

function lockedVersion(pubspecLock: string, name: string): string | undefined {
  const start = pubspecLock.search(new RegExp("^  " + name + ":\\r?$", "m"));
  if (start < 0) return undefined;
  return /^    version: "([^"]+)"/m.exec(pubspecLock.slice(start))?.[1];
}

type PodVersions = (pod: string) => Promise<string[]>;

/** Uses the same public index CocoaPods reads, sharded by the MD5 of the pod name. */
async function publishedPodVersions(pod: string): Promise<string[]> {
  const hash = createHash("md5").update(pod).digest("hex");
  const response = await fetch("https://cdn.cocoapods.org/all_pods_versions_" + hash[0] + "_" + hash[1] + "_" + hash[2] + ".txt", { signal: AbortSignal.timeout(30_000) });
  if (!response.ok) throw new Error("CocoaPods index " + response.status);
  const line = (await response.text()).split("\n").find((row) => row.startsWith(pod + "/"));
  return line ? line.split("/").slice(1) : [];
}

/** FlutterFire pins an exact SDK version, but not every Firebase pod is published for each patch. */
export async function missingFirebasePods(pubspecLock: string, sdkVersion: string, versions: PodVersions = publishedPodVersions): Promise<string[]> {
  const pods = Object.entries(FIREBASE_PODS).filter(([plugin]) => lockedVersion(pubspecLock, plugin)).map(([, pod]) => pod);
  const missing = await Promise.all(pods.map(async (pod) => (await versions(pod)).includes(sdkVersion) ? undefined : pod));
  return missing.filter((pod): pod is string => pod !== undefined);
}

/** Saves a build that would fail at pod install. A failed lookup never blocks a release. */
export async function firebasePodProblem(local: LocalIosProject, override: string | undefined, env: NodeJS.ProcessEnv = process.env): Promise<string | undefined> {
  if (local.framework !== "flutter") return undefined;
  try {
    const lock = await readFile(join(local.path, "pubspec.lock"), "utf8");
    const core = lockedVersion(lock, "firebase_core");
    if (!core) return undefined;
    const cache = env.PUB_CACHE ?? join(env.LOCALAPPDATA ?? "", "Pub", "Cache");
    const script = override ? undefined : await readFile(join(cache, "hosted", "pub.dev", "firebase_core-" + core, "ios", "firebase_sdk_version.rb"), "utf8");
    const sdk = override ?? /'(\d+\.\d+\.\d+)'/.exec(script ?? "")?.[1];
    if (!sdk) return undefined;
    const missing = await missingFirebasePods(lock, sdk);
    return missing.length ? "Firebase " + sdk + " is not published on CocoaPods for: " + missing.join(", ") + ". Set a published version with ios-setup --firebase-sdk x.y.z." : undefined;
  } catch { return undefined; }
}

/** Developing on Windows leaves Podfile.lock behind the Dart or npm lockfile, and a strict install then fails. */
export async function podLockIsStale(local: LocalIosProject): Promise<boolean> {
  const committedAt = async (file: string) => Number(await git(local.path, "log", "-1", "--format=%ct", "--", file));
  if (local.framework === "flutter") return await committedAt("ios/Podfile.lock") < await committedAt("pubspec.lock");
  const pods = await committedAt("ios/App/Podfile.lock");
  // A project generated without a Mac has no lock yet, so the first build must create it.
  return pods === 0 || pods < Math.max(await committedAt("package-lock.json"), await committedAt("pnpm-lock.yaml"));
}

/** Marketing version in the app folder, used when --build-name is omitted. */
export async function localMarketingVersion(local: LocalIosProject): Promise<string | undefined> {
  if (local.framework === "flutter") {
    const pubspec = await optional(join(local.path, "pubspec.yaml"));
    return /^version:\s*(\d+\.\d+(?:\.\d+)?)/m.exec(pubspec ?? "")?.[1];
  }
  const pbxproj = await optional(join(local.path, "ios/App/App.xcodeproj/project.pbxproj"));
  return pbxproj ? parseNativeTargets(pbxproj)[0]?.marketingVersion : undefined;
}
