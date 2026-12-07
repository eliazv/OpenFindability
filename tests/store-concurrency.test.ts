import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { createDb, getSqliteHandle } from "../lib/db/client";
import { appendAscMetadataSnapshotsWith, findAscExperimentWith, putAsoCacheSnapshotsWith, readAsoResearchDataWith, insertAscExperimentTreatmentWith, insertAscExperimentWith, readDataWith, replaceProjectAscExperimentsWith, StaleStoreSnapshotError, updateProjectWith, writeDataWith } from "../lib/store";
import { observation } from "../lib/connectors/seo-geo-common";

test("targeted metadata updates preserve analytics and invalidate stale full-store snapshots", () => {
  const database = createDb(":memory:", path.join(process.cwd(), "drizzle"));
  try {
    const data = readDataWith(database);
    data.projects.push({ id: "p", slug: "app", name: "App", type: "app", createdAt: "2026-10-01", updatedAt: "2026-10-01" });
    data.metricSnapshots.push({ id: "metric", projectId: "p", source: "gsc", date: "2026-10-01", clicks: 42, rawJson: { untouched: true }, createdAt: "2026-10-01" });
    writeDataWith(database, data);
    const stale = readDataWith(database);
    const updated = updateProjectWith(database, "app", { name: "New name", flutterProjectPath: "C:/example" });
    assert.equal(updated.id, "p");
    assert.equal(updated.createdAt, "2026-10-01");
    assert.equal(updated.name, "New name");
    assert.deepEqual(readDataWith(database).metricSnapshots, stale.metricSnapshots);
    assert.throws(() => writeDataWith(database, stale), StaleStoreSnapshotError);
    const current = readDataWith(database);
    assert.throws(() => updateProjectWith(database, "missing", { name: "Fail" }), /No project/);
    assert.throws(() => updateProjectWith(database, "app", { id: "replacement" } as never), /identity/);
    writeDataWith(database, current); // Rejected edits did not increment the revision.
  } finally { getSqliteHandle(database).close(); }
});

