import { fileURLToPath } from "node:url";
import { dirname, join, isAbsolute } from "node:path";
import { mkdir, readFile } from "node:fs/promises";
import dotenv from "dotenv";
import { createWarehouseReader,registerWarehouseTools } from "./warehouse-tools";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { createProviderCatalog } from "./provider-catalog";
import { registerProviderTools } from "./provider-tools";
import { createReadOnlyCatalog } from "./analytics-catalog";
import { createAnalyticsServices, registerAnalyticsTools } from "./analytics-tools";
import { google } from "googleapis";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { createDb } from "@/lib/db/client";
import {buildPortfolioReport} from "@/lib/analytics/portfolio-report";
import {queryDiagnostics} from "@/lib/analytics/growth-diagnostics-store";
import {conversionSignals,reviewThemes} from "@/lib/analytics/growth-diagnostics";
import {projectAnalytics,portfolioAnalytics,growthSignals,advertisingBreakdown,releaseImpact} from "@/lib/analytics/growth-intelligence";
import {qualityRows} from "@/lib/analytics/data-quality";
import {seoChanges,seoEntity,seoGroups} from "@/lib/analytics/seo-comparison";
import {openOpportunities} from "@/lib/dashboard/read-model";
import { readDataWith, writeDataWith, readProjectsWith, readDashboardDataWith } from "@/lib/store";
import { syncGscProject } from "@/lib/connectors/gsc";
import { syncUmamiProject } from "@/lib/connectors/umami";
import { syncPlayConsoleProject } from "@/lib/connectors/play-console";
import { buildOpportunities } from "@/lib/insights";
import { aggregateDailyQueryRows, aggregateDailyPageRows } from "@/lib/gsc-detail";
import { createId } from "@/lib/id";
import {readFinance} from "@/lib/finance/store";
import {projectFinance,previousMonth,monthSchema} from "@/lib/finance/model";
import { getGrowthSnapshot } from "@/lib/analytics/growth-snapshot";
import { seoGeoSnapshot } from "@/lib/analytics/seo-geo";
import { growthEvidenceSnapshot } from "@/lib/analytics/growth-evidence";
import {makeIntervention} from "@/lib/analytics/interventions";
import {growthProject,saveIntervention,readGrowthEvidenceWith} from "@/lib/analytics/growth-evidence-store";
import type { AppData, Project, ProjectType } from "@/lib/types";

const __dirname = dirname(fileURLToPath(import.meta.url));
const projectRoot = join(__dirname, "..");

// Load .env from OpenFindability root regardless of cwd
dotenv.config({ path: join(projectRoot, ".env"), quiet: true });

// Resolve relative service account path to absolute
const saFile = process.env.GOOGLE_SERVICE_ACCOUNT_FILE;
if (saFile && !isAbsolute(saFile)) {
  process.env.GOOGLE_SERVICE_ACCOUNT_FILE = join(projectRoot, saFile);
}

// Own db connection (not the singleton in lib/db/client.ts) since this server runs via tsx
// with an arbitrary cwd from other repos — must resolve paths from its own file location.
const mcpDb = createDb(join(projectRoot, "data", "openfindability.db"), join(projectRoot, "drizzle"));

async function readProjects(): Promise<Project[]> {
  return readProjectsWith(mcpDb);
}

async function readStoredData(): Promise<AppData> {
  return readDataWith(mcpDb);
}

function yesterday(): string {
  const d = new Date();
  d.setDate(d.getDate() - 1);
  return d.toISOString().split("T")[0];
}

function daysAgo(n: number): string {
  const d = new Date();
  d.setDate(d.getDate() - n);
  return d.toISOString().split("T")[0];
}

function findProject(projects: Project[], slug: string): Project | undefined {
  return projects.find((p) => p.slug === slug || p.id === slug);
}

function stripRaw<T extends { rawJson?: unknown }>(items: T[]): Omit<T, "rawJson">[] {
  return items.map(({ rawJson: _, ...rest }) => rest);
}

async function writeStoredData(data: AppData): Promise<void> {
  writeDataWith(mcpDb, data);
}

async function getGoogleAuth() {
  const json = process.env.GOOGLE_SERVICE_ACCOUNT_JSON?.trim();
  const file = process.env.GOOGLE_SERVICE_ACCOUNT_FILE?.trim();
  if (!json && !file) return null;
  const credentials = JSON.parse(json || (await readFile(file as string, "utf8")));
  return new google.auth.GoogleAuth({
    credentials,
    scopes: ["https://www.googleapis.com/auth/webmasters.readonly"],
  });
}

const server = new McpServer({
  name: "openfindability",
  version: "0.1.0",
});

server.tool("get_project_finance", "Read monthly project earnings, operating costs, allocated Italian tax estimates and registered payouts. Missing data is null; payouts and rolling revenue must not be added to monthly earnings.",
 {slug:z.string(),month:monthSchema.optional()},async({slug,month})=>{
  const p=findProject(await readProjects(),slug);if(!p)return {content:[{type:"text",text:"Project not found."}],isError:true};
  const data=readDashboardDataWith(mcpDb,"revenue",p.slug);
  return {content:[{type:"text",text:JSON.stringify(projectFinance(data,p,readFinance(mcpDb),month??previousMonth()))}]};
 });

