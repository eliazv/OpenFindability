import { createId } from "@/lib/id";
import { collectRevenueCatProductCharts } from "@/lib/analytics/product-revenuecat";
import type { MetricSnapshot, Project, SyncResult } from "@/lib/types";

type RevenueCatOverviewMetrics = {
  currency?: string;
  metrics?: Array<{ id: string; value: number | null }>;
};

function metricValue(
  payload: RevenueCatOverviewMetrics,
  id: string,
): number | undefined {
  const value=payload.metrics?.find((m)=>m.id===id)?.value;
  return typeof value==="number"&&Number.isFinite(value)?value:undefined;
}

export async function syncRevenueCatProject(project: Project, date: string, options: {includeCharts?:boolean} = {}): Promise<{
  result: SyncResult;
  snapshots: MetricSnapshot[];
}> {
  if (!project.revenueCatProjectId) {
    return skipped(project.id, "Project has no RevenueCat project id.");
  }

  // Each RevenueCat project has its own V2 secret key, so a project-level override lets
  // every app sync in one run instead of requiring REVENUECAT_API_KEY to be swapped by hand
  // between apps. Falls back to the single global key for backward compatibility.
  const apiKey = project.revenueCatApiKey || process.env.REVENUECAT_API_KEY;
  if (!apiKey) {
    return skipped(project.id, "Neither project.revenueCatApiKey nor REVENUECAT_API_KEY is configured.");
  }

  const url = `https://api.revenuecat.com/v2/projects/${project.revenueCatProjectId}/metrics/overview`;
  const response = await fetch(url, {
    headers: {
      Accept: "application/json",
      Authorization: `Bearer ${apiKey}`,
    },
    signal: AbortSignal.timeout(15000),
    redirect: "error",
  });

  if (!response.ok) {
    throw new Error(`RevenueCat request failed for ${project.name}: HTTP ${response.status}`);
  }

  const payload = (await response.json()) as RevenueCatOverviewMetrics;
  // Chart permission is optional; a denied or unavailable chart must not
  // discard a successful overview snapshot.
  const charts = options.includeCharts===false ? undefined : await collectRevenueCatProductCharts(project.revenueCatProjectId, apiKey, date);
  const availableCharts = charts?.charts.filter(c=>c.status==='available').length ?? 0;
  const createdAt = new Date().toISOString();

  return {
    result: {
      source: "revenuecat",
      projectId: project.id,
      status: payload.metrics?.some(m=>typeof m.value==="number") ? "success" : "no_data",
      message: `Imported RevenueCat overview metrics (snapshot ${date}); product charts ${availableCharts}/${charts?.charts.length ?? 0} available.`,
      inserted: { snapshots: 1, queries: 0, pages: 0 },
    },
    snapshots: [
      {
        id: createId("metric"),
        projectId: project.id,
        source: "revenuecat",
        date,
        revenue: metricValue(payload, "revenue"),
        mrr: metricValue(payload, "mrr"),
        activeSubscribers: metricValue(payload, "active_subscriptions"),
        activeTrials: metricValue(payload, "active_trials"),
        newCustomers: metricValue(payload, "new_customers"),
        currency: payload.currency,
        rawJson: { ...payload, _openfindability: { productRevenueCatCharts: charts } },
        createdAt,
      },
    ],
  };
}

function skipped(projectId: string, message: string) {
  return {
    result: {
      source: "revenuecat" as const,
      projectId,
      status: "skipped" as const,
      message,
      inserted: { snapshots: 0, queries: 0, pages: 0 },
    },
    snapshots: [] as MetricSnapshot[],
  };
}
