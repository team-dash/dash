import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { MergeSpec, PublicUser } from "@dash/core";
import { createSession, createUser, issueApiToken, revokeApiToken } from "./auth.ts";
import { apiTokens, datasets, refreshJobs } from "./db.ts";
import { destroyAppDatabase, useFreshAppDatabase } from "./test-db.ts";
import { createDataSource, updateDataSource } from "./services/data-sources.ts";
import { importMergedDataset, setDatasetVisibility } from "./services/datasets.ts";
import { createWorkspace, ensurePersonalWorkspace, setWorkspaceMember } from "./services/workspaces.ts";
import { Route as DatasetRefresh } from "../routes/api/datasets.$id.refresh.ts";
import { Route as DatasetApprove } from "../routes/api/datasets.$id.refresh.approve.ts";
import { Route as DatasetCancel } from "../routes/api/datasets.$id.refresh.cancel.ts";
import { Route as RefreshJob } from "../routes/api/refresh-jobs.$id.ts";
import { Route as RefreshJobCancel } from "../routes/api/refresh-jobs.$id.cancel.ts";
import { Route as DatasetItem } from "../routes/api/datasets.$id.ts";
import { Route as DatasetRows } from "../routes/api/datasets.$id.rows.ts";
import { Route as McpRoute } from "../routes/mcp.ts";

type Handler = (input: { request: Request; params: { id: string } }) => Promise<Response>;
type RouteHandlers = { options: { server?: { handlers?: unknown } } };

async function call(
  route: RouteHandlers,
  method: string,
  options: {
    id?: string;
    session?: string;
    token?: string;
    workspaceId?: string;
    body?: unknown;
    origin?: string | null;
  } = {},
) {
  const headers = new Headers();
  if (options.session) headers.set("cookie", `dash_session=${encodeURIComponent(options.session)}`);
  if (options.token) headers.set("authorization", `Bearer ${options.token}`);
  if (options.workspaceId) headers.set("x-dash-workspace-id", options.workspaceId);
  if (options.body !== undefined) headers.set("content-type", "application/json");
  if (options.session && method !== "GET" && options.origin !== null) {
    headers.set("origin", options.origin ?? "http://localhost");
  }
  const request = new Request(`http://localhost/api/refresh`, {
    method,
    headers,
    body: options.body === undefined ? undefined : JSON.stringify(options.body),
  });
  const handlers = route.options.server!.handlers as Record<string, Handler>;
  return handlers[method]!({ request, params: { id: options.id ?? "" } });
}

function mergeSpec(leftId: string, rightId: string): MergeSpec {
  return {
    sourceA: { dataSourceId: leftId, resource: "customers" },
    sourceB: { dataSourceId: rightId, resource: "orders" },
    joinType: "inner",
    keys: [{ left: "id", right: "id" }],
    columns: [{ output: "id", source: "a", column: "id" }],
    filters: [],
    dedupe: "all",
    keyCoercion: "strict",
    outputSchema: [{ name: "id", type: "text", nullable: false }],
  };
}

function payload(leftId: string, rightId: string) {
  const spec = mergeSpec(leftId, rightId);
  return {
    name: "Customers",
    spec,
    schema: spec.outputSchema,
    rows: [{ id: "a1" }],
  };
}

async function errorBody(response: Response) {
  return (await response.json()) as { error: { code: string; message: string } };
}