server.tool("get_seo_geo_snapshot", "Read stored Bing SEO, Cloudflare crawler and Clarity UX observations with coverage. Crawler requests are not citations; Clarity windows overlap.",
  { slug: z.string(), limit: z.number().int().min(1).max(500).default(100) },
  async ({ slug, limit }) => {
    const project = findProject(await readProjects(), slug);
    const data = readDashboardDataWith(mcpDb,"acquisition",project?.slug??"__missing__");
    if (!project) return { content: [{ type: "text", text: "Project not found." }], isError: true };
    return { content: [{ type: "text", text: JSON.stringify(seoGeoSnapshot(project, data.seoGeoObservations ?? [], limit)) }] };
  });

server.tool(
  "list_projects",
  "OpenFindability is a local SEO/analytics hub that connects Google Search Console and Umami to track web projects. This tool lists all configured projects. Returns: array of { slug, name, url, gsc (bool), umami (bool) }. Use slug values in all other tools.",
  {},
  async () => {
    const projects = await readProjects();
    const list = projects.map((p) => ({
      slug: p.slug,
      name: p.name,
      url: p.websiteUrl,
      gsc: !!p.gscProperty,
      ga4: !!p.ga4PropertyId,
      umami: !!p.umamiWebsiteId,
      playConsole: !!p.playConsolePackageName,
    }));
    return { content: [{ type: "text", text: JSON.stringify(list, null, 2) }] };
  },
);

server.tool(
  "get_growth_snapshot",
  "Get a read-only, cached cross-provider health snapshot for a project from OpenFindability SQLite. Includes GSC, Umami, AdMob, RevenueCat, Android installs/vitals, iOS downloads, top opportunities, coverage and freshness. Does NOT make provider API calls or publish any store changes.",
  {
    slug: z.string().describe("Project slug"),
    days: z.union([z.literal(7), z.literal(28), z.literal(90)]).default(28).describe("Source-relative metric window in days (7, 28 or 90)"),
  },
  async ({ slug, days }) => {
    const project = findProject(await readProjects(), slug);
    const data = readDashboardDataWith(mcpDb,"growth",project?.slug??"__missing__");
    if (!project) {
      return { content: [{ type: "text", text: `Project "${slug}" not found.` }] };
    }
    const snapshot = {...getGrowthSnapshot(data, project.id, days),canonical:projectAnalytics(data,project,days)};
    return { content: [{ type: "text", text: JSON.stringify(snapshot, null, 2) }] };
  },
);

server.tool(
  "get_gsc_stats",
  "Fetch LIVE Google Search Console data for a project (calls GSC API in real time, no cache). Returns: { summary: { totalClicks, totalImpressions, avgCtrPercent, avgPosition }, topQueries: [{ query, page, clicks, impressions, ctr, avgPosition }], topPages: [{ page, clicks, impressions, ctr, avgPosition }], dailySnapshots: [{ date, clicks, impressions, ctr, avgPosition }] }. Use 'days' to control range (default 30, max 90).",
  {
    slug: z.string().describe("Project slug (use list_projects to see options)"),
    days: z.number().int().min(1).max(90).default(30).describe("Number of days to look back (default 30)"),
    limit: z.number().int().min(1).max(100).default(20).describe("Max rows for queries/pages (default 20)"),
  },
  async ({ slug, days, limit }) => {
    const projects = await readProjects();
    const project = findProject(projects, slug);
    if (!project) {
      return { content: [{ type: "text", text: `Project "${slug}" not found. Use list_projects to see options.` }] };
    }
    if (!project.gscProperty) {
      return { content: [{ type: "text", text: `Project "${slug}" has no GSC property configured.` }] };
    }

    // GSC finalized data is generally delayed: use the last 30 completed days ending D-2.
    const endDate = daysAgo(2);
    const startDate = daysAgo(days + 1);

    const { result, snapshots, queries, pages } = await syncGscProject(project, startDate, endDate);

    if (result.status === "skipped" || result.status === "failed") {
      return { content: [{ type: "text", text: `GSC sync failed: ${result.message}` }] };
    }

    const totalClicks = snapshots.reduce((s, r) => s + (r.clicks ?? 0), 0);
    const totalImpressions = snapshots.reduce((s, r) => s + (r.impressions ?? 0), 0);
    const avgCtr = totalImpressions > 0 ? totalClicks / totalImpressions : 0;
    const avgPosition = totalImpressions > 0
      ? snapshots.reduce((s, r) => s + (r.avgPosition ?? 0) * (r.impressions ?? 0), 0) / totalImpressions
      : 0;

    const output = {
      project: project.name,
      period: { startDate, endDate, days },
      summary: {
        totalClicks,
        totalImpressions,
        avgCtr: parseFloat((avgCtr * 100).toFixed(2)),
        avgPosition: parseFloat(avgPosition.toFixed(1)),
      },
      topQueries: stripRaw(
        aggregateDailyQueryRows(queries).sort((a, b) => b.clicks - a.clicks).slice(0, limit),
      ),
      topPages: stripRaw(
        aggregateDailyPageRows(pages).sort((a, b) => b.clicks - a.clicks).slice(0, limit),
      ),
      dailySnapshots: stripRaw(
        [...snapshots].sort((a, b) => a.date.localeCompare(b.date)),
      ),
    };

    return { content: [{ type: "text", text: JSON.stringify(output, null, 2) }] };
  },
);

