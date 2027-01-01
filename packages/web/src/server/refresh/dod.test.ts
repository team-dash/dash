import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createSession } from "../auth.ts";
import { refreshExecutionControl, refreshJobsV2, refreshSchedules, schemaSnapshots } from "../db.ts";
import { createDataSource } from "../services/data-sources.ts";
import { datasetViewer, getDataset, importMergedDataset, readDatasetRows } from "../services/datasets.ts";
import { createDashboard } from "../services/dashboards.ts";
import { ensurePersonalWorkspace } from "../services/workspaces.ts";
import { destroyAppDatabase } from "../test-db.ts";
import { createUser, inTestOrganization, useFreshOrganization } from "../test-organization.ts";
import type { WorkspaceAuthContext } from "../http.ts";
import { onSourceDataChange } from "./admit.ts";
import { getRefreshHistory, listRefreshCharts, listRefreshDataSources, listRefreshDatasets, setRefreshSchedule } from "./actions.ts";
import { updateDatasetRefreshSettings } from "./policies.ts";
import { claimNextRefreshJob, listQueuedJobs } from "./queue.ts";
import { drainRefreshJobs } from "./runner.ts";
import { scanDueSchedules } from "./scan.ts";
import { getSchemaHash } from "./tools.ts";
import { Route as AgentCredentials } from "../../routes/api/agent-credentials.ts";
import { Route as Datasets } from "../../routes/api/refresh.datasets.ts";

inTestOrganization();

type Handler = (input: { request: Request; params: Record<string, string> }) => Promise<Response>;
type RouteHandlers = { options: { server?: { handlers?: unknown } } };

