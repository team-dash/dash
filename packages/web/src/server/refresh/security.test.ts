import { readdirSync, readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createSession, issueApiToken } from "../auth.ts";
import { issueAgentCredential, revokeAgentCredential } from "../agent-credentials.ts";
import { createDataSource } from "../services/data-sources.ts";
import { datasetViewer, importMergedDataset, setDatasetVisibility } from "../services/datasets.ts";
import { createWorkspace, ensurePersonalWorkspace, setWorkspaceMember } from "../services/workspaces.ts";
import { destroyAppDatabase } from "../test-db.ts";
import { createUser, inTestOrganization, useFreshOrganization } from "../test-organization.ts";
import { mcpHandler } from "../mcp.ts";
import type { WorkspaceAuthContext } from "../http.ts";
import { listRefreshDatasets, getRefreshStatus, triggerDatasetRefresh } from "./actions.ts";
import { getDependencyMap, getRefreshPolicies, getSchemaHash } from "./tools.ts";
import { getRefreshPage } from "./page.ts";
import { refreshSchedules, schemaSnapshots } from "../db.ts";
import { setRefreshSchedule } from "./actions.ts";
import { Route as Page } from "../../routes/api/refresh.page.ts";
import { Route as Audit } from "../../routes/api/refresh.audit.ts";
import { Route as Tick } from "../../routes/api/refresh.tick.ts";
import { Route as Charts } from "../../routes/api/refresh.charts.ts";
import { Route as DataSources } from "../../routes/api/refresh.data-sources.ts";
import { Route as Settings } from "../../routes/api/refresh.dataset-settings.ts";
import { Route as Datasets } from "../../routes/api/refresh.datasets.ts";
import { Route as Dependencies } from "../../routes/api/refresh.dependencies.ts";
import { Route as History } from "../../routes/api/refresh.history.ts";
import { Route as Inspect } from "../../routes/api/refresh.inspect-schema.ts";
import { Route as Issues } from "../../routes/api/refresh.issues.ts";
import { Route as Policies } from "../../routes/api/refresh.policies.ts";
import { Route as Schedule } from "../../routes/api/refresh.schedule.ts";
import { Route as SchemaHash } from "../../routes/api/refresh.schema-hash.ts";
import { Route as Status } from "../../routes/api/refresh.status.ts";
import { Route as TriggerDataset } from "../../routes/api/refresh.trigger-dataset.ts";
import { Route as TriggerSource } from "../../routes/api/refresh.trigger-source.ts";
import { Route as Validate } from "../../routes/api/refresh.validate-dependencies.ts";
import { Route as TokenId } from "../../routes/api/tokens.$id.ts";
import { Route as AgentCredentials } from "../../routes/api/agent-credentials.ts";

inTestOrganization();

type Handler = (input: { request: Request; params: Record<string, string> }) => Promise<Response>;
type RouteHandlers = { options: { server?: { handlers?: unknown } } };

const OWNER_SOURCE = "Owner secret warehouse";
const OWNER_DATASET = "Owner secret dataset";

function authFor(
  user: { id: string; email: string; name: string; role: "admin" | "member"; createdAt: string },
  workspaceId: string,
  patch: Partial<WorkspaceAuthContext> = {},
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
    ...patch,
  };
}

async function call(route: RouteHandlers, method: string, request: Request, params: Record<string, string> = {}) {
  const handlers = route.options.server!.handlers as Record<string, Handler>;
  return handlers[method]!({ request, params });
}

async function callTool(
  userId: string,
  workspaceId: string,
  name: string,
  args: unknown,
  extra: Record<string, unknown> = {},
) {
  const response = await mcpHandler.fetch(
    new Request("http://localhost/mcp", {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json, text/event-stream" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
    }),
    {
      authInfo: {
        token: "test-token",
        clientId: userId,
        scopes: ["read", "write", "mcp"],
        extra: { workspaceId, via: "token", refreshRole: "data_management", ...extra },
      },
    },
  );
  const text = await response.text();
  const line = text.split("\n").find((item) => item.startsWith("data:")) ?? text;
  const result = JSON.parse(line.replace(/^data:\s*/, "")).result as {
    structuredContent?: { ok: boolean; code?: string };
    content: Array<{ text: string }>;
  };
  return result.structuredContent ?? JSON.parse(result.content[0]!.text);
}