server.tool(
  "get_umami_stats",
  "Fetch LIVE Umami analytics for a project for a specific date (calls Umami API in real time). Returns: { project, date, visitors, pageviews }. Default date is yesterday (GSC/Umami data has ~1 day delay). Pass date as YYYY-MM-DD.",
  {
    slug: z.string().describe("Project slug (use list_projects to see options)"),
    date: z.string().optional().describe("Date in YYYY-MM-DD format (default: yesterday)"),
  },
  async ({ slug, date }) => {
    const projects = await readProjects();
    const project = findProject(projects, slug);
    if (!project) {
      return { content: [{ type: "text", text: `Project "${slug}" not found. Use list_projects to see options.` }] };
    }
    if (!project.umamiWebsiteId) {
      return { content: [{ type: "text", text: `Project "${slug}" has no Umami website ID configured.` }] };
    }

    const targetDate = date ?? yesterday();
    const { result, snapshots } = await syncUmamiProject(project, targetDate);

    if (result.status === "skipped" || result.status === "failed") {
      return { content: [{ type: "text", text: `Umami sync failed: ${result.message}` }] };
    }

    const snap = snapshots[0];
    const output = {
      project: project.name,
      date: targetDate,
      visitors: snap?.visitors ?? 0,
      pageviews: snap?.pageviews ?? 0,
    };

    return { content: [{ type: "text", text: JSON.stringify(output, null, 2) }] };
  },
);

server.tool(
  "get_opportunities",
  "Get SEO opportunities for a project from the local SQLite store (NOT live — computed during last 'pnpm sync'). Returns: { count, opportunities: [{ type, title, severity (low|medium|high), score, description }] }. Types include: low_ctr_query, striking_distance_query, page_two_query, zero_click_query, declining_page, query_cannibalization. Filter by severity if needed.",
  {
    slug: z.string().describe("Project slug (use list_projects to see options)"),
    severity: z
      .enum(["low", "medium", "high", "all"])
      .default("all")
      .describe("Filter by severity (default: all)"),
  },
  async ({ slug, severity }) => {
    const project = findProject(await readProjects(), slug);
    const data = readDashboardDataWith(mcpDb,"opportunities",project?.slug??"__missing__");
    if (!project) {
      return { content: [{ type: "text", text: `Project "${slug}" not found. Use list_projects to see options.` }] };
    }

    let opps = openOpportunities(data,project.id);
    if (severity !== "all") {
      opps = opps.filter((o) => o.severity === severity);
    }

    const output = {
      project: project.name,
      count: opps.length,
      opportunities: stripRaw(opps).map((o) => ({
        type: o.type,
        title: o.title,
        severity: o.severity,
        score: o.score,
        description: o.description,
      })),
    };

    return { content: [{ type: "text", text: JSON.stringify(output, null, 2) }] };
  },
);

server.tool(
  "list_gsc_properties",
  "List all GSC properties the configured service account can access (calls GSC API live). Returns: [{ url, permissionLevel }]. The 'url' value is what goes in gscProperty when calling create_project or update_project. Call this first if you don't know the exact property URL.",
  {},
  async () => {
    const auth = await getGoogleAuth();
    if (!auth) {
      return { content: [{ type: "text", text: "GOOGLE_SERVICE_ACCOUNT_JSON or GOOGLE_SERVICE_ACCOUNT_FILE is not configured." }] };
    }
    const searchconsole = google.searchconsole({ version: "v1", auth });
    const response = await searchconsole.sites.list();
    const sites = (response.data.siteEntry ?? []).map((s) => ({
      url: s.siteUrl,
      permissionLevel: s.permissionLevel,
    }));
    return { content: [{ type: "text", text: JSON.stringify(sites, null, 2) }] };
  },
);

