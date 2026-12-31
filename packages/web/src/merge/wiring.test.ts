import { randomBytes } from "node:crypto";
import type { MongoConnectionConfig, PublicUser } from "@dash/core";
import { defaultParseSearch } from "@tanstack/react-router";
import { MongoClient } from "mongodb";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { closeAdapters } from "../server/adapters/registry.ts";
import { createSession } from "../server/auth.ts";
import { mcpHandler } from "../server/mcp.ts";
import { createDataSource } from "../server/services/data-sources.ts";
import {
  getDataset,
  importMergedDataset,
  listDatasets,
  readDatasetRows,
  setDatasetVisibility,
  type DatasetViewer,
} from "../server/services/datasets.ts";
import { getExportPreference } from "../server/services/export-preference.ts";
import { ensurePersonalWorkspace } from "../server/services/workspaces.ts";
import { destroyAppDatabase } from "../server/test-db.ts";
import { createUser, inTestOrganization, useFreshOrganization } from "../server/test-organization.ts";
import { Route as DatasetExport } from "../routes/api/datasets.export.ts";
import { Route as DatasetIndex } from "../routes/api/datasets.index.ts";
import { Route as Preference } from "../routes/api/workspaces.$id.export-preference.ts";

inTestOrganization();

type Handler = (input: { request: Request; params: { id?: string } }) => Promise<Response>;
type RouteHandlers = { options: { server?: { handlers?: unknown } } };
type ToolBody = { ok?: boolean; code?: string; message?: string; issues?: unknown };

const PROMPT = "Join customers to orders on email.";

function endpoint() {
  const port = Number(process.env.DASH_TEST_MONGODB_PORT ?? 27029);
  return {
    host: process.env.DASH_TEST_MONGODB_HOST ?? "127.0.0.1",
    port,
    user: process.env.DASH_TEST_MONGODB_USER ?? "dash",
    password: process.env.DASH_TEST_MONGODB_PASSWORD ?? "dash",
    authSource: process.env.DASH_TEST_MONGODB_AUTH_SOURCE ?? "admin",
  };
}

function mongoUri(database: string): string {
  const point = endpoint();
  return `mongodb://${encodeURIComponent(point.user)}:${encodeURIComponent(point.password)}@${point.host}:${point.port}/${database}?authSource=${encodeURIComponent(point.authSource)}`;
}

function mongoConfig(database: string): MongoConnectionConfig {
  return { kind: "mongodb", ...endpoint(), database };
}

function spec(leftId: string, rightId: string) {
  return {
    sourceA: { dataSourceId: leftId, resource: "customers" },
    sourceB: { dataSourceId: rightId, resource: "orders" },
    joinType: "inner" as const,
    keys: [{ left: "email", right: "email" }],
    columns: [
      { output: "email", source: "a" as const, column: "email" },
      { output: "name", source: "a" as const, column: "name" },
      { output: "total", source: "b" as const, column: "total" },
    ],
  };
}

function mcpRequest(body: string): Request {
  return new Request("http://localhost/mcp", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      "x-forwarded-proto": "https",
      "x-forwarded-host": "dash.example.com",
    },
    body,
  });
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

async function callTool(userId: string, workspaceId: string, name: string, args: unknown): Promise<ToolBody> {
  const response = await mcpHandler.fetch(
    mcpRequest(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } })),
    { authInfo: { token: "test-token", clientId: userId, scopes: ["read", "write", "mcp"], extra: { workspaceId } } },
  );
  expect(response.status).toBe(200);
  const result = JSON.parse(jsonFromBody(await response.text())).result as { isError?: boolean; content?: Array<{ text?: string }> };
  const text = result.content?.[0]?.text ?? "";
  const body = JSON.parse(text) as ToolBody;
  if (result.isError && body.ok !== false) throw new Error(text);
  return body;
}

function assertOk<T extends ToolBody>(body: T): asserts body is T & { ok: true } {
  if (body.ok !== true) throw new Error(JSON.stringify(body));
}