const MODEL_SDK =
  /(?:from\s+["'](?:openai|anthropic|@anthropic-ai\/[^"']+|@ai-sdk\/[^"']+|ai|langchain|@langchain\/[^"']+|@google\/generative-ai|ollama|cohere-ai)["']|require\s*\(\s*["'](?:openai|anthropic|@ai-sdk\/[^"']+|langchain)["'])/;

function authFor(
  user: { id: string; email: string; name: string; role: "admin" | "member"; createdAt: string },
  workspaceId: string,
): WorkspaceAuthContext {
  return {
    user,
    scopes: ["read", "write", "mcp"],
    via: "session",
    workspace: {
      id: workspaceId,
      name: "Personal",
      kind: "personal",
      ownerId: user.id,
      role: "owner",
      canManage: true,
      createdAt: user.createdAt,
    },
  };
}

async function call(route: RouteHandlers, method: string, request: Request) {
  const handlers = route.options.server!.handlers as Record<string, Handler>;
  return handlers[method]!({ request, params: {} });
}

async function enableSwitch() {
  process.env.DASH_REFRESH_EXECUTION = "true";
  await (await refreshExecutionControl()).updateOne({ _id: "refresh_execution" }, { $set: { enabled: true } });
}

async function seed(userId: string, workspaceId: string, name: string) {
  const left = await createDataSource({
    name: `${name} warehouse`,
    description: "",
    config: { kind: "postgres", host: "127.0.0.1", database: "dash", user: "dash" },
    createdBy: userId,
    workspaceId,
  });
  const right = await createDataSource({
    name: `${name} store`,
    description: "",
    config: { kind: "mongodb", host: "127.0.0.1", database: "support", user: "analyst" },
    createdBy: userId,
    workspaceId,
  });
  const summary = await importMergedDataset({
    workspaceId,
    createdBy: userId,
    origin: "https://dash.example.com",
    access: { workspaceId, includeUnowned: false },
    payload: {
      name,
      schema: [{ name: "account_id", type: "text", nullable: false }],
      rows: [{ account_id: "keep" }],
      spec: {
        sourceA: { dataSourceId: left.id, resource: "orders" },
        sourceB: { dataSourceId: right.id, resource: "customers" },
        joinType: "inner",
        keys: [{ left: "account_id", right: "account_id" }],
        columns: [{ output: "account_id", source: "a", column: "account_id" }],
        filters: [],
        dedupe: "all",
        keyCoercion: "strict",
        outputSchema: [{ name: "account_id", type: "text", nullable: false }],
      },
    },
  });
  return { datasetId: summary.id, sourceId: left.id };
}

function refreshPathFiles(): string[] {
  const root = new URL("./", import.meta.url).pathname;
  const files: string[] = [];
  for (const name of readdirSync(root)) {
    if (name.endsWith(".ts") && !name.endsWith(".test.ts")) files.push(join(root, name));
  }
  const routes = new URL("../../routes/api/", import.meta.url).pathname;
  for (const name of readdirSync(routes)) {
    if (name.startsWith("refresh.") && name.endsWith(".ts")) files.push(join(routes, name));
  }
  return files;
}

describe("refresh definition of done", () => {
  beforeEach(async () => {
    await useFreshOrganization();
    delete process.env.DASH_REFRESH_EXECUTION;
  });
  afterEach(async () => {
    delete process.env.DASH_REFRESH_EXECUTION;
    await destroyAppDatabase();
  });

  it("connects an agent credential and reads the caller workspace", async () => {
    const admin = await createUser({ email: "connect@example.com", name: "Admin", password: "password123", role: "admin" });
    const workspaceId = await ensurePersonalWorkspace(admin.id);
    const seeded = await seed(admin.id, workspaceId, "Connected");
    const session = await createSession(admin.id);
    const created = await call(
      AgentCredentials,
      "POST",
      new Request("http://localhost/api/agent-credentials", {
        method: "POST",
        headers: { "content-type": "application/json", cookie: `dash_session=${session}` },
        body: JSON.stringify({ name: "Data Manager", role: "data_management", write: true }),
      }),
    );
    expect(created.status).toBe(201);
    const issued = (await created.json()) as { secret: string };
    const listed = await call(
      Datasets,
      "GET",
      new Request("http://localhost/api/refresh/datasets", { headers: { authorization: `Bearer ${issued.secret}` } }),
    );
    expect(listed.status).toBe(200);
    const body = (await listed.json()) as { ok: boolean; datasets: Array<{ id: string }> };
    expect(body.ok).toBe(true);
    expect(body.datasets.map((row) => row.id)).toContain(seeded.datasetId);
  });

  it("lists only the caller workspace sources, datasets, and charts", async () => {
    const owner = await createUser({ email: "discover-owner@example.com", name: "Owner", password: "password123", role: "admin" });
    const other = await createUser({ email: "discover-other@example.com", name: "Other", password: "password123", role: "member" });
    const ownerWs = await ensurePersonalWorkspace(owner.id);
    const otherWs = await ensurePersonalWorkspace(other.id);
    const owned = await seed(owner.id, ownerWs, "Owned discover");
    const foreign = await seed(other.id, otherWs, "Foreign discover");
    await createDashboard({
      workspaceId: otherWs,
      name: "Foreign board",
      description: "",
      widgets: [],
      createdBy: other.id,
    });
    const sources = await listRefreshDataSources(authFor(owner, ownerWs));
    const datasets = await listRefreshDatasets(authFor(owner, ownerWs));
    const charts = await listRefreshCharts(authFor(owner, ownerWs));
    expect(sources.ok && datasets.ok && charts.ok).toBe(true);
    if (!sources.ok || !datasets.ok || !charts.ok) return;
    expect(sources.sources.map((row) => row.id)).toContain(owned.sourceId);
    expect(sources.sources.map((row) => row.id)).not.toContain(foreign.sourceId);
    expect(datasets.datasets.map((row) => row.id)).toEqual([owned.datasetId]);
    expect(JSON.stringify({ sources, datasets, charts })).not.toContain(foreign.datasetId);
    expect(JSON.stringify(charts)).not.toContain("Foreign board");
  });

  it("stores a schema hash and compares the next read", async () => {
    const admin = await createUser({ email: "hash-store@example.com", name: "Admin", password: "password123", role: "admin" });
    const workspaceId = await ensurePersonalWorkspace(admin.id);
    const { datasetId } = await seed(admin.id, workspaceId, "Hashed");
    const first = await getSchemaHash(authFor(admin, workspaceId), { datasetId });
    expect(first.ok).toBe(true);
    if (!first.ok) return;
    expect(typeof first.schemaHash).toBe("string");
    expect(String(first.schemaHash)).toHaveLength(64);
    const stored = await (await schemaSnapshots()).findOne({ workspaceId, subjectKind: "dataset", datasetId });
    expect(stored?.schemaHash).toBe(first.schemaHash);
    const second = await getSchemaHash(authFor(admin, workspaceId), { datasetId });
    expect(second).toMatchObject({ ok: true, schemaHash: first.schemaHash, previousHash: first.schemaHash, changed: false });
  });

  it("stores the toggle off on create and changes it on edit", async () => {
    const admin = await createUser({ email: "toggle-edit@example.com", name: "Admin", password: "password123", role: "admin" });
    const workspaceId = await ensurePersonalWorkspace(admin.id);
    const { datasetId } = await seed(admin.id, workspaceId, "Toggle");
    const created = await getDataset(datasetViewer(authFor(admin, workspaceId)), datasetId);
    expect(created?.autoRefreshOnSourceUpdate).toBe(false);
    const on = await updateDatasetRefreshSettings(authFor(admin, workspaceId), {
      datasetId,
      autoRefreshOnSourceUpdate: true,
    });
    expect(on).toMatchObject({ ok: true, policy: { autoRefreshOnSourceUpdate: true } });
    const off = await updateDatasetRefreshSettings(authFor(admin, workspaceId), {
      datasetId,
      autoRefreshOnSourceUpdate: false,
    });
    expect(off).toMatchObject({ ok: true, policy: { autoRefreshOnSourceUpdate: false } });
  });

  it("leaves a toggle-off dataset unchanged after enqueue, claim, and execute with the switch on", async () => {
    const admin = await createUser({ email: "toggle-e2e@example.com", name: "Admin", password: "password123", role: "admin" });
    const workspaceId = await ensurePersonalWorkspace(admin.id);
    const { datasetId, sourceId } = await seed(admin.id, workspaceId, "Stay");
    await enableSwitch();
    const before = await readDatasetRows(datasetViewer(authFor(admin, workspaceId)), datasetId);
    const result = await onSourceDataChange({ workspaceId, sourceId, changed: true });
    expect(result.queuedDatasetIds).toEqual([]);
    expect(result.skippedDatasetIds).toEqual([datasetId]);
    expect(await listQueuedJobs(workspaceId, datasetId)).toEqual([]);
    expect(await claimNextRefreshJob("dod-owner", workspaceId)).toBeNull();
    expect(await drainRefreshJobs(workspaceId, 1)).toBe(0);
    expect(await (await refreshJobsV2()).countDocuments({ datasetId })).toBe(0);
    expect(await readDatasetRows(datasetViewer(authFor(admin, workspaceId)), datasetId)).toEqual(before);
  });

  it("queues only the due dataset when two schedules differ", async () => {
    const admin = await createUser({ email: "two-sched@example.com", name: "Admin", password: "password123", role: "admin" });
    const workspaceId = await ensurePersonalWorkspace(admin.id);
    const first = await seed(admin.id, workspaceId, "First schedule");
    const second = await seed(admin.id, workspaceId, "Second schedule");
    await setRefreshSchedule(authFor(admin, workspaceId), { datasetId: first.datasetId, kind: "hourly", minute: 0 });
    await setRefreshSchedule(authFor(admin, workspaceId), { datasetId: second.datasetId, kind: "hourly", minute: 30 });
    await enableSwitch();
    await (await refreshSchedules()).updateOne(
      { workspaceId, datasetId: first.datasetId },
      { $set: { nextRunAt: "2020-01-01T00:00:00.000Z" } },
    );
    await (await refreshSchedules()).updateOne(
      { workspaceId, datasetId: second.datasetId },
      { $set: { nextRunAt: "2099-01-01T00:00:00.000Z" } },
    );
    const scan = await scanDueSchedules(new Date("2026-12-24T12:00:00.000Z"), workspaceId);
    expect(scan).toMatchObject({ due: 1, queued: 1, executionAllowed: true });
    expect(await listQueuedJobs(workspaceId, first.datasetId)).toHaveLength(1);
    expect(await listQueuedJobs(workspaceId, second.datasetId)).toHaveLength(0);
  });

  it("records a failed refresh in history", async () => {
    const admin = await createUser({ email: "history-fail@example.com", name: "Admin", password: "password123", role: "admin" });
    const workspaceId = await ensurePersonalWorkspace(admin.id);
    const { datasetId } = await seed(admin.id, workspaceId, "History");
    await enableSwitch();
    const { enqueueRefreshJobInsert } = await import("./queue.ts");
    const queued = await enqueueRefreshJobInsert({
      workspaceId,
      datasetId,
      kind: "refresh_dataset",
      trigger: "manual",
      slot: "history-1",
    });
    await (await refreshJobsV2()).updateOne({ _id: queued.job!._id }, { $set: { attempt: 8 } });
    await drainRefreshJobs(workspaceId, 1);
    const history = await getRefreshHistory(authFor(admin, workspaceId), datasetId);
    expect(history.ok).toBe(true);
    if (history.ok) {
      const failed = history.history.find((row) => row.datasetId === datasetId && row.status === "failed");
      expect(failed).toMatchObject({ status: "failed", rowCount: null, snapshotId: null });
      expect(failed?.errorStage).toMatch(/^(schema|build|snapshot)$/);
      expect(failed?.errorDetail).toMatch(/^(schema|build|snapshot): /);
    }
  });

  it("has no model SDK import on the refresh path", () => {
    const hits: string[] = [];
    for (const file of refreshPathFiles()) {
      const source = readFileSync(file, "utf8");
      if (MODEL_SDK.test(source)) hits.push(file);
    }
    const packages = [
      new URL("../../../../../package.json", import.meta.url).pathname,
      new URL("../../../package.json", import.meta.url).pathname,
    ];
    const modelDep = /"(openai|anthropic|@anthropic-ai\/[^"]+|@ai-sdk\/[^"]+|ai|langchain|@langchain\/[^"]+|@google\/generative-ai|ollama|cohere-ai)"/;
    for (const file of packages) {
      const source = readFileSync(file, "utf8");
      if (modelDep.test(source)) hits.push(file);
    }
    expect(hits).toEqual([]);
  });
});
