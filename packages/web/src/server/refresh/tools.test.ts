import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createDataSource } from "../services/data-sources.ts";
import { createDashboard } from "../services/dashboards.ts";
import { datasetViewer, importMergedDataset } from "../services/datasets.ts";
import { ensurePersonalWorkspace } from "../services/workspaces.ts";
import { destroyAppDatabase } from "../test-db.ts";
import { createUser, inTestOrganization, useFreshOrganization } from "../test-organization.ts";
import { mcpHandler } from "../mcp.ts";
import { listDependencyEdges, rebuildDependencyEdges } from "./edges.ts";
import { getDependencyMap, getSchemaHash, inspectSchema, validateDependencies } from "./tools.ts";
import type { WorkspaceAuthContext } from "../http.ts";

inTestOrganization();

function authFor(user: { id: string; email: string; name: string; role: "admin" | "member"; createdAt: string }, workspaceId: string): WorkspaceAuthContext {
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

async function callTool(userId: string, workspaceId: string, name: string, args: unknown) {
  const response = await mcpHandler.fetch(
    new Request("http://localhost/mcp", {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json, text/event-stream" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
    }),
    { authInfo: { token: "test-token", clientId: userId, scopes: ["read", "write", "mcp"], extra: { workspaceId } } },
  );
  const text = await response.text();
  const line = text.split("\n").find((item) => item.startsWith("data:")) ?? text;
  return JSON.parse(line.replace(/^data:\s*/, "")).result as { isError?: boolean; structuredContent?: { ok: boolean; code?: string }; content: Array<{ text: string }> };
}

describe("refresh read tools", () => {
  beforeEach(async () => {
    await useFreshOrganization();
  });

  afterEach(async () => {
    await destroyAppDatabase();
  });

  it("hides a source from another workspace with the same not-found result", async () => {
    const owner = await createUser({ email: "owner@example.com", name: "Owner", password: "password123", role: "admin" });
    const other = await createUser({ email: "other@example.com", name: "Other", password: "password123", role: "member" });
    const ownerWs = await ensurePersonalWorkspace(owner.id);
    const otherWs = await ensurePersonalWorkspace(other.id);
    const source = await createDataSource({
      name: "Owner warehouse",
      description: "",
      config: { kind: "postgres", host: "127.0.0.1", database: "dash", user: "dash" },
      createdBy: owner.id,
      workspaceId: ownerWs,
    });
    const ownerAuth = authFor(owner, ownerWs);
    const otherAuth = authFor(other, otherWs);
    const missing = await inspectSchema({ workspaceId: otherWs, includeUnowned: false }, "no-such-source");
    const foreign = await inspectSchema({ workspaceId: otherWs, includeUnowned: false }, source.id);
    expect(missing).toEqual(foreign);
    expect(foreign).toMatchObject({ ok: false, code: "not_found" });
    const hashMissing = await getSchemaHash(otherAuth, { dataSourceId: "no-such-source" });
    const hashForeign = await getSchemaHash(otherAuth, { dataSourceId: source.id });
    expect(hashMissing).toEqual(hashForeign);
    const own = await getSchemaHash(ownerAuth, { datasetId: "missing-dataset" });
    expect(own).toMatchObject({ ok: false, code: "not_found" });
  });

  it("records dataset edges and rebuilds without deleting", async () => {
    const admin = await createUser({ email: "admin@example.com", name: "Admin", password: "password123", role: "admin" });
    const workspaceId = await ensurePersonalWorkspace(admin.id);
    const [left, right] = await Promise.all([
      createDataSource({
        name: "Left",
        description: "",
        config: { kind: "postgres", host: "127.0.0.1", database: "dash", user: "dash" },
        createdBy: admin.id,
        workspaceId,
      }),
      createDataSource({
        name: "Right",
        description: "",
        config: { kind: "postgres", host: "127.0.0.1", database: "dash", user: "dash" },
        createdBy: admin.id,
        workspaceId,
      }),
    ]);
    const dataset = await importMergedDataset({
      workspaceId,
      createdBy: admin.id,
      origin: "https://dash.example.com",
      payload: {
        name: "Joined",
        schema: [
          { name: "account_id", type: "text", nullable: false },
          { name: "revenue", type: "numeric", nullable: true },
        ],
        rows: [{ account_id: "a1", revenue: 1 }],
        spec: {
          sourceA: { dataSourceId: left.id, resource: "orders" },
          sourceB: { dataSourceId: right.id, resource: "customers" },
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
      },
    });
    const dashboard = await createDashboard({
      workspaceId,
      name: "Board",
      description: "",
      createdBy: admin.id,
      widgets: [
        {
          id: "chart1",
          type: "chart",
          title: "Orders",
          layout: { x: 0, y: 0, w: 12, h: 4 },
          dataSourceId: left.id,
          query: { resource: "orders" },
        },
      ],
    });
    const edges = await listDependencyEdges(workspaceId);
    expect(edges.some((edge) => edge.fromKind === "source" && edge.toId === dataset.id)).toBe(true);
    expect(edges.some((edge) => edge.fromId === "chart1" && edge.toId === left.id)).toBe(true);
    expect(edges.some((edge) => edge.fromId === "chart1" && edge.toId === dashboard.id)).toBe(true);
    const before = edges.length;
    const inserted = await rebuildDependencyEdges(datasetViewer(authFor(admin, workspaceId)));
    expect(inserted).toBe(0);
    expect((await listDependencyEdges(workspaceId)).length).toBe(before);
    const auth = authFor(admin, workspaceId);
    const map = await getDependencyMap(auth, { fromKind: "source", fromId: left.id });
    expect(map.ok).toBe(true);
    const valid = await validateDependencies(auth);
    expect(valid.valid).toBe(true);
  }, 20_000);

  it("publishes the four read tools with structured errors", async () => {
    const admin = await createUser({ email: "tools@example.com", name: "Admin", password: "password123", role: "admin" });
    const workspaceId = await ensurePersonalWorkspace(admin.id);
    const listed = await mcpHandler.fetch(
      new Request("http://localhost/mcp", {
        method: "POST",
        headers: { "content-type": "application/json", accept: "application/json, text/event-stream" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
      }),
      { authInfo: { token: "test-token", clientId: admin.id, scopes: ["read", "mcp"], extra: { workspaceId } } },
    );
    const text = await listed.text();
    const line = text.split("\n").find((item) => item.startsWith("data:")) ?? text;
    const tools = JSON.parse(line.replace(/^data:\s*/, "")).result.tools as Array<{ name: string; outputSchema?: unknown }>;
    for (const name of ["inspect_schema", "get_schema_hash", "get_dependency_map", "validate_dependencies"]) {
      const tool = tools.find((item) => item.name === name);
      expect(tool).toBeTruthy();
      expect(tool?.outputSchema).toBeTruthy();
    }
    const result = await callTool(admin.id, workspaceId, "inspect_schema", { dataSourceId: "missing" });
    const body = result.structuredContent ?? JSON.parse(result.content[0]!.text);
    expect(body).toMatchObject({ ok: false, code: "not_found" });
  });

  it("refuses a chart source from another workspace", async () => {
    const owner = await createUser({ email: "chart-owner@example.com", name: "Owner", password: "password123", role: "admin" });
    const other = await createUser({ email: "chart-other@example.com", name: "Other", password: "password123", role: "member" });
    const ownerWs = await ensurePersonalWorkspace(owner.id);
    const otherWs = await ensurePersonalWorkspace(other.id);
    const source = await createDataSource({
      name: "Owner warehouse",
      description: "",
      config: { kind: "postgres", host: "127.0.0.1", database: "dash", user: "dash" },
      createdBy: owner.id,
      workspaceId: ownerWs,
    });
    const dashboard = await createDashboard({
      workspaceId: otherWs,
      name: "Other board",
      description: "",
      widgets: [],
      createdBy: other.id,
    });
    const result = await callTool(other.id, otherWs, "add_chart_widget", {
      dashboardId: dashboard.id,
      title: "Stolen",
      dataSourceId: source.id,
      resource: "orders",
      chartType: "bar",
      x: "id",
      y: "id",
    });
    const body = JSON.parse(result.content[0]!.text);
    expect(body).toMatchObject({ ok: false, code: "source_not_found" });
  });
});
