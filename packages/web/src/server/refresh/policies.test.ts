import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { datasets, refreshExecutionControl } from "../db.ts";
import { createDataSource } from "../services/data-sources.ts";
import { datasetViewer, getDataset, importMergedDataset, readDatasetRows } from "../services/datasets.ts";
import { createWorkspace, ensurePersonalWorkspace, setWorkspaceMember } from "../services/workspaces.ts";
import { destroyAppDatabase } from "../test-db.ts";
import { createUser, inTestOrganization, useFreshOrganization } from "../test-organization.ts";
import { mcpHandler } from "../mcp.ts";
import type { WorkspaceAuthContext } from "../http.ts";
import { executeDatasetRefresh, onSourceDataChange, requestDatasetRefresh } from "./admit.ts";
import { listQueuedJobs } from "./queue.ts";
import { getRefreshPolicies, updateDatasetRefreshSettings } from "./policies.ts";
import { refreshRoleGate } from "./permissions.ts";
import { writeDatasetSnapshot, readCurrentDatasetRows } from "./snapshots-data.ts";
import { envAllowsRefreshExecution, refreshExecutionAllowed } from "./switch.ts";

inTestOrganization();

function authFor(
  user: { id: string; email: string; name: string; role: "admin" | "member"; createdAt: string },
  workspaceId: string,
  patch: Partial<WorkspaceAuthContext["workspace"]> & { scopes?: WorkspaceAuthContext["scopes"] } = {},
): WorkspaceAuthContext {
  return {
    user,
    scopes: patch.scopes ?? ["read", "write", "mcp"],
    via: "session",
    workspace: {
      id: workspaceId,
      name: "Personal",
      kind: "personal",
      ownerId: user.id,
      role: "owner",
      canManage: true,
      createdAt: user.createdAt,
      ...patch,
    },
  };
}

function mergePayload(leftId: string, rightId: string) {
  return {
    name: "Revenue and tickets",
    description: "",
    prompt: null,
    spec: {
      sourceA: { dataSourceId: leftId, resource: "mart_revenue" },
      sourceB: { dataSourceId: rightId, resource: "tickets" },
      joinType: "inner",
      keys: [{ left: "account_id", right: "account_id" }],
      columns: [
        { output: "account_id", source: "a", column: "account_id" },
        { output: "revenue", source: "a", column: "revenue" },
      ],
      filters: [],
      dedupe: "all",
      keyCoercion: "strict",
      outputSchema: [
        { name: "account_id", type: "text", nullable: false },
        { name: "revenue", type: "numeric", nullable: true },
      ],
    },
    schema: [
      { name: "account_id", type: "text", nullable: false },
      { name: "revenue", type: "numeric", nullable: true },
    ],
    rows: [{ account_id: "a1", revenue: 10 }],
    rowCount: 1,
    truncated: false,
  };
}

async function seedDataset(userId: string, workspaceId: string) {
  const left = await createDataSource({
    name: "Finance warehouse",
    description: "",
    config: { kind: "postgres", host: "127.0.0.1", database: "finance", user: "analyst" },
    createdBy: userId,
    workspaceId,
  });
  const right = await createDataSource({
    name: "Support store",
    description: "",
    config: { kind: "mongodb", host: "127.0.0.1", database: "support", user: "analyst" },
    createdBy: userId,
    workspaceId,
  });
  const summary = await importMergedDataset({
    workspaceId,
    createdBy: userId,
    origin: "https://dash.example.com",
    payload: mergePayload(left.id, right.id),
    access: { workspaceId, includeUnowned: false },
  });
  return { datasetId: summary.id, sourceId: left.id };
}

