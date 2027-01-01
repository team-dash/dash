import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createSession, issueApiToken } from "../auth.ts";
import { issueAgentCredential, revokeAgentCredential } from "../agent-credentials.ts";
import { datasets, refreshAudit, refreshExecutionControl, refreshJobsV2, schemaSnapshots } from "../db.ts";
import { createDataSource } from "../services/data-sources.ts";
import { importMergedDataset } from "../services/datasets.ts";
import { createWorkspace, ensurePersonalWorkspace, setWorkspaceMember } from "../services/workspaces.ts";
import { destroyAppDatabase } from "../test-db.ts";
import { createUser, inTestOrganization, useFreshOrganization } from "../test-organization.ts";
import type { WorkspaceAuthContext } from "../http.ts";
import { setRefreshSchedule, triggerDatasetRefresh } from "./actions.ts";
import { getRefreshPage } from "./page.ts";
import { Route as Page } from "../../routes/api/refresh.page.ts";
import { Route as Trigger } from "../../routes/api/refresh.trigger-dataset.ts";
import { Route as TriggerSource } from "../../routes/api/refresh.trigger-source.ts";
import { Route as Schedule } from "../../routes/api/refresh.schedule.ts";
import { Route as Settings } from "../../routes/api/refresh.dataset-settings.ts";

inTestOrganization();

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

