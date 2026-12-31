import { randomBytes } from "node:crypto";
import type { MergeSpec, PublicUser } from "@dash/core";
import { MongoClient } from "mongodb";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mergeServices } from "../merge/services.ts";
import { Route as DataSourceConnect } from "../routes/api/data-sources.$id.connect.ts";
import { Route as DataSourceItem } from "../routes/api/data-sources.$id.ts";
import { Route as DataSourceQuery } from "../routes/api/data-sources.$id.query.ts";
import { Route as DataSourceSchema } from "../routes/api/data-sources.$id.schema.ts";
import { Route as DataSources } from "../routes/api/data-sources.index.ts";
import { Route as WorkspaceMembers } from "../routes/api/workspaces.$id.members.ts";
import { Route as WorkspaceIndex } from "../routes/api/workspaces.index.ts";
import { closeAdapters } from "./adapters/registry.ts";
import { createSession, issueApiToken } from "./auth.ts";
import { dataSources, organizationCollection } from "./db.ts";
import { mcpHandler } from "./mcp.ts";
import { createDataSource, sourceReadable } from "./services/data-sources.ts";
import { createDashboard } from "./services/dashboards.ts";
import { resolveDashboardView } from "./services/dashboard-view.ts";
import { importMergedDataset } from "./services/datasets.ts";
import { ensurePersonalWorkspace } from "./services/workspaces.ts";
import { destroyAppDatabase } from "./test-db.ts";
import { createUser, inTestOrganization, useFreshOrganization } from "./test-organization.ts";

inTestOrganization();

type Handler = (input: { request: Request; params: Record<string, string> }) => Promise<Response>;
type RouteHandlers = { options: { server?: { handlers?: unknown } } };

const READ_MCP = ["read", "mcp"];
const WRITE_MCP = ["read", "write", "mcp"];

function endpoint() {
  return {
    host: process.env.DASH_TEST_MONGODB_HOST ?? "127.0.0.1",
    port: Number(process.env.DASH_TEST_MONGODB_PORT ?? 27029),
    user: process.env.DASH_TEST_MONGODB_USER ?? "dash",
    password: process.env.DASH_TEST_MONGODB_PASSWORD ?? "dash",
    authSource: process.env.DASH_TEST_MONGODB_AUTH_SOURCE ?? "admin",
  };
}

function mongoUri(database: string): string {
  const point = endpoint();
  return `mongodb://${encodeURIComponent(point.user)}:${encodeURIComponent(point.password)}@${point.host}:${point.port}/${database}?authSource=${encodeURIComponent(point.authSource)}`;
}

describe("data source owner rules", () => {
  it("uses the stored workspace, then the creator personal workspace", () => {
    expect(sourceReadable({ _id: "s", workspaceId: "team", createdBy: "user" }, { workspaceId: "team", includeUnowned: false }, null)).toBe(true);
    expect(sourceReadable({ _id: "s", workspaceId: "team", createdBy: "user" }, { workspaceId: "personal:user", includeUnowned: false }, null)).toBe(false);
    expect(sourceReadable({ _id: "s", createdBy: "user" }, { workspaceId: "personal:user", includeUnowned: false }, null)).toBe(true);
    expect(sourceReadable({ _id: "s", createdBy: "user" }, { workspaceId: "other", includeUnowned: false }, null)).toBe(false);
  });

  it("hides a source with no owner unless the caller may see it", () => {
    const row = { _id: "s", workspaceId: "  ", createdBy: "" };
    expect(sourceReadable(row, { workspaceId: "personal:admin", includeUnowned: false }, null)).toBe(false);
    expect(sourceReadable(row, { workspaceId: "personal:admin", includeUnowned: true }, null)).toBe(true);
  });

  it("also allows the sample workspace named on the source", () => {
    const row = { _id: "s", createdBy: "admin" };
    expect(sourceReadable(row, { workspaceId: "sample", includeUnowned: false }, "sample")).toBe(true);
    expect(sourceReadable(row, { workspaceId: "other", includeUnowned: false }, "sample")).toBe(false);
  });
});