describe("refresh policies", () => {
  beforeEach(async () => {
    await useFreshOrganization();
    delete process.env.DASH_REFRESH_EXECUTION;
  });

  afterEach(async () => {
    delete process.env.DASH_REFRESH_EXECUTION;
    await destroyAppDatabase();
  });

  it("reads a missing auto refresh field as false", async () => {
    const admin = await createUser({ email: "admin@example.com", name: "Admin", password: "password123", role: "admin" });
    const workspaceId = await ensurePersonalWorkspace(admin.id);
    const { datasetId } = await seedDataset(admin.id, workspaceId);
    await (await datasets()).updateOne({ _id: datasetId }, { $unset: { auto_refresh_on_source_update: "" } });
    const record = await getDataset(datasetViewer(authFor(admin, workspaceId)), datasetId);
    expect(record?.autoRefreshOnSourceUpdate).toBe(false);
    const policies = await getRefreshPolicies(authFor(admin, workspaceId), { datasetId });
    expect(policies).toMatchObject({ ok: true, policies: [{ autoRefreshOnSourceUpdate: false }] });
  });

  it("leaves a dataset with the toggle off unchanged after a source update", async () => {
    const admin = await createUser({ email: "off@example.com", name: "Admin", password: "password123", role: "admin" });
    const workspaceId = await ensurePersonalWorkspace(admin.id);
    const { datasetId, sourceId } = await seedDataset(admin.id, workspaceId);
    const before = await readDatasetRows(datasetViewer(authFor(admin, workspaceId)), datasetId);
    const result = await onSourceDataChange({ workspaceId, sourceId, changed: true });
    expect(result.queuedDatasetIds).toEqual([]);
    expect(result.skippedDatasetIds).toEqual([datasetId]);
    expect(await listQueuedJobs(workspaceId, datasetId)).toEqual([]);
    expect(await readDatasetRows(datasetViewer(authFor(admin, workspaceId)), datasetId)).toEqual(before);
  });

  it("queues a dataset with the toggle on after a source update", async () => {
    const admin = await createUser({ email: "on@example.com", name: "Admin", password: "password123", role: "admin" });
    const workspaceId = await ensurePersonalWorkspace(admin.id);
    const { datasetId, sourceId } = await seedDataset(admin.id, workspaceId);
    const updated = await updateDatasetRefreshSettings(authFor(admin, workspaceId), {
      datasetId,
      autoRefreshOnSourceUpdate: true,
    });
    expect(updated).toMatchObject({ ok: true, policy: { autoRefreshOnSourceUpdate: true } });
    process.env.DASH_REFRESH_EXECUTION = "true";
    await (await refreshExecutionControl()).updateOne({ _id: "refresh_execution" }, { $set: { enabled: true } });
    const result = await onSourceDataChange({ workspaceId, sourceId, changed: true });
    expect(result.queuedDatasetIds).toEqual([datasetId]);
    expect(await listQueuedJobs(workspaceId, datasetId)).toHaveLength(1);
  });

  it("queues a manual refresh when the toggle is off", async () => {
    const admin = await createUser({ email: "manual@example.com", name: "Admin", password: "password123", role: "admin" });
    const workspaceId = await ensurePersonalWorkspace(admin.id);
    const { datasetId } = await seedDataset(admin.id, workspaceId);
    process.env.DASH_REFRESH_EXECUTION = "true";
    await (await refreshExecutionControl()).updateOne({ _id: "refresh_execution" }, { $set: { enabled: true } });
    const result = await requestDatasetRefresh({ workspaceId, datasetId, trigger: "manual", actorUserId: admin.id });
    expect(result).toMatchObject({ ok: true, queued: true });
    expect(await listQueuedJobs(workspaceId, datasetId)).toHaveLength(1);
    const scheduled = await requestDatasetRefresh({ workspaceId, datasetId, trigger: "schedule" });
    expect(scheduled).toMatchObject({ ok: true, queued: true });
  });

  it("hides a dataset from another workspace with the same not-found result", async () => {
    const owner = await createUser({ email: "owner@example.com", name: "Owner", password: "password123", role: "admin" });
    const other = await createUser({ email: "other@example.com", name: "Other", password: "password123", role: "member" });
    const ownerWs = await ensurePersonalWorkspace(owner.id);
    const otherWs = await ensurePersonalWorkspace(other.id);
    const { datasetId } = await seedDataset(owner.id, ownerWs);
    const missing = await getRefreshPolicies(authFor(other, otherWs), { datasetId: "no-such-dataset" });
    const foreign = await getRefreshPolicies(authFor(other, otherWs), { datasetId });
    expect(missing).toEqual(foreign);
    expect(foreign).toMatchObject({ ok: false, code: "not_found" });
    const writeMissing = await updateDatasetRefreshSettings(authFor(other, otherWs), {
      datasetId: "no-such-dataset",
      autoRefreshOnSourceUpdate: true,
    });
    const writeForeign = await updateDatasetRefreshSettings(authFor(other, otherWs), {
      datasetId,
      autoRefreshOnSourceUpdate: true,
    });
    expect(writeMissing).toEqual(writeForeign);
  });

  it("refuses a write from a viewer and from a person who is not the creator or a manager", async () => {
    const owner = await createUser({ email: "lead@example.com", name: "Lead", password: "password123", role: "admin" });
    const editor = await createUser({ email: "editor@example.com", name: "Editor", password: "password123", role: "member" });
    const viewer = await createUser({ email: "viewer@example.com", name: "Viewer", password: "password123", role: "member" });
    const workspace = await createWorkspace(owner, "Finance");
    const workspaceId = workspace.id;
    await setWorkspaceMember(owner, workspaceId, editor.id, "editor");
    await setWorkspaceMember(owner, workspaceId, viewer.id, "viewer");
    const { datasetId } = await seedDataset(owner.id, workspaceId);
    const editorWrite = await updateDatasetRefreshSettings(
      authFor(editor, workspaceId, { role: "editor", canManage: false, kind: "shared", ownerId: owner.id }),
      { datasetId, autoRefreshOnSourceUpdate: true },
    );
    expect(editorWrite).toMatchObject({ ok: false, code: "forbidden" });
    const viewerWrite = await updateDatasetRefreshSettings(
      authFor(viewer, workspaceId, {
        role: "viewer",
        canManage: false,
        kind: "shared",
        ownerId: owner.id,
        scopes: ["read", "write", "mcp"],
      }),
      { datasetId, autoRefreshOnSourceUpdate: true },
    );
    expect(viewerWrite).toMatchObject({ ok: false, code: "forbidden" });
    expect(
      refreshRoleGate(
        {
          userId: editor.id,
          workspaceId: workspaceId,
          canEdit: true,
          canManage: false,
          scopes: ["read", "write"],
          via: "token",
          refreshRole: "data_analyst",
        },
        "data_management",
      ),
    ).toMatchObject({ ok: false, code: "role_forbidden" });
  });

  it("keeps at most 3 good snapshot versions", async () => {
    const admin = await createUser({ email: "snap@example.com", name: "Admin", password: "password123", role: "admin" });
    const workspaceId = await ensurePersonalWorkspace(admin.id);
    const { datasetId } = await seedDataset(admin.id, workspaceId);
    for (let index = 0; index < 4; index += 1) {
      await writeDatasetSnapshot({
        workspaceId,
        datasetId,
        rows: [{ account_id: `a${index}`, revenue: index }],
      });
    }
    const stored = await (await datasets()).findOne({ _id: datasetId });
    expect(stored?.snapshotIds).toHaveLength(3);
    expect(await readCurrentDatasetRows(workspaceId, datasetId)).toEqual([{ account_id: "a3", revenue: 3 }]);
  });

  it("does not execute a refresh while the switch is off", async () => {
    expect(envAllowsRefreshExecution(undefined)).toBe(false);
    expect(await refreshExecutionAllowed()).toBe(false);
    const admin = await createUser({ email: "switch@example.com", name: "Admin", password: "password123", role: "admin" });
    const workspaceId = await ensurePersonalWorkspace(admin.id);
    const { datasetId } = await seedDataset(admin.id, workspaceId);
    const before = await readCurrentDatasetRows(workspaceId, datasetId);
    const blocked = await executeDatasetRefresh({
      workspaceId,
      datasetId,
      trigger: "manual",
      rows: [{ account_id: "new", revenue: 1 }],
    });
    expect(blocked).toMatchObject({ ok: false, code: "refresh_disabled" });
    expect(await readCurrentDatasetRows(workspaceId, datasetId)).toEqual(before);
    process.env.DASH_REFRESH_EXECUTION = "true";
    await (await refreshExecutionControl()).updateOne({ _id: "refresh_execution" }, { $set: { enabled: true } });
    const ran = await executeDatasetRefresh({
      workspaceId,
      datasetId,
      trigger: "manual",
      rows: [{ account_id: "new", revenue: 1 }],
    });
    expect(ran.ok).toBe(true);
    expect(await readCurrentDatasetRows(workspaceId, datasetId)).toEqual([{ account_id: "new", revenue: 1 }]);
  });

  it("publishes the policy tools with structured errors", async () => {
    const admin = await createUser({ email: "tools@example.com", name: "Admin", password: "password123", role: "admin" });
    const workspaceId = await ensurePersonalWorkspace(admin.id);
    const listed = await mcpHandler.fetch(
      new Request("http://localhost/mcp", {
        method: "POST",
        headers: { "content-type": "application/json", accept: "application/json, text/event-stream" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
      }),
      { authInfo: { token: "test-token", clientId: admin.id, scopes: ["read", "write", "mcp"], extra: { workspaceId } } },
    );
    const text = await listed.text();
    const line = text.split("\n").find((item) => item.startsWith("data:")) ?? text;
    const tools = JSON.parse(line.replace(/^data:\s*/, "")).result.tools as Array<{ name: string; outputSchema?: unknown }>;
    for (const name of ["get_refresh_policies", "update_dataset_refresh_settings"]) {
      const tool = tools.find((item) => item.name === name);
      expect(tool).toBeTruthy();
      expect(tool?.outputSchema).toBeTruthy();
    }
    const response = await mcpHandler.fetch(
      new Request("http://localhost/mcp", {
        method: "POST",
        headers: { "content-type": "application/json", accept: "application/json, text/event-stream" },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: { name: "get_refresh_policies", arguments: { datasetId: "missing" } },
        }),
      }),
      { authInfo: { token: "test-token", clientId: admin.id, scopes: ["read", "mcp"], extra: { workspaceId } } },
    );
    const bodyText = await response.text();
    const data = bodyText.split("\n").find((item) => item.startsWith("data:")) ?? bodyText;
    const result = JSON.parse(data.replace(/^data:\s*/, "")).result as { structuredContent?: { ok: boolean; code?: string } };
    expect(result.structuredContent).toMatchObject({ ok: false, code: "not_found" });
  });
});