async function seed(userId: string, workspaceId: string, name = "Joined") {
  const left = await createDataSource({
    name: `${name} left`,
    description: "",
    config: { kind: "postgres", host: "127.0.0.1", database: "dash", user: "dash" },
    createdBy: userId,
    workspaceId,
  });
  const right = await createDataSource({
    name: `${name} right`,
    description: "",
    config: { kind: "postgres", host: "127.0.0.1", database: "dash", user: "dash" },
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

describe("refresh page", () => {
  beforeEach(async () => {
    await useFreshOrganization();
    delete process.env.DASH_REFRESH_EXECUTION;
  });
  afterEach(async () => {
    delete process.env.DASH_REFRESH_EXECUTION;
    await destroyAppDatabase();
  });

  it("returns workspace rows, hides another workspace, and paginates audit", async () => {
    const owner = await createUser({ email: "page-owner@example.com", name: "Owner", password: "password123", role: "admin" });
    const other = await createUser({ email: "page-other@example.com", name: "Other", password: "password123", role: "member" });
    const ownerWs = await ensurePersonalWorkspace(owner.id);
    const otherWs = await ensurePersonalWorkspace(other.id);
    const owned = await seed(owner.id, ownerWs, "Owned");
    await seed(other.id, otherWs, "Other");
    await setRefreshSchedule(authFor(owner, ownerWs), { datasetId: owned.datasetId, kind: "hourly", minute: 5, timezone: "UTC" });
    await (await schemaSnapshots()).deleteMany({ workspaceId: ownerWs, datasetId: owned.datasetId });
    await (await schemaSnapshots()).insertMany([
      {
        _id: "snap-1",
        workspaceId: ownerWs,
        subjectKind: "dataset",
        datasetId: owned.datasetId,
        schemaHash: "aaa",
        sampleBased: false,
        truncated: false,
        canonical: "a",
        createdAt: "2026-01-01T00:00:00.000Z",
        expireAt: new Date("2027-01-01T00:00:00.000Z"),
      },
      {
        _id: "snap-2",
        workspaceId: ownerWs,
        subjectKind: "dataset",
        datasetId: owned.datasetId,
        schemaHash: "bbb",
        sampleBased: false,
        truncated: false,
        canonical: "b",
        createdAt: "2026-01-02T00:00:00.000Z",
        expireAt: new Date("2027-01-01T00:00:00.000Z"),
      },
    ]);
    const issued = await issueAgentCredential({
      userId: owner.id,
      workspaceId: ownerWs,
      name: "Agent",
      scopes: ["read", "write", "mcp"],
      role: "data_management",
      expiresAt: null,
    });
    await revokeAgentCredential(owner.id, issued.record.id);
    await (await refreshAudit()).insertMany(
      Array.from({ length: 3 }, (_, index) => ({
        _id: `audit-${index}`,
        workspaceId: ownerWs,
        actorUserId: owner.id,
        credentialId: null,
        action: "set_refresh_schedule",
        targetKind: "dataset",
        targetId: owned.datasetId,
        result: "ok",
        code: null,
        createdAt: `2026-01-0${index + 1}T00:00:00.000Z`,
        expireAt: new Date("2099-01-01T00:00:00.000Z"),
      })),
    );
    const page = await getRefreshPage(authFor(owner, ownerWs), { auditPage: 1, auditPageSize: 2 });
    expect(page.ok).toBe(true);
    if (!page.ok) return;
    expect(page.executionAllowed).toBe(false);
    expect(page.canWrite).toBe(true);
    expect(page.datasets.map((row) => row.id)).toEqual([owned.datasetId]);
    expect(page.datasets[0]?.schedule).toMatchObject({ kind: "hourly", timezone: "UTC" });
    expect(page.datasets[0]?.schema).toMatchObject({ schemaHash: "bbb", previousHash: "aaa", changed: true });
    expect(page.datasets[0]?.dependents.datasets).toEqual([]);
    expect(page.sources.some((row) => row.id === owned.sourceId)).toBe(true);
    expect(page.sources.find((row) => row.id === owned.sourceId)?.dependents.datasets[0]?.id).toBe(owned.datasetId);
    expect(page.credentials[0]).toMatchObject({ id: issued.record.id, state: "revoked", role: "data_management" });
    expect(JSON.stringify(page.credentials)).not.toMatch(/secret|hash|prefix|tokenHash/i);
    expect(page.audit.total).toBeGreaterThanOrEqual(3);
    expect(page.audit.rows).toHaveLength(2);
    const foreign = await getRefreshPage(authFor(other, otherWs));
    expect(foreign.ok).toBe(true);
    if (foreign.ok) {
      expect(foreign.datasets.some((row) => row.id === owned.datasetId)).toBe(false);
      expect(foreign.credentials).toEqual([]);
    }
  });

  it("marks a viewer and a Data Analyst as read-only", async () => {
    const owner = await createUser({ email: "page-role@example.com", name: "Owner", password: "password123", role: "admin" });
    const viewerUser = await createUser({ email: "page-viewer@example.com", name: "Viewer", password: "password123", role: "member" });
    const workspace = await createWorkspace(owner, "Page roles");
    await setWorkspaceMember(owner, workspace.id, viewerUser.id, "viewer");
    const seeded = await seed(owner.id, workspace.id);
    const viewer = await getRefreshPage(
      authFor(viewerUser, workspace.id, {
        workspace: {
          id: workspace.id,
          name: workspace.name,
          kind: "shared",
          ownerId: owner.id,
          role: "viewer",
          canManage: false,
          createdAt: workspace.createdAt,
        },
      }),
    );
    expect(viewer.ok).toBe(true);
    if (viewer.ok) {
      expect(viewer.canWrite).toBe(false);
      expect(viewer.datasets[0]?.canEdit).toBe(false);
      expect(viewer.sources[0]?.canEdit).toBe(false);
    }
    const analyst = await getRefreshPage(
      authFor(owner, workspace.id, { via: "token", refreshRole: "data_analyst", scopes: ["read", "write", "mcp"] }),
    );
    expect(analyst.ok).toBe(true);
    if (analyst.ok) expect(analyst.canWrite).toBe(false);
    const ownerPage = await getRefreshPage(authFor(owner, workspace.id));
    expect(ownerPage.ok).toBe(true);
    if (ownerPage.ok) expect(ownerPage.datasets.find((row) => row.id === seeded.datasetId)?.canEdit).toBe(true);
  });

  it("keeps the switch off in the page payload and refuses a viewer write", async () => {
    const owner = await createUser({ email: "page-switch@example.com", name: "Owner", password: "password123", role: "admin" });
    const viewerUser = await createUser({ email: "page-switch-viewer@example.com", name: "Viewer", password: "password123", role: "member" });
    const workspace = await createWorkspace(owner, "Page switch");
    await setWorkspaceMember(owner, workspace.id, viewerUser.id, "viewer");
    const seeded = await seed(owner.id, workspace.id);
    const session = await createSession(owner.id);
    const viewerSession = await createSession(viewerUser.id);
    const pageHandlers = Page.options.server!.handlers as { GET: (input: { request: Request }) => Promise<Response> };
    const triggerHandlers = Trigger.options.server!.handlers as { POST: (input: { request: Request }) => Promise<Response> };
    const denied = await pageHandlers.GET({ request: new Request("http://localhost/api/refresh/page") });
    expect(denied.status).toBe(401);
    const listed = await pageHandlers.GET({
      request: new Request("http://localhost/api/refresh/page", {
        headers: { cookie: `dash_session=${session}`, "x-dash-workspace-id": workspace.id },
      }),
    });
    expect(listed.status).toBe(200);
    expect(await listed.json()).toMatchObject({ ok: true, executionAllowed: false, canWrite: true });
    const trigger = await triggerHandlers.POST({
      request: new Request("http://localhost/api/refresh/trigger-dataset", {
        method: "POST",
        headers: {
          cookie: `dash_session=${session}`,
          "x-dash-workspace-id": workspace.id,
          "content-type": "application/json",
        },
        body: JSON.stringify({ datasetId: seeded.datasetId }),
      }),
    });
    expect(trigger.status).toBe(400);
    expect(await trigger.json()).toMatchObject({ ok: false, code: "refresh_disabled" });
    const viewerWrite = await triggerHandlers.POST({
      request: new Request("http://localhost/api/refresh/trigger-dataset", {
        method: "POST",
        headers: {
          cookie: `dash_session=${viewerSession}`,
          "x-dash-workspace-id": workspace.id,
          "content-type": "application/json",
        },
        body: JSON.stringify({ datasetId: seeded.datasetId }),
      }),
    });
    expect(viewerWrite.status).toBe(403);
    expect(await viewerWrite.json()).toMatchObject({ ok: false, code: "forbidden" });
    const analyst = await issueApiToken({
      userId: owner.id,
      workspaceId: workspace.id,
      name: "Analyst",
      scopes: ["read", "write", "mcp"],
      expiresAt: null,
      refreshRole: "data_analyst",
    });
    const analystWrite = await triggerHandlers.POST({
      request: new Request("http://localhost/api/refresh/trigger-dataset", {
        method: "POST",
        headers: { authorization: `Bearer ${analyst.token}`, "content-type": "application/json" },
        body: JSON.stringify({ datasetId: seeded.datasetId }),
      }),
    });
    expect(analystWrite.status).toBe(403);
    expect(await analystWrite.json()).toMatchObject({ ok: false, code: "role_forbidden" });
    const other = await createUser({ email: "page-foreign@example.com", name: "Other", password: "password123", role: "member" });
    const otherSession = await createSession(other.id);
    const foreign = await pageHandlers.GET({
      request: new Request("http://localhost/api/refresh/page", {
        headers: { cookie: `dash_session=${otherSession}`, "x-dash-workspace-id": workspace.id },
      }),
    });
    expect(foreign.status).toBe(404);
    process.env.DASH_REFRESH_EXECUTION = "true";
    await (await refreshExecutionControl()).updateOne({ _id: "refresh_execution" }, { $set: { enabled: true } });
    const on = await getRefreshPage(authFor(owner, workspace.id));
    expect(on.ok).toBe(true);
    if (on.ok) expect(on.executionAllowed).toBe(true);
    const queued = await triggerDatasetRefresh(authFor(owner, workspace.id), seeded.datasetId);
    expect(queued.ok).toBe(true);
  });

  it("hides another workspace job and a dataset the caller cannot see", async () => {
    const owner = await createUser({ email: "page-hide@example.com", name: "Owner", password: "password123", role: "admin" });
    const editor = await createUser({ email: "page-editor@example.com", name: "Editor", password: "password123", role: "member" });
    const other = await createUser({ email: "page-hide-other@example.com", name: "Other", password: "password123", role: "member" });
    const workspace = await createWorkspace(owner, "Page hide");
    await setWorkspaceMember(owner, workspace.id, editor.id, "editor");
    const otherWs = await ensurePersonalWorkspace(other.id);
    const seeded = await seed(owner.id, workspace.id, "Private");
    await seed(other.id, otherWs, "Foreign");
    await (await datasets()).updateOne(
      { _id: seeded.datasetId },
      { $set: { visibility: { kind: "people", userIds: [] } } },
    );
    await (await refreshJobsV2()).insertOne({
      _id: "foreign-job",
      workspaceId: otherWs,
      datasetId: seeded.datasetId,
      sourceId: seeded.sourceId,
      widgetId: null,
      kind: "refresh_dataset",
      status: "failed",
      idempotencyKey: "foreign-job",
      leaseOwner: null,
      leaseUntil: null,
      attempt: 1,
      nextAttemptAt: "2026-01-01T00:00:00.000Z",
      trigger: "manual",
      actorUserId: other.id,
      credentialId: null,
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
      finishedAt: "2026-01-01T00:00:00.000Z",
      errorCode: "refresh_failed",
    });
    await issueAgentCredential({
      userId: other.id,
      workspaceId: otherWs,
      name: "Other agent",
      scopes: ["read", "mcp"],
      role: "data_analyst",
      expiresAt: null,
    });
    const editorPage = await getRefreshPage(
      authFor(editor, workspace.id, {
        workspace: {
          id: workspace.id,
          name: workspace.name,
          kind: "shared",
          ownerId: owner.id,
          role: "editor",
          canManage: false,
          createdAt: workspace.createdAt,
        },
      }),
    );
    expect(editorPage.ok).toBe(true);
    if (!editorPage.ok) return;
    expect(editorPage.datasets.some((row) => row.id === seeded.datasetId)).toBe(false);
    expect(editorPage.sources.flatMap((row) => row.dependents.datasets.map((item) => item.id))).not.toContain(seeded.datasetId);
    expect(JSON.stringify(editorPage)).not.toContain("foreign-job");
    expect(editorPage.credentials).toEqual([]);
    const ownerPage = await getRefreshPage(authFor(owner, workspace.id));
    expect(ownerPage.ok).toBe(true);
    if (ownerPage.ok) expect(ownerPage.datasets[0]?.job?.id).not.toBe("foreign-job");
  });

  it("refuses crafted writes from a viewer and an editor who did not create the dataset", async () => {
    const owner = await createUser({ email: "page-write@example.com", name: "Owner", password: "password123", role: "admin" });
    const viewerUser = await createUser({ email: "page-write-viewer@example.com", name: "Viewer", password: "password123", role: "member" });
    const editor = await createUser({ email: "page-write-editor@example.com", name: "Editor", password: "password123", role: "member" });
    const workspace = await createWorkspace(owner, "Page writes");
    await setWorkspaceMember(owner, workspace.id, viewerUser.id, "viewer");
    await setWorkspaceMember(owner, workspace.id, editor.id, "editor");
    const seeded = await seed(owner.id, workspace.id);
    const viewerSession = await createSession(viewerUser.id);
    const editorSession = await createSession(editor.id);
    const schedule = Schedule.options.server!.handlers as { POST: (input: { request: Request }) => Promise<Response> };
    const settings = Settings.options.server!.handlers as { POST: (input: { request: Request }) => Promise<Response> };
    const source = TriggerSource.options.server!.handlers as { POST: (input: { request: Request }) => Promise<Response> };
    const trigger = Trigger.options.server!.handlers as { POST: (input: { request: Request }) => Promise<Response> };
    const viewerHeaders = {
      cookie: `dash_session=${viewerSession}`,
      "x-dash-workspace-id": workspace.id,
      "content-type": "application/json",
    };
    const viewerSchedule = await schedule.POST({
      request: new Request("http://localhost/api/refresh/schedule", {
        method: "POST",
        headers: viewerHeaders,
        body: JSON.stringify({ datasetId: seeded.datasetId, kind: "manual" }),
      }),
    });
    expect(viewerSchedule.status).toBe(403);
    expect(await viewerSchedule.json()).toMatchObject({ ok: false, code: "forbidden" });
    const viewerSettings = await settings.POST({
      request: new Request("http://localhost/api/refresh/dataset-settings", {
        method: "POST",
        headers: viewerHeaders,
        body: JSON.stringify({ datasetId: seeded.datasetId, autoRefreshOnSourceUpdate: true }),
      }),
    });
    expect(viewerSettings.status).toBe(403);
    const viewerSource = await source.POST({
      request: new Request("http://localhost/api/refresh/trigger-source", {
        method: "POST",
        headers: viewerHeaders,
        body: JSON.stringify({ dataSourceId: seeded.sourceId }),
      }),
    });
    expect(viewerSource.status).toBe(403);
    const editorTrigger = await trigger.POST({
      request: new Request("http://localhost/api/refresh/trigger-dataset", {
        method: "POST",
        headers: {
          cookie: `dash_session=${editorSession}`,
          "x-dash-workspace-id": workspace.id,
          "content-type": "application/json",
        },
        body: JSON.stringify({ datasetId: seeded.datasetId }),
      }),
    });
    expect(editorTrigger.status).toBe(403);
    expect(await editorTrigger.json()).toMatchObject({ ok: false, code: "forbidden" });
    const pageHandlers = Page.options.server!.handlers as { GET: (input: { request: Request }) => Promise<Response> };
    const ownerSession = await createSession(owner.id);
    const clamped = await pageHandlers.GET({
      request: new Request("http://localhost/api/refresh/page?auditPage=0&auditPageSize=1000", {
        headers: { cookie: `dash_session=${ownerSession}`, "x-dash-workspace-id": workspace.id },
      }),
    });
    expect(clamped.status).toBe(200);
    expect(await clamped.json()).toMatchObject({ ok: true, audit: { page: 1, pageSize: 100 } });
  });
});