function call(
  route: RouteHandlers,
  method: string,
  auth: { session?: string; token?: string },
  options: { id?: string; workspaceId?: string; body?: unknown } = {},
) {
  const headers = new Headers({ "content-type": "application/json" });
  if (auth.token) headers.set("authorization", `Bearer ${auth.token}`);
  else if (auth.session) headers.set("cookie", `dash_session=${auth.session}`);
  if (options.workspaceId) headers.set("x-dash-workspace-id", options.workspaceId);
  const request = new Request("http://localhost/api", {
    method,
    headers,
    ...(options.body === undefined ? {} : { body: JSON.stringify(options.body) }),
  });
  const handlers = route.options.server!.handlers as Record<string, Handler>;
  return handlers[method]!({ request, params: { id: options.id ?? "" } });
}

function jsonFromBody(text: string): string {
  const trimmed = text.trim();
  if (trimmed.startsWith("{")) return trimmed;
  const dataLine = trimmed
    .split("\n")
    .map((line) => line.trim())
    .find((line) => line.startsWith("data:"));
  if (!dataLine) throw new Error(`No JSON body in MCP response: ${text.slice(0, 200)}`);
  return dataLine.slice(dataLine.indexOf("{"));
}

async function callTool(userId: string, workspaceId: string, name: string, args: unknown, scopes: string[]): Promise<Record<string, unknown>> {
  const response = await mcpHandler.fetch(
    new Request("http://localhost/mcp", {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json, text/event-stream" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
    }),
    { authInfo: { token: "test-token", clientId: userId, scopes, extra: { workspaceId } } },
  );
  expect(response.status).toBe(200);
  const result = JSON.parse(jsonFromBody(await response.text())).result as { content?: Array<{ text?: string }> };
  return JSON.parse(result.content?.[0]?.text ?? "{}") as Record<string, unknown>;
}

function normalize(body: unknown, ids: string[]): string {
  let text = JSON.stringify(body);
  for (const id of ids) text = text.split(id).join("<id>");
  return text;
}

function spec(leftId: string, rightId: string) {
  return {
    sourceA: { dataSourceId: leftId, resource: "customers" },
    sourceB: { dataSourceId: rightId, resource: "orders" },
    joinType: "inner" as const,
    keys: [{ left: "email", right: "email" }],
    columns: [{ output: "email", source: "a" as const, column: "email" }],
  };
}