describe("REST refresh authorization", () => {
  let admin: PublicUser;
  let workspaceId: string;
  let session: string;
  let leftId: string;
  let rightId: string;

  beforeEach(async () => {
    await useFreshAppDatabase();
    admin = await createUser({
      email: "ada@example.com",
      name: "Ada",
      password: "password123",
      role: "admin",
    });
    workspaceId = await ensurePersonalWorkspace(admin.id);
    session = await createSession(admin.id);
    leftId = (
      await createDataSource({
        name: "Left",
        description: "",
        config: { kind: "postgres", host: "127.0.0.1", database: "left", user: "analyst" },
        createdBy: admin.id,
      })
    ).id;
    rightId = (
      await createDataSource({
        name: "Right",
        description: "",
        config: { kind: "postgres", host: "127.0.0.1", database: "right", user: "analyst" },
        createdBy: admin.id,
      })
    ).id;
  });

  afterEach(async () => {
    await destroyAppDatabase();
  });

  async function approvedDataset() {
    return importMergedDataset({
      workspaceId,
      createdBy: admin.id,
      origin: "https://dash.example.com",
      payload: payload(leftId, rightId),
      access: { workspaceId, includeUnowned: false },
      approval: { userId: admin.id },
    });
  }

  async function importedDataset() {
    return importMergedDataset({
      workspaceId,
      createdBy: admin.id,
      origin: "https://dash.example.com",
      payload: payload(leftId, rightId),
      access: { workspaceId, includeUnowned: false },
    });
  }

  it("blocks a viewer on REST refresh, status, and cancel", async () => {
    const shared = await createWorkspace(admin, "Finance");
    const viewer = await createUser({ email: "vi@example.com", name: "Vi", password: "password123", role: "member" });
    await setWorkspaceMember(admin, shared.id, viewer.id, "viewer");
    const left = await createDataSource({
      name: "Left",
      description: "",
      config: { kind: "postgres", host: "127.0.0.1", database: "left", user: "analyst" },
      createdBy: admin.id,
      workspaceId: shared.id,
    });
    const right = await createDataSource({
      name: "Right",
      description: "",
      config: { kind: "postgres", host: "127.0.0.1", database: "right", user: "analyst" },
      createdBy: admin.id,
      workspaceId: shared.id,
    });
    const dataset = await importMergedDataset({
      workspaceId: shared.id,
      createdBy: admin.id,
      origin: "https://dash.example.com",
      payload: payload(left.id, right.id),
      access: { workspaceId: shared.id, includeUnowned: false },
      approval: { userId: admin.id },
    });
    const viewerSession = await createSession(viewer.id);
    expect((await call(DatasetRefresh, "POST", { id: dataset.id, session: viewerSession, workspaceId: shared.id })).status).toBe(403);
    expect((await call(DatasetRefresh, "GET", { id: dataset.id, session: viewerSession, workspaceId: shared.id })).status).toBe(403);
    expect((await call(DatasetCancel, "POST", { id: dataset.id, session: viewerSession, workspaceId: shared.id })).status).toBe(403);
  });

  it("blocks a cross-workspace recipient on REST", async () => {
    const finance = await createWorkspace(admin, "Finance");
    const bea = await createUser({ email: "bea@example.com", name: "Bea", password: "password123", role: "member" });
    const left = await createDataSource({
      name: "Left",
      description: "",
      config: { kind: "postgres", host: "127.0.0.1", database: "left", user: "analyst" },
      createdBy: admin.id,
      workspaceId: finance.id,
    });
    const right = await createDataSource({
      name: "Right",
      description: "",
      config: { kind: "postgres", host: "127.0.0.1", database: "right", user: "analyst" },
      createdBy: admin.id,
      workspaceId: finance.id,
    });
    const dataset = await importMergedDataset({
      workspaceId: finance.id,
      createdBy: admin.id,
      origin: "https://dash.example.com",
      payload: payload(left.id, right.id),
      access: { workspaceId: finance.id, includeUnowned: false },
      approval: { userId: admin.id },
    });
    await setDatasetVisibility(
      { userId: admin.id, workspaceId: finance.id, canEdit: true, canManage: true },
      dataset.id,
      { kind: "organization", userIds: [] },
    );
    const beaSession = await createSession(bea.id);
    const beaWorkspace = await ensurePersonalWorkspace(bea.id);
    const refresh = await call(DatasetRefresh, "POST", { id: dataset.id, session: beaSession, workspaceId: beaWorkspace });
    expect(refresh.status).toBe(404);
    expect(await errorBody(refresh)).toEqual({ error: { code: "not_found", message: "Dataset not found" } });
  });

  it("blocks a revoked REST token", async () => {
    const dataset = await approvedDataset();
    const issued = await issueApiToken({
      userId: admin.id,
      workspaceId,
      name: "script",
      scopes: ["read", "write"],
      expiresAt: null,
    });
    await revokeApiToken(admin.id, issued.record.id);
    const response = await call(DatasetRefresh, "POST", { id: dataset.id, token: issued.token, workspaceId });
    expect(response.status).toBe(401);
  });

  it("keeps an imported REST spec static until approval", async () => {
    const dataset = await importedDataset();
    const stored = await (await datasets()).findOne({ _id: dataset.id });
    expect(stored?.refresh?.mode).toBe("static");
    const blocked = await call(DatasetRefresh, "POST", { id: dataset.id, session, workspaceId });
    expect(blocked.status).toBe(403);
    expect((await errorBody(blocked)).error.code).toBe("refresh_approval_required");
    const approved = await call(DatasetApprove, "POST", {
      id: dataset.id,
      session,
      workspaceId,
      body: { confirmed: true },
    });
    expect(approved.status).toBe(200);
    const after = await call(DatasetRefresh, "POST", { id: dataset.id, session, workspaceId });
    expect((await errorBody(after)).error.code).toBe("refresh_disabled");
  });

  it("returns the same REST response for a missing id and an inaccessible id", async () => {
    const dataset = await approvedDataset();
    const missingDataset = await call(DatasetRefresh, "GET", { id: "missing-dataset", session, workspaceId });
    const other = await createUser({ email: "cy@example.com", name: "Cy", password: "password123", role: "member" });
    const otherSession = await createSession(other.id);
    const hidden = await call(DatasetRefresh, "GET", {
      id: dataset.id,
      session: otherSession,
      workspaceId: await ensurePersonalWorkspace(other.id),
    });
    expect(missingDataset.status).toBe(404);
    expect(hidden.status).toBe(404);
    expect(await missingDataset.json()).toEqual(await hidden.json());

    await (await refreshJobs()).insertOne({
      _id: "job-owned",
      datasetId: dataset.id,
      workspaceId,
      createdBy: admin.id,
      status: "queued",
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    });
    const missingJob = await call(RefreshJob, "GET", { id: "guessed-job", session, workspaceId });
    const foreignJob = await call(RefreshJob, "GET", {
      id: "job-owned",
      session: otherSession,
      workspaceId: await ensurePersonalWorkspace(other.id),
    });
    expect(missingJob.status).toBe(404);
    expect(foreignJob.status).toBe(404);
    expect(await missingJob.json()).toEqual(await foreignJob.json());
    const cancelMissing = await call(RefreshJobCancel, "POST", { id: "guessed-job", session, workspaceId });
    const cancelForeign = await call(RefreshJobCancel, "POST", {
      id: "job-owned",
      session: otherSession,
      workspaceId: await ensurePersonalWorkspace(other.id),
    });
    expect(await cancelMissing.json()).toEqual(await cancelForeign.json());
  });

  it("pauses REST refresh after a source or audience change", async () => {
    const dataset = await approvedDataset();
    await updateDataSource({ workspaceId, includeUnowned: false }, leftId, { description: "changed" });
    const sourcePause = await call(DatasetRefresh, "POST", { id: dataset.id, session, workspaceId });
    expect((await errorBody(sourcePause)).error.code).toBe("refresh_reapproval_required");

    const again = await approvedDataset();
    await setDatasetVisibility(
      { userId: admin.id, workspaceId, canEdit: true, canManage: true },
      again.id,
      { kind: "organization", userIds: [] },
    );
    const audiencePause = await call(DatasetRefresh, "POST", { id: again.id, session, workspaceId });
    expect((await errorBody(audiencePause)).error.code).toBe("refresh_reapproval_required");
  });

  it("does not persist the REST access token", async () => {
    const dataset = await approvedDataset();
    const issued = await issueApiToken({
      userId: admin.id,
      workspaceId,
      name: "script",
      scopes: ["read", "write"],
      expiresAt: null,
    });
    await call(DatasetRefresh, "POST", { id: dataset.id, token: issued.token, workspaceId });
    const stored = JSON.stringify({
      datasets: await (await datasets()).find({}).toArray(),
      jobs: await (await refreshJobs()).find({}).toArray(),
      tokens: await (await apiTokens()).find({}).toArray(),
    });
    expect(stored.includes(issued.token)).toBe(false);
  });

  it("authorizes an approved REST recipe and still returns refresh_disabled", async () => {
    const dataset = await approvedDataset();
    const stored = await (await datasets()).findOne({ _id: dataset.id });
    expect(stored?.refresh).toMatchObject({
      mode: "approved",
      ownerWorkspaceId: workspaceId,
      approvingUserId: admin.id,
      audienceRevision: 1,
    });
    expect(stored?.refresh?.recipe).toBeTruthy();
    expect(stored?.refresh?.schema.length).toBeGreaterThan(0);
    expect(stored?.refresh?.sourceRevisions.length).toBe(2);
    const response = await call(DatasetRefresh, "POST", { id: dataset.id, session, workspaceId });
    expect(response.status).toBe(403);
    expect((await errorBody(response)).error.code).toBe("refresh_disabled");
  });

  it("rejects a REST browser mutation with a bad origin", async () => {
    const dataset = await approvedDataset();
    const response = await call(DatasetRefresh, "POST", {
      id: dataset.id,
      session,
      workspaceId,
      origin: "https://evil.example",
    });
    expect(response.status).toBe(403);
    expect((await errorBody(response)).error.code).toBe("csrf_rejected");
  });

  it("rechecks REST visibility on read, page, and hides a guessed dataset id", async () => {
    const dataset = await approvedDataset();
    const other = await createUser({ email: "dee@example.com", name: "Dee", password: "password123", role: "member" });
    const otherSession = await createSession(other.id);
    const otherWorkspace = await ensurePersonalWorkspace(other.id);
    const missing = await call(DatasetItem, "GET", { id: "no-such", session, workspaceId });
    const hidden = await call(DatasetItem, "GET", { id: dataset.id, session: otherSession, workspaceId: otherWorkspace });
    expect(missing.status).toBe(404);
    expect(hidden.status).toBe(404);
    expect(await missing.json()).toEqual(await hidden.json());
    const page = await call(DatasetRows, "GET", { id: dataset.id, session: otherSession, workspaceId: otherWorkspace });
    expect(page.status).toBe(404);
  });

  it("blocks refresh for a dataset marked sensitive", async () => {
    const dataset = await approvedDataset();
    await (await datasets()).updateOne({ _id: dataset.id }, { $set: { "refresh.sensitive": true } });
    const response = await call(DatasetRefresh, "POST", { id: dataset.id, session, workspaceId });
    expect((await errorBody(response)).error.code).toBe("refresh_sensitive");
  });
});

describe("MCP route token checks", () => {
  it("rejects a revoked MCP token before a refresh tool runs", async () => {
    await useFreshAppDatabase();
    const admin = await createUser({
      email: "mcp-admin@example.com",
      name: "Ada",
      password: "password123",
      role: "admin",
    });
    const workspaceId = await ensurePersonalWorkspace(admin.id);
    const issued = await issueApiToken({
      userId: admin.id,
      workspaceId,
      name: "agent",
      scopes: ["read", "write", "mcp"],
      expiresAt: null,
    });
    await revokeApiToken(admin.id, issued.record.id);
    const handlers = (McpRoute as unknown as RouteHandlers).options.server!.handlers as Record<
      string,
      (input: { request: Request }) => Promise<Response>
    >;
    const response = await handlers.POST!({
      request: new Request("http://localhost/mcp", {
        method: "POST",
        headers: {
          authorization: `Bearer ${issued.token}`,
          "content-type": "application/json",
          accept: "application/json, text/event-stream",
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: { name: "refresh_dataset", arguments: { datasetId: "guessed" } },
        }),
      }),
    });
    expect(response.status).toBe(401);
    await destroyAppDatabase();
  });
});