server.tool(
  "create_project",
  "Add a new project to OpenFindability's local store and create its folder structure (project/<slug>/reports/, context/, notes/). After creation, data will be fetched live by get_gsc_stats / get_umami_stats. Call list_gsc_properties first to get the exact gscProperty URL. Returns the created project object. gscProperty format: 'sc-domain:example.com' for domain properties or 'https://example.com/' for URL-prefix properties.",
  {
    name: z.string().describe("Display name of the project"),
    slug: z.string().describe("URL-safe slug, e.g. my-project"),
    type: z.enum(["web", "app", "web_app"]).default("web").describe("Project type"),
    websiteUrl: z.string().optional().describe("Website URL, e.g. https://example.com"),
    gscProperty: z.string().optional().describe("GSC property URL (e.g. sc-domain:example.com or https://example.com/)"),
    ga4PropertyId: z.string().optional().describe("Numeric GA4 property id"),
    umamiWebsiteId: z.string().optional().describe("Umami website UUID"),
    playConsolePackageName: z.string().optional().describe("Android package name, e.g. com.example.app"),
    category: z.string().optional().describe("Optional category label"),
    notes: z.string().optional().describe("Optional notes"),
  },
  async ({ name, slug, type, websiteUrl, gscProperty, ga4PropertyId, umamiWebsiteId, playConsolePackageName, category, notes }) => {
    const data = await readStoredData();

    if (data.projects.some((p) => p.slug === slug)) {
      return { content: [{ type: "text", text: `A project with slug "${slug}" already exists.` }] };
    }

    const now = new Date().toISOString();
    const project: Project = {
      id: createId("project"),
      name,
      slug,
      type: type as ProjectType,
      websiteUrl,
      gscProperty,
      ga4PropertyId,
      umamiWebsiteId,
      playConsolePackageName,
      category,
      notes,
      createdAt: now,
      updatedAt: now,
    };

    data.projects.push(project);
    await writeStoredData(data);

    const projectDir = join(projectRoot, "project", slug);
    await mkdir(join(projectDir, "reports"), { recursive: true });
    await mkdir(join(projectDir, "context"), { recursive: true });
    await mkdir(join(projectDir, "notes"), { recursive: true });

    return {
      content: [{
        type: "text",
        text: `Project "${name}" created with slug "${slug}".\n${JSON.stringify(project, null, 2)}`,
      }],
    };
  },
);

server.tool(
  "update_project",
  "Update one or more fields of an existing project in the local store. Only pass fields you want to change. Set a field to empty string '' to clear it (e.g. remove a GSC property). Returns the updated project object.",
  {
    slug: z.string().describe("Project slug to update"),
    name: z.string().optional(),
    type: z.enum(["web", "app", "web_app"]).optional(),
    websiteUrl: z.string().optional(),
    gscProperty: z.string().optional().describe("Set to empty string to remove"),
    ga4PropertyId: z.string().optional().describe("Numeric GA4 property id; empty to remove"),
    umamiWebsiteId: z.string().optional().describe("Set to empty string to remove"),
    playConsolePackageName: z.string().optional().describe("Android package name. Set to empty string to remove."),
    category: z.string().optional(),
    notes: z.string().optional(),
  },
  async ({ slug, ...fields }) => {
    const data = await readStoredData();
    const idx = data.projects.findIndex((p) => p.slug === slug);
    if (idx === -1) {
      return { content: [{ type: "text", text: `Project "${slug}" not found.` }] };
    }

    const project = data.projects[idx];
    const updated: Project = {
      ...project,
      ...(fields.name !== undefined && { name: fields.name }),
      ...(fields.type !== undefined && { type: fields.type as ProjectType }),
      ...(fields.websiteUrl !== undefined && { websiteUrl: fields.websiteUrl || undefined }),
      ...(fields.gscProperty !== undefined && { gscProperty: fields.gscProperty || undefined }),
      ...(fields.ga4PropertyId !== undefined && { ga4PropertyId: fields.ga4PropertyId || undefined }),
      ...(fields.umamiWebsiteId !== undefined && { umamiWebsiteId: fields.umamiWebsiteId || undefined }),
      ...(fields.playConsolePackageName !== undefined && { playConsolePackageName: fields.playConsolePackageName || undefined }),
      ...(fields.category !== undefined && { category: fields.category || undefined }),
      ...(fields.notes !== undefined && { notes: fields.notes || undefined }),
      updatedAt: new Date().toISOString(),
    };

    data.projects[idx] = updated;
    await writeStoredData(data);

    return { content: [{ type: "text", text: `Project "${slug}" updated.\n${JSON.stringify(updated, null, 2)}` }] };
  },
);