describe("workspace data source access", () => {
  let admin: PublicUser;
  let member: PublicUser;
  let adminSession: string;
  let memberSession: string;
  let workspaceA: string;
  let workspaceB: string;
  let sourceA: string;
  let sourceB: string;
  let readToken: string;
  let database: string;
  let client: MongoClient;

  beforeEach(async () => {
    await useFreshOrganization();
    database = `wscope${randomBytes(4).toString("hex")}`;
    client = new MongoClient(mongoUri("admin"));
    await client.connect();
    await client.db(database).collection("customers").insertMany([
      { email: "a@x.com", name: "Ada" },
      { email: "b@x.com", name: "Bea" },
    ]);
    await client.db(database).collection("orders").insertOne({ email: "a@x.com", total: 5 });
    admin = await createUser({ email: "ada@example.com", name: "Ada", password: "password123", role: "admin" });
    member = await createUser({ email: "ed@example.com", name: "Ed", password: "password123", role: "member" });
    adminSession = await createSession(admin.id);
    memberSession = await createSession(member.id);
    workspaceA = ((await (await call(WorkspaceIndex, "POST", { session: adminSession }, { body: { name: "Workspace A" } })).json()) as { workspace: { id: string } }).workspace.id;
    workspaceB = ((await (await call(WorkspaceIndex, "POST", { session: adminSession }, { body: { name: "Workspace B" } })).json()) as { workspace: { id: string } }).workspace.id;
    const mongo = { kind: "mongodb" as const, ...endpoint(), database };
    sourceA = (await createDataSource({ name: "Customers", description: "", config: mongo, createdBy: admin.id, workspaceId: workspaceA })).id;
    sourceB = (await createDataSource({ name: "Orders", description: "", config: mongo, createdBy: admin.id, workspaceId: workspaceB })).id;
    await call(WorkspaceMembers, "PUT", { session: adminSession }, { id: workspaceA, body: { userId: member.id, role: "viewer" } });
    readToken = (await issueApiToken({ userId: admin.id, workspaceId: workspaceA, name: "Read", scopes: ["read"], expiresAt: null })).token;
  });

  afterEach(async () => {
    await closeAdapters();
    await client.db(database).dropDatabase();
    await client.close();
    await destroyAppDatabase();
  });

  it("lets a read token use a source in its workspace", async () => {
    const listed = await call(DataSources, "GET", { token: readToken });
    expect(listed.status).toBe(200);
    expect(((await listed.json()) as { dataSources: Array<{ id: string }> }).dataSources.map((source) => source.id)).toEqual([sourceA]);
    expect((await call(DataSourceItem, "GET", { token: readToken }, { id: sourceA })).status).toBe(200);
    const queried = await call(DataSourceQuery, "POST", { token: readToken }, { id: sourceA, body: { resource: "customers", limit: 10 } });
    expect(queried.status).toBe(200);
    expect(((await queried.json()) as { result: { rows: Array<{ email: string; name: string }> } }).result.rows).toMatchObject([
      { email: "a@x.com", name: "Ada" },
      { email: "b@x.com", name: "Bea" },
    ]);
    expect((await call(DataSourceSchema, "GET", { token: readToken }, { id: sourceA })).status).toBe(200);
    const described = await callTool(admin.id, workspaceA, "describe_sources", {}, READ_MCP);
    expect(described.ok).toBe(true);
    expect((described.sources as Array<{ id: string }>).map((source) => source.id)).toEqual([sourceA]);
    const rows = await callTool(admin.id, workspaceA, "query_data", { dataSourceId: sourceA, resource: "customers", limit: 10 }, READ_MCP);
    expect(rows.rows).toMatchObject([
      { email: "a@x.com", name: "Ada" },
      { email: "b@x.com", name: "Bea" },
    ]);
  });

  it("returns the same not-found result for another workspace and for an absent id", async () => {
    const absent = "does-not-exist";
    for (const route of [
      { route: DataSourceItem, method: "GET" },
      { route: DataSourceSchema, method: "GET" },
      { route: DataSourceConnect, method: "POST" },
    ]) {
      const foreign = await call(route.route, route.method, { token: readToken }, { id: sourceB });
      const missing = await call(route.route, route.method, { token: readToken }, { id: absent });
      expect(foreign.status).toBe(404);
      expect(foreign.status).toBe(missing.status);
      expect(await foreign.json()).toEqual(await missing.json());
    }
    const foreignQuery = await call(DataSourceQuery, "POST", { token: readToken }, { id: sourceB, body: { resource: "customers" } });
    const missingQuery = await call(DataSourceQuery, "POST", { token: readToken }, { id: absent, body: { resource: "customers" } });
    expect(foreignQuery.status).toBe(404);
    expect(await foreignQuery.json()).toEqual(await missingQuery.json());

    const listed = await callTool(admin.id, workspaceA, "list_data_sources", {}, READ_MCP);
    const listedIds = (listed as unknown as Array<{ id: string }>).map((source) => source.id);
    expect(listedIds).toEqual([sourceA]);
    const described = await callTool(admin.id, workspaceA, "describe_sources", { dataSourceIds: [sourceB] }, READ_MCP);
    const describedMissing = await callTool(admin.id, workspaceA, "describe_sources", { dataSourceIds: [absent] }, READ_MCP);
    expect(described.ok).toBe(false);
    expect(described.code).toBe("source_not_found");
    expect(normalize(described, [sourceB])).toBe(normalize(describedMissing, [absent]));
    const queried = await callTool(admin.id, workspaceA, "query_data", { dataSourceId: sourceB, resource: "customers" }, READ_MCP);
    const queriedMissing = await callTool(admin.id, workspaceA, "query_data", { dataSourceId: absent, resource: "customers" }, READ_MCP);
    expect(queried).toEqual(queriedMissing);
    expect(queried).toEqual({ ok: false, code: "source_not_found", message: "Data source not found" });
    const schema = await callTool(admin.id, workspaceA, "get_schema", { dataSourceId: sourceB }, READ_MCP);
    const schemaMissing = await callTool(admin.id, workspaceA, "get_schema", { dataSourceId: absent }, READ_MCP);
    expect(schema).toEqual(schemaMissing);
  });

  it("rejects a merge or export that names a source from another workspace", async () => {
    const mixed = await callTool(admin.id, workspaceA, "propose_merge", { spec: spec(sourceA, sourceB) }, READ_MCP);
    const absentSpec = await callTool(admin.id, workspaceA, "propose_merge", { spec: spec("missing-left", "missing-right") }, READ_MCP);
    expect(mixed.ok).toBe(false);
    expect(mixed.code).toBe("source_not_found");
    expect(normalize(mixed, [sourceA, sourceB])).toBe(normalize(absentSpec, ["missing-left", "missing-right"]));

    const services = mergeServices({
      workspaceId: workspaceA,
      userId: admin.id,
      origin: "https://dash.example.com",
      canEdit: true,
      canManage: true,
    });
    await services.proposals.save({
      id: "proposal-foreign",
      name: "Foreign merge",
      spec: spec(sourceB, sourceB) as MergeSpec,
      summary: [],
      createdAt: "2026-01-01T00:00:00.000Z",
    });
    await services.proposals.save({
      id: "proposal-missing",
      name: "Missing merge",
      spec: spec("missing-left", "missing-right") as MergeSpec,
      summary: [],
      createdAt: "2026-01-01T00:00:00.000Z",
    });
    const foreignRun = await callTool(admin.id, workspaceA, "run_merge", { proposalId: "proposal-foreign", confirmed: true }, WRITE_MCP);
    const missingRun = await callTool(admin.id, workspaceA, "run_merge", { proposalId: "proposal-missing", confirmed: true }, WRITE_MCP);
    expect(foreignRun.ok).toBe(false);
    expect(foreignRun.code).toBe("source_not_found");
    expect(normalize(foreignRun, [sourceB])).toBe(normalize(missingRun, ["missing-left", "missing-right"]));

    const dataset = await importMergedDataset({
      workspaceId: workspaceA,
      createdBy: admin.id,
      origin: "https://dash.example.com",
      payload: {
        name: "People",
        schema: [{ name: "email", type: "string", nullable: false }],
        rows: [{ email: "a@x.com" }],
      },
    });
    const foreignExport = await callTool(admin.id, workspaceA, "export_dataset", { datasetId: dataset.id, providerId: sourceB, providerLabel: "Orders" }, WRITE_MCP);
    const missingExport = await callTool(admin.id, workspaceA, "export_dataset", { datasetId: dataset.id, providerId: "missing-provider", providerLabel: "Missing" }, WRITE_MCP);
    expect(foreignExport.ok).toBe(false);
    expect(normalize(foreignExport, [sourceB])).toBe(normalize(missingExport, ["missing-provider"]));

    const kept = await callTool(admin.id, workspaceA, "propose_merge", { spec: spec(sourceA, sourceA), name: "Same workspace" }, WRITE_MCP);
    expect(kept.ok).toBe(true);
    const ran = await callTool(admin.id, workspaceA, "run_merge", { proposalId: kept.proposalId, confirmed: true }, WRITE_MCP);
    expect(ran.ok).toBe(true);
    const exported = await callTool(admin.id, workspaceA, "export_dataset", { datasetId: ran.datasetId, providerId: sourceA, providerLabel: "Customers" }, WRITE_MCP);
    expect(exported.ok).toBe(true);
  });

  it("keeps viewer and editor rules for the current workspace", async () => {
    expect((await call(DataSourceItem, "GET", { session: memberSession }, { id: sourceA, workspaceId: workspaceA })).status).toBe(200);
    const viewerCreate = await call(DataSources, "POST", { session: memberSession }, {
      workspaceId: workspaceA,
      body: { name: "No", config: { kind: "mongodb", ...endpoint(), database } },
    });
    expect(viewerCreate.status).toBe(403);
    expect((await call(DataSourceItem, "PATCH", { session: memberSession }, { id: sourceA, workspaceId: workspaceA, body: { name: "No" } })).status).toBe(403);
    await call(WorkspaceMembers, "PUT", { session: adminSession }, { id: workspaceA, body: { userId: member.id, role: "editor" } });
    const editorCreate = await call(DataSources, "POST", { session: memberSession }, {
      workspaceId: workspaceA,
      body: { name: "No", config: { kind: "mongodb", ...endpoint(), database } },
    });
    expect(editorCreate.status).toBe(403);
    expect(((await editorCreate.json()) as { error: { code: string } }).error.code).toBe("forbidden");
    expect((await call(DataSourceItem, "GET", { session: memberSession }, { id: sourceA, workspaceId: workspaceA })).status).toBe(200);
    const foreign = await call(DataSourceItem, "GET", { session: memberSession }, { id: sourceB, workspaceId: workspaceA });
    const missing = await call(DataSourceItem, "GET", { session: memberSession }, { id: "does-not-exist", workspaceId: workspaceA });
    expect(foreign.status).toBe(404);
    expect(await foreign.json()).toEqual(await missing.json());
  });

  it("shows a source with no owner only in an admin personal session", async () => {
    const personal = await ensurePersonalWorkspace(admin.id);
    const orphan = await createDataSource({
      name: "Orphan",
      description: "",
      config: { kind: "mongodb", ...endpoint(), database },
      createdBy: admin.id,
      workspaceId: personal,
    });
    await (await dataSources()).updateOne({ _id: orphan.id }, { $unset: { workspaceId: "", createdBy: "" } });
    const token = (await issueApiToken({ userId: admin.id, workspaceId: personal, name: "Personal", scopes: ["read"], expiresAt: null })).token;
    const tokenGet = await call(DataSourceItem, "GET", { token }, { id: orphan.id });
    const tokenMissing = await call(DataSourceItem, "GET", { token }, { id: "does-not-exist" });
    expect(tokenGet.status).toBe(404);
    expect(await tokenGet.json()).toEqual(await tokenMissing.json());
    expect((await call(DataSourceItem, "GET", { session: adminSession }, { id: orphan.id })).status).toBe(200);
    const sharedGet = await call(DataSourceItem, "GET", { session: adminSession }, { id: orphan.id, workspaceId: workspaceA });
    const sharedMissing = await call(DataSourceItem, "GET", { session: adminSession }, { id: "does-not-exist", workspaceId: workspaceA });
    expect(sharedGet.status).toBe(404);
    expect(await sharedGet.json()).toEqual(await sharedMissing.json());
  });

  it("lets the sample workspace read a source that the sample record names", async () => {
    await (await organizationCollection<{ _id: string; workspaceId: string; owned: Array<{ sourceId: string }> }>("settings")).updateOne(
      { _id: "dev-seed" },
      { $set: { workspaceId: workspaceB, owned: [{ sourceId: sourceA }] } },
      { upsert: true },
    );
    const tokenB = (await issueApiToken({ userId: admin.id, workspaceId: workspaceB, name: "Sample", scopes: ["read"], expiresAt: null })).token;
    expect((await call(DataSourceItem, "GET", { token: tokenB }, { id: sourceA })).status).toBe(200);
    const sampleSchema = await call(DataSourceSchema, "GET", { token: tokenB }, { id: sourceA });
    expect(sampleSchema.status).toBe(200);
    expect(((await sampleSchema.json()) as { schema: { resources: unknown[] } }).schema.resources.length).toBeGreaterThan(0);
    const workspaceC = ((await (await call(WorkspaceIndex, "POST", { session: adminSession }, { body: { name: "Workspace C" } })).json()) as { workspace: { id: string } }).workspace.id;
    const tokenC = (await issueApiToken({ userId: admin.id, workspaceId: workspaceC, name: "Other", scopes: ["read"], expiresAt: null })).token;
    const foreign = await call(DataSourceItem, "GET", { token: tokenC }, { id: sourceA });
    const missing = await call(DataSourceItem, "GET", { token: tokenC }, { id: "does-not-exist" });
    expect(foreign.status).toBe(404);
    expect(await foreign.json()).toEqual(await missing.json());
  });

  it("lets the creator personal workspace use a legacy source with no workspace id", async () => {
    const personal = await ensurePersonalWorkspace(admin.id);
    const legacy = await createDataSource({
      name: "Legacy",
      description: "",
      config: { kind: "mongodb", ...endpoint(), database },
      createdBy: admin.id,
      workspaceId: personal,
    });
    await (await dataSources()).updateOne({ _id: legacy.id }, { $unset: { workspaceId: "" } });
    const personalToken = (await issueApiToken({ userId: admin.id, workspaceId: personal, name: "Personal", scopes: ["read"], expiresAt: null })).token;
    const listed = await call(DataSources, "GET", { token: personalToken });
    expect(((await listed.json()) as { dataSources: Array<{ id: string }> }).dataSources.map((source) => source.id)).toContain(legacy.id);
    expect((await call(DataSourceItem, "GET", { token: personalToken }, { id: legacy.id })).status).toBe(200);
    const queried = await call(DataSourceQuery, "POST", { token: personalToken }, { id: legacy.id, body: { resource: "customers", limit: 10 } });
    expect(queried.status).toBe(200);
    const described = await callTool(admin.id, personal, "describe_sources", {}, READ_MCP);
    expect((described.sources as Array<{ id: string }>).map((source) => source.id)).toContain(legacy.id);
    const foreign = await call(DataSourceItem, "GET", { token: readToken }, { id: legacy.id });
    const missing = await call(DataSourceItem, "GET", { token: readToken }, { id: "does-not-exist" });
    expect(foreign.status).toBe(404);
    expect(await foreign.json()).toEqual(await missing.json());
  });

  it("does not let a live widget query a source from another workspace", async () => {
    const own = await createDashboard({
      workspaceId: workspaceA,
      name: "Own source",
      description: "",
      createdBy: admin.id,
      widgets: [{
        id: "own",
        type: "table",
        title: "Customers",
        layout: { x: 0, y: 0, w: 6, h: 4 },
        dataSourceId: sourceA,
        query: { resource: "customers", limit: 10 },
      }],
    });
    const ownView = await resolveDashboardView(workspaceA, "https://dash.example.com", own.id, "dashboard", undefined, "caller-own");
    expect(ownView.widgets[0]?.error).toBeUndefined();
    expect(ownView.widgets[0]?.rows).toMatchObject([
      { email: "a@x.com", name: "Ada" },
      { email: "b@x.com", name: "Bea" },
    ]);

    const foreign = await createDashboard({
      workspaceId: workspaceA,
      name: "Foreign source",
      description: "",
      createdBy: admin.id,
      widgets: [{
        id: "foreign",
        type: "table",
        title: "Orders",
        layout: { x: 0, y: 0, w: 6, h: 4 },
        dataSourceId: sourceB,
        query: { resource: "orders", limit: 10 },
      }],
    });
    const foreignView = await resolveDashboardView(workspaceA, "https://dash.example.com", foreign.id, "dashboard", undefined, "caller-foreign");
    expect(foreignView.widgets[0]?.rows).toEqual([]);
    expect(foreignView.widgets[0]?.error).toBe("The widget query failed. Check its data source in Dash.");
    const queried = await call(DataSourceQuery, "POST", { token: readToken }, { id: sourceB, body: { resource: "orders" } });
    const missing = await call(DataSourceQuery, "POST", { token: readToken }, { id: "does-not-exist", body: { resource: "orders" } });
    expect(queried.status).toBe(404);
    expect(await queried.json()).toEqual(await missing.json());
  });
});
