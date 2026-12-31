import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createSession, issueApiToken } from "../auth.ts";
import { apiTokens, refreshAudit } from "../db.ts";
import { issueAgentCredential, revokeAgentCredential } from "../agent-credentials.ts";
import { createDataSource } from "../services/data-sources.ts";
import { importMergedDataset } from "../services/datasets.ts";
import { ensurePersonalWorkspace } from "../services/workspaces.ts";
import { destroyAppDatabase } from "../test-db.ts";
import { createUser, inTestOrganization, useFreshOrganization } from "../test-organization.ts";
import { mcpHandler } from "../mcp.ts";
import { Route as TriggerDataset } from "../../routes/api/refresh.trigger-dataset.ts";
import { Route as TriggerSource } from "../../routes/api/refresh.trigger-source.ts";
import { Route as Schedule } from "../../routes/api/refresh.schedule.ts";
import { Route as Datasets } from "../../routes/api/refresh.datasets.ts";
import { Route as Tokens } from "../../routes/api/tokens.index.ts";
import { Route as AgentCredentials } from "../../routes/api/agent-credentials.ts";
import { Route as Authorize } from "../../routes/api/oauth.authorize.ts";
import type { WorkspaceAuthContext } from "../http.ts";
import { refreshExecutionControl } from "../db.ts";
import { updateDatasetRefreshSettings } from "./policies.ts";
import { setRefreshSchedule, triggerDatasetRefresh, triggerSourceRefresh } from "./actions.ts";
import { cronMeetsMinimumInterval } from "./schedule.ts";

inTestOrganization();

type Handler = (input: { request: Request; params: Record<string, string> }) => Promise<Response>;
type RouteHandlers = { options: { server?: { handlers?: unknown } } };

async function call(route: RouteHandlers, method: string, request: Request) {
  const handlers = route.options.server!.handlers as Record<string, Handler>;
  return handlers[method]!({ request, params: {} });
}

function authFor(
  user: { id: string; email: string; name: string; role: "admin" | "member"; createdAt: string },
  workspaceId: string,
  patch: Partial<WorkspaceAuthContext> = {},
): WorkspaceAuthContext {
  return {
    user,
    scopes: ["read", "write", "mcp"],
    via: "token",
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

async function callTool(userId: string, workspaceId: string, name: string, args: unknown, extra: Record<string, unknown> = {}) {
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
        extra: { workspaceId, via: "token", ...extra },
      },
    },
  );
  const text = await response.text();
  const line = text.split("\n").find((item) => item.startsWith("data:")) ?? text;
  return JSON.parse(line.replace(/^data:\s*/, "")).result as {
    structuredContent?: { ok: boolean; code?: string };
    content: Array<{ text: string }>;
  };
}

async function seed(userId: string, workspaceId: string) {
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
    access: { workspaceId, includeUnowned: false },
    payload: {
      name: "Revenue and tickets",
      description: "",
      prompt: null,
      spec: {
        sourceA: { dataSourceId: left.id, resource: "mart_revenue" },
        sourceB: { dataSourceId: right.id, resource: "tickets" },
        joinType: "inner",
        keys: [{ left: "account_id", right: "account_id" }],
        columns: [{ output: "account_id", source: "a", column: "account_id" }],
        filters: [],
        dedupe: "all",
        keyCoercion: "strict",
        outputSchema: [{ name: "account_id", type: "text", nullable: false }],
      },
      schema: [{ name: "account_id", type: "text", nullable: false }],
      rows: [{ account_id: "a1" }],
      rowCount: 1,
      truncated: false,
    },
  });
  return { datasetId: summary.id, sourceId: left.id };
}