async function seed(userId: string, workspaceId: string, names = { source: OWNER_SOURCE, dataset: OWNER_DATASET }) {
  const left = await createDataSource({
    name: names.source,
    description: "",
    config: { kind: "postgres", host: "127.0.0.1", database: "dash", user: "dash" },
    createdBy: userId,
    workspaceId,
  });
  const right = await createDataSource({
    name: "Owner secret store",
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
      name: names.dataset,
      schema: [{ name: "account_id", type: "text", nullable: false }],
      rows: [{ account_id: "a1" }],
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

function leaks(body: unknown, ids: string[]): boolean {
  const text = JSON.stringify(body);
  return text.includes(OWNER_SOURCE) || text.includes(OWNER_DATASET) || ids.some((id) => text.includes(id));
}

describe("refresh isolation", () => {
  beforeEach(async () => {
    await useFreshOrganization();
  });
  afterEach(async () => {
    await destroyAppDatabase();
  });

  it("keeps an organization dataset inside the owner workspace on refresh reads and writes", async () => {
    const owner = await createUser({ email: "org-owner@example.com", name: "Owner", password: "password123", role: "admin" });
    const other = await createUser({ email: "org-other@example.com", name: "Other", password: "password123", role: "member" });
    const ownerWs = await createWorkspace(owner, "Finance");
    const otherWs = await ensurePersonalWorkspace(other.id);
    const seeded = await seed(owner.id, ownerWs.id);
    await setDatasetVisibility(datasetViewer(authFor(owner, ownerWs.id)), seeded.datasetId, { kind: "organization" });
    const otherAuth = authFor(other, otherWs);
    const listed = await listRefreshDatasets(otherAuth);
    expect(listed.ok).toBe(true);
    if (listed.ok) {
      expect(listed.datasets.map((row) => row.id)).not.toContain(seeded.datasetId);
      expect(JSON.stringify(listed)).not.toContain(OWNER_DATASET);
    }
    const before = await (await schemaSnapshots()).countDocuments({ workspaceId: ownerWs.id, datasetId: seeded.datasetId });
    const missing = await getSchemaHash(otherAuth, { datasetId: "no-such-dataset" });
    const foreign = await getSchemaHash(otherAuth, { datasetId: seeded.datasetId });
    expect(foreign).toEqual(missing);
    expect(foreign).toMatchObject({ ok: false, code: "not_found" });
    expect(await (await schemaSnapshots()).countDocuments({ workspaceId: ownerWs.id, datasetId: seeded.datasetId })).toBe(before);
    expect(await getDependencyMap(otherAuth, { fromKind: "dataset", fromId: seeded.datasetId })).toMatchObject({
      ok: false,
      code: "not_found",
    });
    expect(await getRefreshPolicies(otherAuth, { datasetId: seeded.datasetId })).toMatchObject({ ok: false, code: "not_found" });
    expect(await getRefreshStatus(otherAuth, seeded.datasetId)).toMatchObject({ ok: false, code: "not_found" });
    expect(await triggerDatasetRefresh(otherAuth, seeded.datasetId)).toMatchObject({ ok: false, code: "not_found" });
    const page = await getRefreshPage(otherAuth);
    expect(page.ok).toBe(true);
    if (page.ok) {
      expect(page.datasets.map((row) => row.id)).not.toContain(seeded.datasetId);
      expect(JSON.stringify(page)).not.toContain(OWNER_DATASET);
    }
  });

  it("hides another workspace on each refresh REST route", async () => {
    const owner = await createUser({ email: "rest-owner@example.com", name: "Owner", password: "password123", role: "admin" });
    const other = await createUser({ email: "rest-other@example.com", name: "Other", password: "password123", role: "member" });
    const ownerWs = await ensurePersonalWorkspace(owner.id);
    const otherWs = await ensurePersonalWorkspace(other.id);
    const seeded = await seed(owner.id, ownerWs);
    await seed(other.id, otherWs, { source: "Other warehouse", dataset: "Other dataset" });
    await setRefreshSchedule(authFor(owner, ownerWs), { datasetId: seeded.datasetId, kind: "hourly", minute: 0 });
    await (await refreshSchedules()).updateOne(
      { workspaceId: ownerWs, datasetId: seeded.datasetId },
      { $set: { nextRunAt: "2020-01-01T00:00:00.000Z" } },
    );
    const token = (
      await issueApiToken({
        userId: other.id,
        workspaceId: otherWs,
        name: "Other",
        scopes: ["read", "write", "mcp"],
        expiresAt: null,
        refreshRole: "data_management",
      })
    ).token;
    const headers = { authorization: `Bearer ${token}`, "content-type": "application/json" };
    const ids = [seeded.datasetId, seeded.sourceId, ownerWs];
    const reads: Array<{ route: RouteHandlers; url: string }> = [
      { route: Page, url: "http://localhost/api/refresh/page" },
      { route: Audit, url: `http://localhost/api/refresh/audit?datasetId=${seeded.datasetId}` },
      { route: Charts, url: "http://localhost/api/refresh/charts" },
      { route: DataSources, url: "http://localhost/api/refresh/data-sources" },
      { route: Datasets, url: "http://localhost/api/refresh/datasets" },
      { route: Dependencies, url: `http://localhost/api/refresh/dependencies?fromId=${seeded.sourceId}` },
      { route: History, url: `http://localhost/api/refresh/history?datasetId=${seeded.datasetId}` },
      { route: Inspect, url: `http://localhost/api/refresh/inspect-schema?dataSourceId=${seeded.sourceId}` },
      { route: Policies, url: `http://localhost/api/refresh/policies?datasetId=${seeded.datasetId}` },
      { route: SchemaHash, url: `http://localhost/api/refresh/schema-hash?datasetId=${seeded.datasetId}` },
      { route: SchemaHash, url: `http://localhost/api/refresh/schema-hash?dataSourceId=${seeded.sourceId}` },
      { route: Status, url: `http://localhost/api/refresh/status?datasetId=${seeded.datasetId}` },
      { route: Audit, url: "http://localhost/api/refresh/audit" },
      { route: History, url: "http://localhost/api/refresh/history" },
      { route: Dependencies, url: "http://localhost/api/refresh/dependencies" },
      { route: Policies, url: "http://localhost/api/refresh/policies" },
    ];
    for (const item of reads) {
      const response = await call(item.route, "GET", new Request(item.url, { headers }));
      const body = await response.json();
      expect(leaks(body, ids), item.url).toBe(false);
      if (item.url.includes("datasetId=") || item.url.includes("dataSourceId=") || item.url.includes("fromId=")) {
        expect(response.status, item.url).toBe(404);
        expect(body).toMatchObject({ ok: false, code: "not_found" });
      } else {
        expect(response.status, item.url).toBe(200);
      }
    }
    const writes: Array<{ route: RouteHandlers; url: string; body: unknown }> = [
      {
        route: Settings,
        url: "http://localhost/api/refresh/dataset-settings",
        body: { datasetId: seeded.datasetId, autoRefreshOnSourceUpdate: true },
      },
      { route: Schedule, url: "http://localhost/api/refresh/schedule", body: { datasetId: seeded.datasetId, kind: "manual" } },
      { route: TriggerDataset, url: "http://localhost/api/refresh/trigger-dataset", body: { datasetId: seeded.datasetId } },
      { route: TriggerSource, url: "http://localhost/api/refresh/trigger-source", body: { dataSourceId: seeded.sourceId } },
      {
        route: Issues,
        url: "http://localhost/api/refresh/issues",
        body: { targetKind: "dataset", targetId: seeded.datasetId, message: "check" },
      },
      { route: Validate, url: "http://localhost/api/refresh/validate-dependencies", body: {} },
      { route: Tick, url: "http://localhost/api/refresh/tick", body: {} },
    ];
    for (const item of writes) {
      const response = await call(
        item.route,
        "POST",
        new Request(item.url, { method: "POST", headers, body: JSON.stringify(item.body) }),
      );
      const body = await response.json();
      expect(leaks(body, ids), item.url).toBe(false);
      if (item.route === Issues || item.route === Validate || item.route === Tick) {
        expect(response.status, item.url).toBe(200);
      } else {
        expect(response.status, item.url).toBe(404);
        expect(body).toMatchObject({ ok: false, code: "not_found" });
      }
    }
    const ownerSchedule = await (await refreshSchedules()).findOne({ workspaceId: ownerWs, datasetId: seeded.datasetId });
    expect(ownerSchedule?.nextRunAt).toBe("2020-01-01T00:00:00.000Z");
    const switched = await call(
      Datasets,
      "GET",
      new Request("http://localhost/api/refresh/datasets", {
        headers: { authorization: `Bearer ${token}`, "x-dash-workspace-id": ownerWs },
      }),
    );
    expect(switched.status).toBe(403);
    expect(leaks(await switched.json(), ids)).toBe(false);
  });

  it("hides another workspace on each refresh MCP tool", async () => {
    const owner = await createUser({ email: "mcp-owner@example.com", name: "Owner", password: "password123", role: "admin" });
    const other = await createUser({ email: "mcp-other@example.com", name: "Other", password: "password123", role: "member" });
    const ownerWs = await ensurePersonalWorkspace(owner.id);
    const otherWs = await ensurePersonalWorkspace(other.id);
    const seeded = await seed(owner.id, ownerWs);
    await seed(other.id, otherWs, { source: "Other warehouse", dataset: "Other dataset" });
    const ids = [seeded.datasetId, seeded.sourceId, ownerWs];
    const calls: Array<{ name: string; args: unknown; expectNotFound: boolean }> = [
      { name: "inspect_schema", args: { dataSourceId: seeded.sourceId }, expectNotFound: true },
      { name: "get_schema_hash", args: { datasetId: seeded.datasetId }, expectNotFound: true },
      { name: "get_schema_hash", args: { dataSourceId: seeded.sourceId }, expectNotFound: true },
      { name: "get_dependency_map", args: { fromKind: "source", fromId: seeded.sourceId }, expectNotFound: true },
      { name: "list_data_sources", args: {}, expectNotFound: false },
      { name: "list_datasets", args: {}, expectNotFound: false },
      { name: "list_charts", args: {}, expectNotFound: false },
      { name: "get_refresh_policies", args: { datasetId: seeded.datasetId }, expectNotFound: true },
      { name: "get_refresh_status", args: { datasetId: seeded.datasetId }, expectNotFound: true },
      { name: "get_refresh_history", args: { datasetId: seeded.datasetId }, expectNotFound: true },
      { name: "get_refresh_audit", args: { datasetId: seeded.datasetId }, expectNotFound: true },
      { name: "get_refresh_policies", args: {}, expectNotFound: false },
      { name: "get_refresh_history", args: {}, expectNotFound: false },
      { name: "get_refresh_audit", args: {}, expectNotFound: false },
      { name: "get_dependency_map", args: {}, expectNotFound: false },
      { name: "validate_dependencies", args: {}, expectNotFound: false },
      { name: "report_refresh_issue", args: { targetKind: "dataset", targetId: seeded.datasetId }, expectNotFound: false },
      { name: "update_dataset_refresh_settings", args: { datasetId: seeded.datasetId, autoRefreshOnSourceUpdate: true }, expectNotFound: true },
      { name: "set_refresh_schedule", args: { datasetId: seeded.datasetId, kind: "manual" }, expectNotFound: true },
      { name: "trigger_source_refresh", args: { dataSourceId: seeded.sourceId }, expectNotFound: true },
      { name: "trigger_dataset_refresh", args: { datasetId: seeded.datasetId }, expectNotFound: true },
    ];
    for (const item of calls) {
      const body = await callTool(other.id, otherWs, item.name, item.args);
      expect(leaks(body, ids), item.name).toBe(false);
      if (item.name === "list_data_sources") {
        expect(Array.isArray(body), item.name).toBe(true);
        continue;
      }
      if (item.expectNotFound) expect(body, item.name).toMatchObject({ ok: false, code: "not_found" });
      else expect(body.ok, item.name).toBe(true);
    }
  });

  it("refuses a Data Analyst on each management tool and REST write", async () => {
    const admin = await createUser({ email: "analyst-sweep@example.com", name: "Admin", password: "password123", role: "admin" });
    const workspaceId = await ensurePersonalWorkspace(admin.id);
    const seeded = await seed(admin.id, workspaceId);
    const token = (
      await issueApiToken({
        userId: admin.id,
        workspaceId,
        name: "Analyst",
        scopes: ["read", "write", "mcp"],
        expiresAt: null,
        refreshRole: "data_analyst",
      })
    ).token;
    const headers = { authorization: `Bearer ${token}`, "content-type": "application/json" };
    for (const item of [
      { name: "update_dataset_refresh_settings", args: { datasetId: seeded.datasetId, autoRefreshOnSourceUpdate: true } },
      { name: "set_refresh_schedule", args: { datasetId: seeded.datasetId, kind: "manual" } },
      { name: "trigger_source_refresh", args: { dataSourceId: seeded.sourceId } },
      { name: "trigger_dataset_refresh", args: { datasetId: seeded.datasetId } },
    ]) {
      expect(await callTool(admin.id, workspaceId, item.name, item.args, { refreshRole: "data_analyst" })).toMatchObject({
        ok: false,
        code: "role_forbidden",
      });
    }
    for (const item of [
      { route: Settings, url: "http://localhost/api/refresh/dataset-settings", body: { datasetId: seeded.datasetId, autoRefreshOnSourceUpdate: true } },
      { route: Schedule, url: "http://localhost/api/refresh/schedule", body: { datasetId: seeded.datasetId, kind: "manual" } },
      { route: TriggerDataset, url: "http://localhost/api/refresh/trigger-dataset", body: { datasetId: seeded.datasetId } },
      { route: TriggerSource, url: "http://localhost/api/refresh/trigger-source", body: { dataSourceId: seeded.sourceId } },
      { route: Tick, url: "http://localhost/api/refresh/tick", body: {} },
    ]) {
      const response = await call(
        item.route,
        "POST",
        new Request(item.url, { method: "POST", headers, body: JSON.stringify(item.body) }),
      );
      expect(response.status, item.url).toBe(403);
      expect(await response.json()).toMatchObject({ ok: false, code: "role_forbidden" });
    }
  });

  it("refuses a viewer on each write route", async () => {
    const owner = await createUser({ email: "viewer-owner@example.com", name: "Owner", password: "password123", role: "admin" });
    const viewer = await createUser({ email: "viewer-user@example.com", name: "Viewer", password: "password123", role: "member" });
    const workspace = await createWorkspace(owner, "Viewer writes");
    await setWorkspaceMember(owner, workspace.id, viewer.id, "viewer");
    const seeded = await seed(owner.id, workspace.id);
    const session = await createSession(viewer.id);
    const headers = {
      cookie: `dash_session=${session}`,
      "x-dash-workspace-id": workspace.id,
      "content-type": "application/json",
    };
    for (const item of [
      { route: Settings, url: "http://localhost/api/refresh/dataset-settings", body: { datasetId: seeded.datasetId, autoRefreshOnSourceUpdate: true } },
      { route: Schedule, url: "http://localhost/api/refresh/schedule", body: { datasetId: seeded.datasetId, kind: "manual" } },
      { route: TriggerDataset, url: "http://localhost/api/refresh/trigger-dataset", body: { datasetId: seeded.datasetId } },
      { route: TriggerSource, url: "http://localhost/api/refresh/trigger-source", body: { dataSourceId: seeded.sourceId } },
      { route: Tick, url: "http://localhost/api/refresh/tick", body: {} },
    ]) {
      const response = await call(
        item.route,
        "POST",
        new Request(item.url, { method: "POST", headers, body: JSON.stringify(item.body) }),
      );
      expect([403, 404], item.url).toContain(response.status);
      const body = await response.json();
      expect(body.ok).toBe(false);
      expect(["forbidden", "role_forbidden"]).toContain(body.code);
    }
  });

  it("stops a revoked credential and an expired credential", async () => {
    const admin = await createUser({ email: "cred-sweep@example.com", name: "Admin", password: "password123", role: "admin" });
    const workspaceId = await ensurePersonalWorkspace(admin.id);
    const revoked = await issueAgentCredential({
      userId: admin.id,
      workspaceId,
      name: "Revoked",
      scopes: ["read", "mcp"],
      role: "data_analyst",
      expiresAt: null,
    });
    expect(await revokeAgentCredential(admin.id, revoked.record.id)).toBe(true);
    const revokedCall = await call(
      Datasets,
      "GET",
      new Request("http://localhost/api/refresh/datasets", { headers: { authorization: `Bearer ${revoked.secret}` } }),
    );
    expect(revokedCall.status).toBe(401);
    const expired = await issueAgentCredential({
      userId: admin.id,
      workspaceId,
      name: "Expired",
      scopes: ["read", "mcp"],
      role: "data_analyst",
      expiresAt: new Date(Date.now() - 1000).toISOString(),
    });
    const expiredCall = await call(
      Datasets,
      "GET",
      new Request("http://localhost/api/refresh/datasets", { headers: { authorization: `Bearer ${expired.secret}` } }),
    );
    expect(expiredCall.status).toBe(401);
    const expiredToken = await issueApiToken({
      userId: admin.id,
      workspaceId,
      name: "Expired token",
      scopes: ["read", "write", "mcp"],
      expiresAt: new Date(Date.now() - 1000).toISOString(),
      refreshRole: "data_management",
    });
    const expiredTokenCall = await call(
      Status,
      "GET",
      new Request("http://localhost/api/refresh/status?datasetId=any", {
        headers: { authorization: `Bearer ${expiredToken.token}` },
      }),
    );
    expect(expiredTokenCall.status).toBe(401);
  });

  it("returns not_found for crafted ids and does not leak a name", async () => {
    const owner = await createUser({ email: "craft-owner@example.com", name: "Owner", password: "password123", role: "admin" });
    const other = await createUser({ email: "craft-other@example.com", name: "Other", password: "password123", role: "member" });
    const ownerWs = await ensurePersonalWorkspace(owner.id);
    const otherWs = await ensurePersonalWorkspace(other.id);
    const seeded = await seed(owner.id, ownerWs);
    const token = (
      await issueApiToken({
        userId: other.id,
        workspaceId: otherWs,
        name: "Other",
        scopes: ["read", "write", "mcp"],
        expiresAt: null,
        refreshRole: "data_management",
      })
    ).token;
    const crafted = ["", " ", "../etc/passwd", seeded.datasetId, ownerWs, "a".repeat(200), "%00", "null"];
    for (const id of crafted) {
      const response = await call(
        Status,
        "GET",
        new Request(`http://localhost/api/refresh/status?datasetId=${encodeURIComponent(id)}`, {
          headers: { authorization: `Bearer ${token}` },
        }),
      );
      const body = await response.json();
      expect(leaks(body, [seeded.datasetId, seeded.sourceId, OWNER_DATASET, OWNER_SOURCE])).toBe(false);
      if (id.trim()) {
        expect(response.status, id).toBe(404);
        expect(body).toMatchObject({ ok: false, code: "not_found" });
      } else {
        expect(response.status, id).toBe(200);
      }
    }
  });

  it("refuses a session that names a workspace the caller does not belong to", async () => {
    const owner = await createUser({ email: "session-owner@example.com", name: "Owner", password: "password123", role: "admin" });
    const other = await createUser({ email: "session-other@example.com", name: "Other", password: "password123", role: "member" });
    const ownerWs = await ensurePersonalWorkspace(owner.id);
    await ensurePersonalWorkspace(other.id);
    const seeded = await seed(owner.id, ownerWs);
    const session = await createSession(other.id);
    const response = await call(
      Page,
      "GET",
      new Request("http://localhost/api/refresh/page", {
        headers: { cookie: `dash_session=${session}`, "x-dash-workspace-id": ownerWs },
      }),
    );
    expect(response.status).toBe(404);
    expect(leaks(await response.json(), [seeded.datasetId, seeded.sourceId, ownerWs])).toBe(false);
  });

  it("covers every registered refresh tool and route in the isolation sweep", () => {
    const toolsSource = readFileSync(new URL("./register-tools.ts", import.meta.url), "utf8");
    const sweepSource = readFileSync(new URL("./security.test.ts", import.meta.url), "utf8");
    const tools = [...toolsSource.matchAll(/registerTool\(\s*"([^"]+)"/g)].map((match) => match[1]!);
    expect(tools.length).toBeGreaterThan(0);
    for (const tool of tools) {
      expect(sweepSource, tool).toContain(`name: "${tool}"`);
    }
    const routes = readdirSync(new URL("../../routes/api/", import.meta.url)).filter(
      (name) => name.startsWith("refresh.") && name.endsWith(".ts"),
    );
    expect(routes.length).toBeGreaterThan(0);
    for (const route of routes) {
      expect(sweepSource, route).toContain(route);
    }
  });

  it("lets a viewer revoke a credential that the viewer owns", async () => {
    const owner = await createUser({ email: "revoke-owner@example.com", name: "Owner", password: "password123", role: "admin" });
    const viewer = await createUser({ email: "revoke-viewer@example.com", name: "Viewer", password: "password123", role: "member" });
    const workspace = await createWorkspace(owner, "Revoke");
    await setWorkspaceMember(owner, workspace.id, viewer.id, "viewer");
    const viewerSession = await createSession(viewer.id);
    const ownerSession = await createSession(owner.id);
    const created = await call(
      AgentCredentials,
      "POST",
      new Request("http://localhost/api/agent-credentials", {
        method: "POST",
        headers: {
          cookie: `dash_session=${viewerSession}`,
          "x-dash-workspace-id": workspace.id,
          "content-type": "application/json",
        },
        body: JSON.stringify({ name: "Viewer agent", role: "data_analyst" }),
      }),
    );
    expect(created.status).toBe(201);
    const issued = (await created.json()) as { record: { id: string } };
    const own = await call(
      TokenId,
      "DELETE",
      new Request(`http://localhost/api/tokens/${issued.record.id}`, {
        method: "DELETE",
        headers: { cookie: `dash_session=${viewerSession}` },
      }),
      { id: issued.record.id },
    );
    expect(own.status).toBe(200);
    const ownerCred = await issueAgentCredential({
      userId: owner.id,
      workspaceId: workspace.id,
      name: "Owner agent",
      scopes: ["read", "mcp"],
      role: "data_analyst",
      expiresAt: null,
    });
    const foreign = await call(
      TokenId,
      "DELETE",
      new Request(`http://localhost/api/tokens/${ownerCred.record.id}`, {
        method: "DELETE",
        headers: { cookie: `dash_session=${viewerSession}` },
      }),
      { id: ownerCred.record.id },
    );
    expect(foreign.status).toBe(404);
    const ownerStill = await call(
      Datasets,
      "GET",
      new Request("http://localhost/api/refresh/datasets", { headers: { authorization: `Bearer ${ownerCred.secret}` } }),
    );
    expect(ownerStill.status).toBe(200);
    void ownerSession;
  });
});