server.tool(
  "delete_project",
  "Permanently remove a project and its linked SQLite records (all connector tables). Destructive: take a local backup first. Requires confirm: true. Returns a record count summary.",
  {
    slug: z.string().describe("Project slug to delete"),
    confirm: z.boolean().describe("Must be true to confirm deletion"),
  },
  async ({ slug, confirm }) => {
    if (!confirm) {
      return { content: [{ type: "text", text: 'Pass confirm: true to delete the project.' }] };
    }

    const data = await readStoredData();
    const project = findProject(data.projects, slug);
    if (!project) {
      return { content: [{ type: "text", text: `Project "${slug}" not found.` }] };
    }

    const id = project.id;
    const counts = {
      snapshots: data.metricSnapshots.filter((x) => x.projectId === id).length,
      queries: data.searchQueries.filter((x) => x.projectId === id).length,
      pages: data.pageMetrics.filter((x) => x.projectId === id).length,
      opportunities: data.opportunities.filter((x) => x.projectId === id).length,
      reviews: data.appReviews.filter((x) => x.projectId === id).length,
    };

    // Remove ALL project-scoped tables, not just the original six.
    // Deleting only the project row would leave orphaned analytics and store
    // records (and foreign key constraints can then reject the transaction).
    const ownedExperimentIds = new Set(data.ascExperiments.filter((x) => x.projectId === id).map((x) => x.id));
    data.projects = data.projects.filter((p) => p.id !== id);
    data.metricSnapshots = data.metricSnapshots.filter((x) => x.projectId !== id);
    data.searchQueries = data.searchQueries.filter((x) => x.projectId !== id);
    data.pageMetrics = data.pageMetrics.filter((x) => x.projectId !== id);
    data.opportunities = data.opportunities.filter((x) => x.projectId !== id);
    data.appReviews = data.appReviews.filter((x) => x.projectId !== id);
    data.connectorRuns = data.connectorRuns.filter((x) => x.projectId !== id);
    data.appKeywords = data.appKeywords.filter((x) => x.projectId !== id);
    // asoKeywordSnapshots is a shared keyword cache without projectId; retain it.
    data.asoAppRankSnapshots = data.asoAppRankSnapshots.filter((x) => x.projectId !== id);
    data.gscDimensionBreakdowns = data.gscDimensionBreakdowns.filter((x) => x.projectId !== id);
    data.gscSitemaps = data.gscSitemaps.filter((x) => x.projectId !== id);
    data.gscIndexInspections = data.gscIndexInspections.filter((x) => x.projectId !== id);
    data.admobMediationMetrics = data.admobMediationMetrics.filter((x) => x.projectId !== id);
    data.ascMetadataSnapshots = data.ascMetadataSnapshots.filter((x) => x.projectId !== id);
    data.ascExperimentTreatments = data.ascExperimentTreatments.filter((x) => !ownedExperimentIds.has(x.experimentId));
    data.ascExperiments = data.ascExperiments.filter((x) => x.projectId !== id);
    data.playVitalsMetrics = data.playVitalsMetrics.filter((x) => x.projectId !== id);
    data.playInstallStats = data.playInstallStats.filter((x) => x.projectId !== id);
    data.ascAnalyticsMetrics = data.ascAnalyticsMetrics.filter((x) => x.projectId !== id);

    await writeStoredData(data);

    return {
      content: [{
        type: "text",
        text: `Project "${project.name}" deleted along with: ${JSON.stringify(counts)}.`,
      }],
    };
  },
);

server.tool(
  "get_play_console_reviews",
  "Fetch LIVE Play Console reviews for a project (calls Google Play Developer API in real time). Returns: { summary: { totalReviews, avgRating, ratingDistribution }, reviews: [{ date, rating, text, language, appVersionName, thumbsUp }] } sorted newest first. Use 'days' to control how far back to fetch (default 30).",
  {
    slug: z.string().describe("Project slug (use list_projects to see options)"),
    days: z.number().int().min(1).max(365).default(30).describe("Number of days to look back (default 30)"),
    limit: z.number().int().min(1).max(200).default(50).describe("Max reviews to return (default 50)"),
    minRating: z.number().int().min(1).max(5).optional().describe("Filter reviews with rating >= this value"),
  },
  async ({ slug, days, limit, minRating }) => {
    const projects = await readProjects();
    const project = findProject(projects, slug);
    if (!project) {
      return { content: [{ type: "text", text: `Project "${slug}" not found. Use list_projects to see options.` }] };
    }
    if (!project.playConsolePackageName) {
      return { content: [{ type: "text", text: `Project "${slug}" has no Play Console package name configured.` }] };
    }

    const startDate = daysAgo(days);
    const { result, reviews } = await syncPlayConsoleProject(project, startDate);

    if (result.status === "skipped" || result.status === "failed") {
      return { content: [{ type: "text", text: `Play Console sync failed: ${result.message}` }] };
    }

    let filtered = reviews.sort((a, b) => b.date.localeCompare(a.date));
    if (minRating !== undefined) {
      filtered = filtered.filter((r) => r.rating >= minRating);
    }

    const dist: Record<number, number> = { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 };
    for (const r of reviews) dist[r.rating] = (dist[r.rating] ?? 0) + 1;
    const avgRating = reviews.length > 0
      ? parseFloat((reviews.reduce((s, r) => s + r.rating, 0) / reviews.length).toFixed(2))
      : 0;

    const output = {
      project: project.name,
      packageName: project.playConsolePackageName,
      period: { startDate, days },
      summary: {
        totalReviews: reviews.length,
        avgRating,
        ratingDistribution: dist,
      },
      reviews: filtered.slice(0, limit).map((r) => ({
        date: r.date,
        rating: r.rating,
        text: r.text,
        language: r.language,
        appVersionName: r.appVersionName,
        thumbsUp: r.thumbsUp,
      })),
    };

    return { content: [{ type: "text", text: JSON.stringify(output, null, 2) }] };
  },
);