async function callRoute(
  route: RouteHandlers,
  method: string,
  session: string,
  options: { workspaceId?: string; body?: unknown; params?: Record<string, string> } = {},
) {
  const headers = new Headers({ "content-type": "application/json" });
  headers.set("cookie", `dash_session=${session}`);
  if (options.workspaceId) headers.set("x-dash-workspace-id", options.workspaceId);
  const request = new Request("http://localhost/api", {
    method,
    headers,
    ...(options.body === undefined ? {} : { body: JSON.stringify(options.body) }),
  });
  const handlers = route.options.server!.handlers as Record<string, Handler>;
  return handlers[method]!({ request, params: options.params ?? {} });
}

describe("merge service wiring", () => {
  let admin: PublicUser;
  let workspaceId: string;
  let owner: DatasetViewer;
  let session: string;
  let sourceDb: string;
  let destDb: string;
  let leftId: string;
  let rightId: string;
  let stripeId: string;
  let warehouseId: string;
  let client: MongoClient;

  beforeEach(async () => {
    await useFreshOrganization();
    const suffix = randomBytes(4).toString("hex");
    sourceDb = `dashsrc${suffix}`;
    destDb = `dashdst${suffix}`;
    client = new MongoClient(mongoUri("admin"));
    await client.connect();
    await client.db(sourceDb).collection("customers").insertMany([
      { email: "a@x.com", name: "Ada" },
      { email: "b@x.com", name: "Bea" },
    ]);
    await client.db(sourceDb).collection("orders").insertMany([{ email: "a@x.com", total: 5 }]);
    admin = await createUser({
      email: "ada@example.com",
      name: "Ada",
      password: "password123",
      role: "admin",
    });
    workspaceId = await ensurePersonalWorkspace(admin.id);
    owner = { userId: admin.id, workspaceId, canEdit: true, canManage: true };
    session = await createSession(admin.id);
    const left = await createDataSource({
      name: "Fernway",
      description: "Customers",
      config: mongoConfig(sourceDb),
      createdBy: admin.id,
    });
    const right = await createDataSource({
      name: "Marketing",
      description: "Orders",
      config: mongoConfig(sourceDb),
      createdBy: admin.id,
    });
    const stripe = await createDataSource({
      name: "Billing",
      description: "Stripe",
      config: { kind: "stripe", apiKey: "sk_test_example", apiEndpoint: "https://api.stripe.com" },
      createdBy: admin.id,
    });
    const warehouse = await createDataSource({
      name: "Warehouse",
      description: "Export",
      config: mongoConfig(destDb),
      createdBy: admin.id,
    });
    leftId = left.id;
    rightId = right.id;
    stripeId = stripe.id;
    warehouseId = warehouse.id;
  });

  afterEach(async () => {
    await closeAdapters();
    await client.db(sourceDb).dropDatabase();
    await client.db(destDb).dropDatabase();
    await client.close();
    await destroyAppDatabase();
  });

  it("imports a confirmed merge and keeps the prompt and the spec", async () => {
    const listed = await callTool(admin.id, workspaceId, "describe_sources", {});
    assertOk(listed);
    const sources = listed as ToolBody & { sources?: Array<{ id: string }> };
    expect(sources.sources?.map((source) => source.id).sort()).toEqual([leftId, rightId, stripeId, warehouseId].sort());

    const proposed = await callTool(admin.id, workspaceId, "propose_merge", {
      spec: spec(leftId, rightId),
      name: "People",
      prompt: PROMPT,
    });
    assertOk(proposed);
    const proposal = proposed as ToolBody & { proposalId: string; preview: { rows: unknown[] } };
    expect(proposal.preview.rows).toEqual([{ email: "a@x.com", name: "Ada", total: 5 }]);

    const blocked = await callTool(admin.id, workspaceId, "run_merge", {
      proposalId: proposal.proposalId,
      confirmed: false,
    });
    expect(blocked).toMatchObject({ ok: false, code: "confirmation_required" });
    expect(await listDatasets(owner)).toEqual([]);

    const ran = await callTool(admin.id, workspaceId, "run_merge", {
      proposalId: proposal.proposalId,
      confirmed: true,
    });
    assertOk(ran);
    const saved = ran as ToolBody & { datasetId: string; name: string; rowCount: number; datasetUrl: string };
    expect(saved).toMatchObject({ name: "People", rowCount: 1, truncated: false });
    expect(defaultParseSearch(new URL(saved.datasetUrl).search)).toEqual({
      workspace: workspaceId,
      dataset: saved.datasetId,
    });
    const dataset = await getDataset(owner, saved.datasetId);
    expect(dataset?.provenance.prompt).toBe(PROMPT);
    expect(dataset?.quality).toMatchObject({
      fanOut: 0.5,
      left: { matchPercent: 50, unmatchedRows: 1, nullKeys: 0, duplicateKeys: 0 },
      right: { matchPercent: 100, unmatchedRows: 0, nullKeys: 0 },
      guard: { blocked: false, manyToMany: false },
    });
    expect(dataset?.provenance.spec).toMatchObject({
      joinType: "inner",
      keys: [{ left: "email", right: "email" }],
      sourceA: { dataSourceId: leftId, resource: "customers" },
      sourceB: { dataSourceId: rightId, resource: "orders" },
    });
    expect(dataset?.provenance.sources).toEqual([
      { role: "a", dataSourceId: leftId, name: "Fernway", kind: "mongodb", resource: "customers" },
      { role: "b", dataSourceId: rightId, name: "Marketing", kind: "mongodb", resource: "orders" },
    ]);
    expect(await readDatasetRows(owner, saved.datasetId)).toEqual([{ email: "a@x.com", name: "Ada", total: 5 }]);
    const page = await callRoute(DatasetIndex, "GET", session, { workspaceId });
    expect(page.status).toBe(200);
    const payload = await page.json();
    expect(payload.datasets.map((item: { id: string }) => item.id)).toEqual([saved.datasetId]);

    const again = await callTool(admin.id, workspaceId, "propose_merge", {
      spec: spec(leftId, rightId),
      name: "People",
    });
    assertOk(again);
    const second = again as ToolBody & { proposalId: string };
    const needsOverwrite = await callTool(admin.id, workspaceId, "run_merge", {
      proposalId: second.proposalId,
      confirmed: true,
    });
    expect(needsOverwrite).toMatchObject({ ok: false, code: "overwrite_required", datasetId: saved.datasetId });
    expect(await getDataset(owner, saved.datasetId)).toBeTruthy();

    const replaced = await callTool(admin.id, workspaceId, "run_merge", {
      proposalId: second.proposalId,
      confirmed: true,
      overwrite: true,
    });
    assertOk(replaced);
    const next = replaced as ToolBody & { datasetId: string };
    expect(next.datasetId).not.toBe(saved.datasetId);
    expect(await getDataset(owner, saved.datasetId)).toBeUndefined();
    const stored = await getDataset(owner, next.datasetId);
    expect(stored?.provenance.prompt).toBeNull();
    expect(stored?.provenance.spec && "joinType" in stored.provenance.spec ? stored.provenance.spec.joinType : undefined).toBe("inner");
    expect(await listDatasets(owner)).toHaveLength(1);
  }, 60_000);

  it("does not ask to replace a dataset that another workspace shares", async () => {
    const bea = await createUser({ email: "bea@example.com", name: "Bea", password: "password123", role: "member" });
    const beaWorkspace = await ensurePersonalWorkspace(bea.id);
    const other = await importMergedDataset({
      workspaceId: beaWorkspace,
      createdBy: bea.id,
      origin: "http://localhost",
      payload: { name: "People", schema: [{ name: "email", type: "string", nullable: false }], rows: [] },
    });
    await setDatasetVisibility(
      { userId: bea.id, workspaceId: beaWorkspace, canEdit: true, canManage: true },
      other.id,
      { kind: "organization" },
    );
    const proposed = await callTool(admin.id, workspaceId, "propose_merge", { spec: spec(leftId, rightId), name: "People" });
    assertOk(proposed);
    const ran = await callTool(admin.id, workspaceId, "run_merge", {
      proposalId: (proposed as ToolBody & { proposalId: string }).proposalId,
      confirmed: true,
    });
    assertOk(ran);
    expect((await listDatasets(owner)).map((item) => item.workspaceId).sort()).toEqual([beaWorkspace, workspaceId].sort());
  }, 60_000);

  it("imports null values from rows after the sampled schema rows", async () => {
    // The MongoDB adapter infers the schema from the first 50 documents.
    const people = Array.from({ length: 50 }, (_, index) => ({ email: `p${index}@x.com`, name: `P${index}` }));
    people.push({ email: "late@x.com", name: null as unknown as string });
    await client.db(sourceDb).collection("people").insertMany(people);
    await client
      .db(sourceDb)
      .collection("visits")
      .insertMany(people.map((person, index) => ({ email: person.email, total: index })));
    const proposed = await callTool(admin.id, workspaceId, "propose_merge", {
      spec: { ...spec(leftId, rightId), sourceA: { dataSourceId: leftId, resource: "people" }, sourceB: { dataSourceId: rightId, resource: "visits" } },
      name: "Visits",
    });
    assertOk(proposed);
    const ran = await callTool(admin.id, workspaceId, "run_merge", {
      proposalId: (proposed as ToolBody & { proposalId: string }).proposalId,
      confirmed: true,
    });
    assertOk(ran);
    const saved = ran as ToolBody & { datasetId: string; rowCount: number };
    expect(saved.rowCount).toBe(51);
    const dataset = await getDataset(owner, saved.datasetId);
    expect(dataset?.schema.find((column) => column.name === "name")?.nullable).toBe(true);
    expect(await readDatasetRows(owner, saved.datasetId)).toContainEqual({ email: "late@x.com", name: null, total: 50 });
  }, 60_000);

  it("exports the merged dataset to the preferred provider", async () => {
    const proposed = await callTool(admin.id, workspaceId, "propose_merge", {
      spec: spec(leftId, rightId),
      name: "People",
      prompt: PROMPT,
    });
    assertOk(proposed);
    const proposal = proposed as ToolBody & { proposalId: string };
    const ran = await callTool(admin.id, workspaceId, "run_merge", {
      proposalId: proposal.proposalId,
      confirmed: true,
    });
    assertOk(ran);
    const saved = ran as ToolBody & { datasetId: string };

    const savedPreference = await callRoute(Preference, "PUT", session, {
      params: { id: workspaceId },
      body: { dataSourceId: stripeId, provider: "stripe", targetName: "{name}" },
    });
    expect(savedPreference.status).toBe(200);
    expect(await getExportPreference(workspaceId)).toMatchObject({
      dataSourceId: stripeId,
      provider: "stripe",
      targetName: "{name}",
    });

    const unsupported = await callTool(admin.id, workspaceId, "export_dataset", { datasetId: saved.datasetId });
    expect(unsupported.ok).toBe(false);
    expect(unsupported.code).toBe("export_unsupported");
    expect(unsupported.message).toMatch(/Stripe is read-only/);
    expect(unsupported.issues).toBeUndefined();
    expect(await client.db(destDb).listCollections().toArray()).toEqual([]);

    const route = await callRoute(DatasetExport, "POST", session, {
      workspaceId,
      body: { datasetId: saved.datasetId, providerId: stripeId, providerLabel: "Billing" },
    });
    expect(route.status).toBe(422);
    expect((await route.json()).error.code).toBe("export_unsupported");

    const exported = await callTool(admin.id, workspaceId, "export_dataset", {
      datasetId: saved.datasetId,
      providerId: warehouseId,
      providerLabel: "Warehouse",
    });
    assertOk(exported);
    expect(exported).toMatchObject({ providerId: warehouseId, providerLabel: "Warehouse", rowCount: 1 });
    const written = await client.db(destDb).collection("people").find({}, { projection: { _id: 0 } }).toArray();
    expect(written).toEqual([{ email: "a@x.com", name: "Ada", total: 5 }]);
    await client.db(destDb).collection("people").updateOne({ email: "a@x.com" }, { $set: { name: "Changed" } });

    const conflict = await callTool(admin.id, workspaceId, "export_dataset", {
      datasetId: saved.datasetId,
      providerId: warehouseId,
      providerLabel: "Warehouse",
    });
    expect(conflict).toMatchObject({ ok: false, code: "export_conflict" });
    const kept = await client.db(destDb).collection("people").find({}, { projection: { _id: 0 } }).toArray();
    expect(kept).toHaveLength(1);
    expect(kept[0]?.name).toBe("Changed");
  }, 60_000);
});