test("two SQLite connections cannot silently overwrite each other", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "openfindability-revision-"));
  const databaseFile = path.join(dir, "openfindability.db");
  const migrations = path.join(process.cwd(), "drizzle");
  const first = createDb(databaseFile, migrations);
  const second = createDb(databaseFile, migrations);

  try {
    const oldFirst = readDataWith(first);
    const oldSecond = readDataWith(second);
    oldFirst.projects.push({
      id: "p1", slug: "app-one", name: "App One", type: "app",
      createdAt: "2026-10-11T00:00:00Z", updatedAt: "2026-10-11T00:00:00Z",
    });
    writeDataWith(first, oldFirst);

    oldSecond.projects.push({
      id: "p2", slug: "app-two", name: "App Two", type: "app",
      createdAt: "2026-10-11T00:00:00Z", updatedAt: "2026-10-11T00:00:00Z",
    });
    assert.throws(() => writeDataWith(second, oldSecond), StaleStoreSnapshotError);

    const recovered = readDataWith(second);
    assert.deepEqual(recovered.projects.map((p) => p.slug), ["app-one"]);
    recovered.projects.push({
      id: "p2", slug: "app-two", name: "App Two", type: "app",
      createdAt: "2026-10-11T00:00:00Z", updatedAt: "2026-10-11T00:00:00Z",
    });
    writeDataWith(second, recovered);
    assert.deepEqual(readDataWith(first).projects.map((p) => p.slug).sort(), ["app-one", "app-two"]);
  } finally {
    getSqliteHandle(second).close();
    getSqliteHandle(first).close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("untracked data objects may not trigger an unsafe full-store rewrite", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "openfindability-revision-untracked-"));
  const db = createDb(path.join(dir, "openfindability.db"), path.join(process.cwd(), "drizzle"));
  try {
    const data = readDataWith(db);
    const spread = { ...data };
    assert.throws(() => writeDataWith(db, spread), /Untracked AppData/);
  } finally {
    getSqliteHandle(db).close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("SEO/GEO observations survive project replacement and preserve original payload", () => {
  const database = createDb(":memory:", path.join(process.cwd(), "drizzle"));
  try {
    const data = readDataWith(database);
    data.projects.push({ id: "p", slug: "site", name: "Site", type: "web", createdAt: "2026-10-01", updatedAt: "2026-10-01" });
    data.seoGeoObservations = [observation({ projectId: "p", source: "clarity", kind: "Traffic", windowStart: "start", windowEnd: "end", grain: "rolling_window", scope: "https://example.com", metrics: { sessions: 0 }, coverage: { overlapping: true }, rawJson: { original: "payload" }, fetchedAt: "now" })];
    writeDataWith(database, data);
    const edit = readDataWith(database);
    edit.projects[0].name = "Renamed";
    writeDataWith(database, edit);
    assert.deepEqual(readDataWith(database).seoGeoObservations, data.seoGeoObservations);
  } finally { getSqliteHandle(database).close(); }
});

test("GSC row-level delta replaces refreshed rows but preserves unrelated history", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "openfindability-delta-"));
  const connection = createDb(path.join(dir, "openfindability.db"), path.join(process.cwd(), "drizzle"));
  try {
    const base = readDataWith(connection);
    base.projects.push({ id: "p", slug: "website", name: "Website", type: "web",
      createdAt: "2026-10-01", updatedAt: "2026-10-01" });
    base.searchQueries = [
      { id: "old-day", projectId: "p", date: "2026-10-08", query: "old", page: "/old", clicks: 2, impressions: 100, ctr: 0.02, avgPosition: 8 },
      { id: "replace-me", projectId: "p", date: "2026-10-09", query: "changed", page: "/a", clicks: 1, impressions: 20, ctr: 0.05, avgPosition: 3 },
    ];
    writeDataWith(connection, base);
    const refreshed = readDataWith(connection);
    refreshed.searchQueries = [
      refreshed.searchQueries.find((r) => r.id === "old-day")!,
      { id: "new-row", projectId: "p", date: "2026-10-09", query: "changed", page: "/a",
        clicks: 8, impressions: 100, ctr: 0.08, avgPosition: 2 },
    ];
    writeDataWith(connection, refreshed);
    const stored = readDataWith(connection);
    assert.deepEqual(stored.searchQueries.map((r) => r.id).sort(), ["new-row", "old-day"]);
    assert.equal(stored.searchQueries.find((r) => r.id === "new-row")!.clicks, 8);
    assert.equal(stored.searchQueries.find((r) => r.id === "old-day")!.clicks, 2);
    // Editing a previously existing row with the same ID uses UPDATE, not DELETE table.
    stored.searchQueries[0].clicks = 15;
    writeDataWith(connection, stored);
    assert.equal(readDataWith(connection).searchQueries.find((r) => r.id === stored.searchQueries[0].id)!.clicks, 15);
  } finally {
    getSqliteHandle(connection).close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("PPO experiment writes touch only their tables and never load the full store", () => {
  const database = createDb(":memory:", path.join(process.cwd(), "drizzle"));
  try {
    const data = readDataWith(database);
    for (const id of ["p", "q"]) data.projects.push({ id, slug: id, name: id, type: "app", createdAt: "2026-12-01", updatedAt: "2026-12-01" });
    data.metricSnapshots.push({ id: "metric", projectId: "p", source: "gsc", date: "2026-12-01", clicks: 7, rawJson: {}, createdAt: "2026-12-01" });
    writeDataWith(database, data);
    const stale = readDataWith(database);
    const exp = (id: string, projectId: string) => ({ id, projectId, ascExperimentId: `asc-${id}`, name: id, state: "READY", createdAt: "2026-12-01" });
    insertAscExperimentWith(database, exp("other", "q"));
    insertAscExperimentWith(database, exp("old", "p"));
    insertAscExperimentTreatmentWith(database, { id: "t-old", experimentId: "old", ascTreatmentId: "t1", name: "B", createdAt: "2026-12-01" });
    assert.equal(findAscExperimentWith(database, "p", "asc-old")?.id, "old");
    assert.equal(findAscExperimentWith(database, "q", "asc-old"), undefined);

    replaceProjectAscExperimentsWith(database, "p", [exp("new", "p")], [{ id: "t-new", experimentId: "new", ascTreatmentId: "t2", name: "C", createdAt: "2026-12-01" }]);
    const after = readDataWith(database);
    assert.deepEqual(after.ascExperiments.map((e) => e.id).sort(), ["new", "other"]);
    assert.deepEqual(after.ascExperimentTreatments.map((t) => t.id), ["t-new"]);
    assert.deepEqual(after.metricSnapshots, stale.metricSnapshots);
    assert.throws(() => writeDataWith(database, stale), StaleStoreSnapshotError);
    assert.throws(() => replaceProjectAscExperimentsWith(database, "p", [exp("x", "q")], []), /belong/);
    assert.throws(() => replaceProjectAscExperimentsWith(database, "p", [], [{ id: "t", experimentId: "missing", ascTreatmentId: "t", name: "x", createdAt: "x" }]), /reference/);
  } finally { getSqliteHandle(database).close(); }
});

test("App Store copy snapshots append without rewriting other tables", () => {
  const database = createDb(":memory:", path.join(process.cwd(), "drizzle"));
  try {
    const data = readDataWith(database);
    data.projects.push({ id: "p", slug: "p", name: "p", type: "app", createdAt: "2026-12-01", updatedAt: "2026-12-01" });
    data.metricSnapshots.push({ id: "metric", projectId: "p", source: "gsc", date: "2026-12-01", clicks: 3, rawJson: {}, createdAt: "2026-12-01" });
    writeDataWith(database, data);
    const stale = readDataWith(database);
    appendAscMetadataSnapshotsWith(database, []);
    writeDataWith(database, readDataWith(database)); // An empty append does not bump the revision.
    const before = readDataWith(database);
    const rows = Array.from({ length: 120 }, (_, i) => ({ id: `s${i}`, projectId: "p", locale: "it", kind: "pull" as const, name: `n${i}`, createdAt: "2026-12-01" }));
    appendAscMetadataSnapshotsWith(database, rows);
    const after = readDataWith(database);
    assert.equal(after.ascMetadataSnapshots.length, 120);
    assert.deepEqual(after.metricSnapshots, stale.metricSnapshots);
    assert.throws(() => writeDataWith(database, before), StaleStoreSnapshotError);
  } finally { getSqliteHandle(database).close(); }
});

test("ASO research reads a scoped slice and upserts cache snapshots without a full-store write", () => {
  const database = createDb(":memory:", path.join(process.cwd(), "drizzle"));
  try {
    const data = readDataWith(database);
    for (const id of ["a", "b"]) data.projects.push({ id, slug: id, name: id, type: "app", createdAt: "2026-10-01", updatedAt: "2026-10-01" });
    data.searchQueries.push(
      { id: "qa", projectId: "a", date: "2026-10-01", query: "quiz", clicks: 1, impressions: 2, ctr: 0.5, avgPosition: 3 },
      { id: "qb", projectId: "b", date: "2026-10-01", query: "other", clicks: 1, impressions: 2, ctr: 0.5, avgPosition: 3 },
    );
    data.metricSnapshots.push({ id: "metric", projectId: "a", source: "gsc", date: "2026-10-01", clicks: 42, createdAt: "2026-10-01" });
    writeDataWith(database, data);
    const stale = readDataWith(database);

    const scoped = readAsoResearchDataWith(database, "a");
    assert.deepEqual(scoped.searchQueries.map((row) => row.id), ["qa"]);
    assert.equal(readAsoResearchDataWith(database).searchQueries.length, 0);
    assert.equal(Object.hasOwn(scoped, "metricSnapshots"), false);

    const row = (popularityScore: number) => ({
      id: "r", projectId: "a", date: "2026-12-07", keyword: "Quiz OSS", country: "IT",
      popularityScore, difficultyScore: 34, opportunityScore: 50, appRank: 7, createdAt: "2026-12-07",
    });
    putAsoCacheSnapshotsWith(database, [row(60)], { projectId: "a", appId: 1, observedAt: "2026-12-07T09:00:00Z" });
    putAsoCacheSnapshotsWith(database, [row(67)], { projectId: "a", appId: 1, observedAt: "2026-12-07T10:00:00Z" });
    const after = readAsoResearchDataWith(database);
    assert.deepEqual(after.asoKeywordSnapshots.map((s) => s.popularityScore), [67]);
    assert.deepEqual(after.asoAppRankSnapshots.map((s) => [s.appRank, s.projectId, s.appId]), [[7, "a", 1]]);
    assert.deepEqual(readDataWith(database).metricSnapshots, stale.metricSnapshots);
    assert.throws(() => writeDataWith(database, stale), StaleStoreSnapshotError);
  } finally { getSqliteHandle(database).close(); }
});