server.tool(
  "get_project_summary",
  "All-in-one project overview: fetches LIVE GSC data + LIVE Umami yesterday stats + stored opportunities in a single call. Best tool to call first when starting work on a project. Returns: { gsc: { period, totalClicks, totalImpressions, avgCtrPercent, avgPosition, topQueries[10], topPages[10] }, umami: { date, visitors, pageviews }, opportunities: { total, high, medium, top5 } }. Null for gsc/umami if connector not configured.",
  {
    slug: z.string().describe("Project slug (use list_projects to see options)"),
    days: z.number().int().min(1).max(90).default(30).describe("GSC date range in days (default 30)"),
  },
  async ({ slug, days }) => {
    const project = findProject(await readProjects(), slug);
    const data = readDashboardDataWith(mcpDb,"opportunities",project?.slug??"__missing__");
    if (!project) {
      return { content: [{ type: "text", text: `Project "${slug}" not found. Use list_projects to see options.` }] };
    }

    // GSC finalized data is generally delayed: use the last 30 completed days ending D-2.
    const endDate = daysAgo(2);
    const startDate = daysAgo(days + 1);
    const summary: Record<string, unknown> = { project: project.name, slug: project.slug, url: project.websiteUrl };

    if (project.gscProperty) {
      const { result, snapshots, queries, pages } = await syncGscProject(project, startDate, endDate);
      if (result.status === "success") {
        const totalClicks = snapshots.reduce((s, r) => s + (r.clicks ?? 0), 0);
        const totalImpressions = snapshots.reduce((s, r) => s + (r.impressions ?? 0), 0);
        const avgCtr = totalImpressions > 0 ? totalClicks / totalImpressions : 0;
        const avgPosition = totalImpressions > 0
          ? snapshots.reduce((s, r) => s + (r.avgPosition ?? 0) * (r.impressions ?? 0), 0) / totalImpressions
          : 0;

        summary.gsc = {
          period: { startDate, endDate },
          totalClicks,
          totalImpressions,
          avgCtrPercent: parseFloat((avgCtr * 100).toFixed(2)),
          avgPosition: parseFloat(avgPosition.toFixed(1)),
          topQueries: stripRaw(aggregateDailyQueryRows(queries).sort((a, b) => b.clicks - a.clicks).slice(0, 10)),
          topPages: stripRaw(aggregateDailyPageRows(pages).sort((a, b) => b.clicks - a.clicks).slice(0, 10)),
        };
      } else {
        summary.gsc = { error: result.message };
      }
    } else {
      summary.gsc = null;
    }

    if (project.umamiWebsiteId) {
      const { result, snapshots } = await syncUmamiProject(project, yesterday());
      if (result.status === "success" && snapshots[0]) {
        summary.umami = { date: yesterday(), visitors: snapshots[0].visitors, pageviews: snapshots[0].pageviews };
      } else {
        summary.umami = { error: result.message };
      }
    } else {
      summary.umami = null;
    }

    if (project.playConsolePackageName) {
      const { result, reviews } = await syncPlayConsoleProject(project, daysAgo(days));
      if (result.status === "success") {
        const avgRating = reviews.length > 0
          ? parseFloat((reviews.reduce((s, r) => s + r.rating, 0) / reviews.length).toFixed(2))
          : 0;
        summary.playConsole = {
          period: { startDate, endDate },
          totalReviews: reviews.length,
          avgRating,
          recentReviews: reviews
            .sort((a, b) => b.date.localeCompare(a.date))
            .slice(0, 5)
            .map((r) => ({ date: r.date, rating: r.rating, text: r.text?.slice(0, 200) })),
        };
      } else {
        summary.playConsole = { error: result.message };
      }
    } else {
      summary.playConsole = null;
    }

    const opps = openOpportunities(data,project.id);
    summary.opportunities = {
      total: opps.length,
      high: opps.filter((o) => o.severity === "high").length,
      medium: opps.filter((o) => o.severity === "medium").length,
      top5: opps.slice(0, 5).map((o) => ({ type: o.type, title: o.title, severity: o.severity })),
    };

    return { content: [{ type: "text", text: JSON.stringify(summary, null, 2) }] };
  },
);

server.tool(
  "get_page_keywords",
  "Fetch LIVE GSC queries ranking for a specific page URL (calls GSC API). Useful when optimizing a page — pass the URL or a partial path to filter. Returns: { queryCount, totalClicks, totalImpressions, queries: [{ query, page, clicks, impressions, ctr, avgPosition }] } sorted by impressions desc. Use minImpressions to filter noise.",
  {
    slug: z.string().describe("Project slug"),
    pageUrl: z.string().describe("Full page URL or path to filter, e.g. https://example.com/blog/post or /blog/post"),
    days: z.number().int().min(1).max(90).default(30).describe("Days to look back (default 30)"),
    minImpressions: z.number().int().min(0).default(1).describe("Minimum impressions to include (default 1)"),
  },
  async ({ slug, pageUrl, days, minImpressions }) => {
    const projects = await readProjects();
    const project = findProject(projects, slug);
    if (!project) {
      return { content: [{ type: "text", text: `Project "${slug}" not found.` }] };
    }
    if (!project.gscProperty) {
      return { content: [{ type: "text", text: `Project "${slug}" has no GSC property configured.` }] };
    }

    // GSC finalized data is generally delayed: use the last 30 completed days ending D-2.
    const endDate = daysAgo(2);
    const startDate = daysAgo(days + 1);
    const { result, queries } = await syncGscProject(project, startDate, endDate);

    if (result.status !== "success") {
      return { content: [{ type: "text", text: `GSC failed: ${result.message}` }] };
    }

    const filtered = aggregateDailyQueryRows(queries)
      .filter((q) => q.page && q.page.includes(pageUrl) && q.impressions >= minImpressions)
      .sort((a, b) => b.impressions - a.impressions);

    const output = {
      project: project.name,
      page: pageUrl,
      period: { startDate, endDate },
      queryCount: filtered.length,
      totalClicks: filtered.reduce((s, q) => s + q.clicks, 0),
      totalImpressions: filtered.reduce((s, q) => s + q.impressions, 0),
      queries: stripRaw(filtered),
    };

    return { content: [{ type: "text", text: JSON.stringify(output, null, 2) }] };
  },
);