describe("agent roles", () => {
  beforeEach(async () => {
    await useFreshOrganization();
  });
  afterEach(async () => {
    delete process.env.DASH_REFRESH_EXECUTION;
    await destroyAppDatabase();
  });

  it("lets Data Analyst read and refuses management tools on MCP and REST", async () => {
    const admin = await createUser({ email: "analyst@example.com", name: "Admin", password: "password123", role: "admin" });
    const workspaceId = await ensurePersonalWorkspace(admin.id);
    const { datasetId, sourceId } = await seed(admin.id, workspaceId);
    const analyst = authFor(admin, workspaceId, { refreshRole: "data_analyst" });
    const listed = await callTool(admin.id, workspaceId, "list_datasets", {}, { refreshRole: "data_analyst" });
    expect(listed.structuredContent?.ok ?? JSON.parse(listed.content[0]!.text).ok).toBe(true);
    const denied = await callTool(admin.id, workspaceId, "trigger_dataset_refresh", { datasetId }, { refreshRole: "data_analyst" });
    expect(denied.structuredContent ?? JSON.parse(denied.content[0]!.text)).toMatchObject({ ok: false, code: "role_forbidden" });
    const rest = await call(
      TriggerDataset,
      "POST",
      new Request("http://localhost/api/refresh/trigger-dataset", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${(await issueApiToken({ userId: admin.id, workspaceId, name: "A", scopes: ["read", "write", "mcp"], expiresAt: null, refreshRole: "data_analyst" })).token}`,
        },
        body: JSON.stringify({ datasetId }),
      }),
    );
    expect(rest.status).toBe(403);
    expect(await rest.json()).toMatchObject({ ok: false, code: "role_forbidden" });
    expect(await triggerSourceRefresh(analyst, sourceId)).toMatchObject({ ok: false, code: "role_forbidden" });
    expect(await refreshAudit().then((c) => c.countDocuments({ code: "role_forbidden" }))).toBeGreaterThan(0);
  });

  it("lets Data Management trigger a dataset and keeps the source fan-out on the auto flag", async () => {
    const admin = await createUser({ email: "manage@example.com", name: "Admin", password: "password123", role: "admin" });
    const workspaceId = await ensurePersonalWorkspace(admin.id);
    const { datasetId, sourceId } = await seed(admin.id, workspaceId);
    const manager = authFor(admin, workspaceId, { via: "session", refreshRole: "data_management" });
    process.env.DASH_REFRESH_EXECUTION = "true";
    await (await refreshExecutionControl()).updateOne({ _id: "refresh_execution" }, { $set: { enabled: true } });
    const triggered = await triggerDatasetRefresh(manager, datasetId);
    expect(triggered).toMatchObject({ ok: true, queued: true });
    const source = await triggerSourceRefresh(manager, sourceId);
    expect(source).toMatchObject({ ok: true, queuedDatasetIds: [] });
    await updateDatasetRefreshSettings(manager, { datasetId, autoRefreshOnSourceUpdate: true });
    const again = await triggerSourceRefresh(manager, sourceId);
    expect(again).toMatchObject({ ok: true, queuedDatasetIds: [datasetId] });
  });

  it("treats a legacy credential with no role as Data Analyst", async () => {
    const admin = await createUser({ email: "legacy@example.com", name: "Admin", password: "password123", role: "admin" });
    const workspaceId = await ensurePersonalWorkspace(admin.id);
    const { datasetId } = await seed(admin.id, workspaceId);
    const issued = await issueApiToken({
      userId: admin.id,
      workspaceId,
      name: "Legacy",
      scopes: ["read", "write", "mcp"],
      expiresAt: null,
    });
    await (await apiTokens()).updateOne({ _id: issued.record.id }, { $unset: { refreshRole: "" } });
    const rest = await call(
      Datasets,
      "GET",
      new Request("http://localhost/api/refresh/datasets", { headers: { authorization: `Bearer ${issued.token}` } }),
    );
    expect(rest.status).toBe(200);
    const denied = await call(
      TriggerDataset,
      "POST",
      new Request("http://localhost/api/refresh/trigger-dataset", {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${issued.token}` },
        body: JSON.stringify({ datasetId }),
      }),
    );
    expect(await denied.json()).toMatchObject({ ok: false, code: "role_forbidden" });
  });

  it("stops a revoked agent credential at once", async () => {
    const admin = await createUser({ email: "revoke@example.com", name: "Admin", password: "password123", role: "admin" });
    const workspaceId = await ensurePersonalWorkspace(admin.id);
    const issued = await issueAgentCredential({
      userId: admin.id,
      workspaceId,
      name: "Agent",
      scopes: ["read", "mcp"],
      role: "data_analyst",
      expiresAt: null,
    });
    const before = await call(
      Datasets,
      "GET",
      new Request("http://localhost/api/refresh/datasets", { headers: { authorization: `Bearer ${issued.secret}` } }),
    );
    expect(before.status).toBe(200);
    expect(await revokeAgentCredential(admin.id, issued.record.id)).toBe(true);
    const after = await call(
      Datasets,
      "GET",
      new Request("http://localhost/api/refresh/datasets", { headers: { authorization: `Bearer ${issued.secret}` } }),
    );
    expect(after.status).toBe(401);
  });

  it("requires a role when the user creates an mcp token or approves OAuth", async () => {
    const admin = await createUser({ email: "role@example.com", name: "Admin", password: "password123", role: "admin" });
    const session = await createSession(admin.id);
    const missing = await call(
      Tokens,
      "POST",
      new Request("http://localhost/api/tokens", {
        method: "POST",
        headers: { "content-type": "application/json", cookie: `dash_session=${session}` },
        body: JSON.stringify({ name: "Agent", scopes: ["read", "mcp"] }),
      }),
    );
    expect(missing.status).toBe(400);
    expect(((await missing.json()) as { error: { code: string } }).error.code).toBe("role_required");
    const credential = await call(
      AgentCredentials,
      "POST",
      new Request("http://localhost/api/agent-credentials", {
        method: "POST",
        headers: { "content-type": "application/json", cookie: `dash_session=${session}` },
        body: JSON.stringify({ name: "Agent" }),
      }),
    );
    expect(credential.status).toBe(400);
    const oauth = await call(
      Authorize,
      "POST",
      new Request("http://localhost/api/oauth/authorize", {
        method: "POST",
        headers: { "content-type": "application/json", cookie: `dash_session=${session}` },
        body: JSON.stringify({ query: "client_id=x", decision: "approve", name: "Agent", write: false }),
      }),
    );
    expect(oauth.status).toBe(400);
  });

  it("hides a dataset from another workspace and refuses a short schedule", async () => {
    const owner = await createUser({ email: "owner-role@example.com", name: "Owner", password: "password123", role: "admin" });
    const other = await createUser({ email: "other-role@example.com", name: "Other", password: "password123", role: "member" });
    const ownerWs = await ensurePersonalWorkspace(owner.id);
    const otherWs = await ensurePersonalWorkspace(other.id);
    const { datasetId } = await seed(owner.id, ownerWs);
    const foreign = await triggerDatasetRefresh(authFor(other, otherWs, { via: "session" }), datasetId);
    const missing = await triggerDatasetRefresh(authFor(other, otherWs, { via: "session" }), "no-such");
    expect(foreign).toEqual(missing);
    expect(cronMeetsMinimumInterval("*/5 * * * *")).toBe(false);
    expect(cronMeetsMinimumInterval("*/15 * * * *")).toBe(true);
    const manager = authFor(owner, ownerWs, { via: "session" });
    const short = await setRefreshSchedule(manager, { datasetId, timezone: "UTC", cron: "*/5 * * * *" });
    expect(short).toMatchObject({ ok: false, code: "schedule_invalid" });
    const session = await createSession(owner.id);
    const rest = await call(
      Schedule,
      "POST",
      new Request("http://localhost/api/refresh/schedule", {
        method: "POST",
        headers: { "content-type": "application/json", cookie: `dash_session=${session}` },
        body: JSON.stringify({ datasetId, timezone: "UTC", cron: "*/10 * * * *" }),
      }),
    );
    expect(await rest.json()).toMatchObject({ ok: false, code: "schedule_invalid" });
    void TriggerSource;
  });
});