server.tool(
  "compare_periods",
  "Compare GSC performance between current period and the equivalent previous period (makes 2 parallel live GSC API calls). E.g. days=30 compares last 30 days vs the 30 days before that. Returns: { current: { period, clicks, impressions, avgCtrPercent, avgPosition }, previous: { ... }, delta: { clicks: '+120 (+15.3%)', impressions, avgCtrPercent: '+0.4pp', avgPosition: '-1.2 pos' } }. Positive position delta = ranking dropped.",
  {
    slug: z.string().describe("Project slug"),
    days: z.number().int().min(1).max(90).default(30).describe("Size of each period in days (default 30)"),
  },
  async ({ slug, days }) => {
    const projects = await readProjects();
    const project = findProject(projects, slug);
    if (!project) {
      return { content: [{ type: "text", text: `Project "${slug}" not found.` }] };
    }
    if (!project.gscProperty) {
      return { content: [{ type: "text", text: `Project "${slug}" has no GSC property configured.` }] };
    }

    const currentEnd = daysAgo(2);
    const currentStart = daysAgo(days + 1);
    const previousEnd = daysAgo(days + 2);
    const previousStart = daysAgo(days * 2 + 1);

    const [current, previous] = await Promise.all([
      syncGscProject(project, currentStart, currentEnd, { details: false }),
      syncGscProject(project, previousStart, previousEnd, { details: false }),
    ]);

    function periodMetrics(snapshots: typeof current.snapshots) {
      const clicks = snapshots.reduce((s, r) => s + (r.clicks ?? 0), 0);
      const impressions = snapshots.reduce((s, r) => s + (r.impressions ?? 0), 0);
      const avgCtr = impressions > 0 ? clicks / impressions : 0;
      const avgPosition = impressions > 0
        ? snapshots.reduce((s, r) => s + (r.avgPosition ?? 0) * (r.impressions ?? 0), 0) / impressions
        : 0;
      return { clicks, impressions, avgCtrPercent: parseFloat((avgCtr * 100).toFixed(2)), avgPosition: parseFloat(avgPosition.toFixed(1)) };
    }

    function pct(curr: number, prev: number) {
      if (prev === 0) return curr > 0 ? "+∞%" : "0%";
      return `${((curr - prev) / prev * 100).toFixed(1)}%`;
    }

    const curr = periodMetrics(current.snapshots);
    const prev = periodMetrics(previous.snapshots);

    const output = {
      project: project.name,
      current: { period: { startDate: currentStart, endDate: currentEnd }, ...curr },
      previous: { period: { startDate: previousStart, endDate: previousEnd }, ...prev },
      delta: {
        clicks: `${curr.clicks - prev.clicks} (${pct(curr.clicks, prev.clicks)})`,
        impressions: `${curr.impressions - prev.impressions} (${pct(curr.impressions, prev.impressions)})`,
        avgCtrPercent: `${(curr.avgCtrPercent - prev.avgCtrPercent).toFixed(2)}pp`,
        avgPosition: `${(curr.avgPosition - prev.avgPosition).toFixed(1)} pos`,
      },
    };

    return { content: [{ type: "text", text: JSON.stringify(output, null, 2) }] };
  },
);

server.tool("get_growth_evidence", "Read cached GA4 landing/channel conversions, latest CrUX/Lighthouse measurements and intervention comparisons. No live API calls or writes. Missing data stays unknown; lab and field measurements remain separate.",
  {slug:z.string(),start:z.string().describe("YYYY-MM-DD"),end:z.string().describe("YYYY-MM-DD"),limit:z.number().int().min(1).max(200).default(50)},
  async ({slug,start,end,limit})=>({content:[{type:"text",text:JSON.stringify(growthEvidenceSnapshot(readGrowthEvidenceWith(mcpDb,slug,start,end),slug,start,end,limit),null,2)}]}));


const resultText=(value:unknown)=>({content:[{type:"text" as const,text:JSON.stringify(value,null,2)}]});
const windowDays=z.union([z.literal(7),z.literal(28),z.literal(90),z.literal(365)]).default(28);
server.tool("get_portfolio_summary","Cached dashboard portfolio metrics and coverage. No live API calls.",{days:windowDays},async({days})=>resultText(portfolioAnalytics(readDashboardDataWith(mcpDb,"growth"),days)));
server.tool("get_anomalies","Material period-over-period signals with matching coverage, not causal attribution.",{days:windowDays},async({days})=>resultText(growthSignals(readDashboardDataWith(mcpDb,"growth"),days)));
server.tool("get_data_quality","Observed dates and potential gaps for daily sources; missing rows are unknown.",{slug:z.string().optional()},async({slug})=>resultText(qualityRows(mcpDb,readProjectsWith(mcpDb).filter(p=>!slug||p.slug===slug))));
server.tool("get_top_gainers_losers","Cached GSC page or query changes; only entities present in both extracts.",{slug:z.string(),days:windowDays,kind:z.enum(["page","query"]).default("page"),comparison:z.enum(["previous","year"]).default("previous")},async({slug,days,kind,comparison})=>{const p=findProject(await readProjects(),slug);if(!p)return resultText({error:"Project not found"});const data=readDashboardDataWith(mcpDb,"growth",p.slug);const end=data.metricSnapshots.filter(r=>r.source==="gsc").map(r=>r.date).sort().at(-1);return resultText(end?seoChanges(mcpDb,p.id,end,days,kind,40,comparison):null);});
server.tool("get_revenue_breakdown","Cached AdMob format/source breakdown. Separate currencies; weighted eCPM and match rate.",{slug:z.string(),days:windowDays},async({slug,days})=>{const p=findProject(await readProjects(),slug);if(!p)return resultText({error:"Project not found"});const data=readDashboardDataWith(mcpDb,"revenue",p.slug);const end=data.admobMediationMetrics.map(r=>r.date).sort().at(-1);const start=end?new Date(Date.parse(end)-(days-1)*86400000).toISOString().slice(0,10):"";const rows=data.admobMediationMetrics.filter(r=>r.date>=start&&(!end||r.date<=end));return resultText({start,end,format:advertisingBreakdown(rows),source:advertisingBreakdown(rows,"source")});});
server.tool("get_action_plan","Cached ranked signals and open opportunities; no automatic actions.",{slug:z.string(),days:windowDays},async({slug,days})=>{const p=findProject(await readProjects(),slug);if(!p)return resultText({error:"Project not found"});return resultText(projectAnalytics(readDashboardDataWith(mcpDb,"growth",p.slug),p,days));});

server.tool("record_intervention","Record a local intervention only after the user explicitly requests it. No store publishing.",{slug:z.string(),date:z.string(),title:z.string(),kind:z.string(),url:z.string().optional(),reference:z.string().optional(),notes:z.string().optional()},async({slug,...input})=>{const p=growthProject(mcpDb,slug);const item=makeIntervention(p,input);saveIntervention(mcpDb,item);return resultText(item);});
server.tool("get_release_impact","Compare recorded release interventions, descriptive rather than causal.",{slug:z.string(),start:z.string(),end:z.string()},async({slug,start,end})=>{const d=readGrowthEvidenceWith(mcpDb,slug,start,end);const report=growthEvidenceSnapshot(d,slug,start,end,100);const data=readDashboardDataWith(mcpDb,"growth",slug);return resultText({...report,interventions:report.interventions.filter(i=>i.intervention.kind==="release").map(i=>({...i,mobile:releaseImpact(data,i.intervention.projectId,i.intervention.date,28)}))});});
server.tool("get_seo_diagnostics","Cached site-specific CTR peer comparisons, explicit brand terms and overlapping lexical clusters. No causal claims.",{slug:z.string(),days:windowDays,brandTerms:z.string().max(400).default("")},async({slug,days,brandTerms})=>{const p=growthProject(mcpDb,slug);const data=readDashboardDataWith(mcpDb,"growth",p.slug);const end=data.metricSnapshots.filter(r=>r.source==="gsc").map(r=>r.date).sort().at(-1);return resultText(end?queryDiagnostics(mcpDb,p.id,end,days,brandTerms):null);});
server.tool("get_conversion_opportunities","Cached GA4 landing comparisons within equivalent observed contexts. Descriptive only.",{slug:z.string(),days:windowDays},async({slug,days})=>{const data=readDashboardDataWith(mcpDb,"acquisition",slug,days);return resultText(conversionSignals(data.ga4LandingMetrics??[]));});
server.tool("get_review_themes","Recurring lexical themes and low-rating counts from cached Play reviews; not sentiment or causal analysis.",{slug:z.string(),days:windowDays},async({slug,days})=>{const data=readDashboardDataWith(mcpDb,"store",slug);const end=data.appReviews.map(r=>r.date).sort().at(-1);const start=end?new Date(Date.parse(end)-(days-1)*86400000).toISOString().slice(0,10):"";return resultText(reviewThemes(data.appReviews.filter(r=>r.date>=start)));});
server.tool("get_portfolio_report","Build a Markdown portfolio report from local cached dashboard metrics, open opportunities and sanitized sync status.",{days:windowDays},async({days})=>({content:[{type:"text",text:buildPortfolioReport(readDashboardDataWith(mcpDb,"growth"),days)}]}));
registerAnalyticsTools(server, createAnalyticsServices(createReadOnlyCatalog(join(projectRoot,"data","openfindability.db"))));
registerProviderTools(server,createProviderCatalog(join(projectRoot,"data","openfindability.db")));
const warehouseFile=resolve(projectRoot,process.env.WAREHOUSE_LOCAL_FILE||"data/openfindability.duckdb");
if(existsSync(warehouseFile))registerWarehouseTools(server,createWarehouseReader(warehouseFile));

async function main() {
  const transport = new StdioServerTransport();
  await server.connect(transport);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
