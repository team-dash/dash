import { MAX_MERGED_DATASET_ROWS, type DataSourceRecord, type DatasetImportSummary, type DatasetRecord, type MergeSpec, type PublicUser } from "@dash/core";
import { defaultParseSearch } from "@tanstack/react-router";
import { Collection } from "mongodb";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createSession, issueApiToken } from "../auth.ts";
import { datasetRows, datasets } from "../db.ts";
import { Route as DatasetItem } from "../../routes/api/datasets.$id.ts";
import { Route as DatasetRows } from "../../routes/api/datasets.$id.rows.ts";
import { Route as DatasetImport } from "../../routes/api/datasets.import.ts";
import { Route as DatasetIndex } from "../../routes/api/datasets.index.ts";
import { destroyAppDatabase } from "../test-db.ts";
import { createUser, inTestOrganization, useFreshOrganization } from "../test-organization.ts";
import { createDataSource } from "./data-sources.ts";
import { createWorkspace, ensurePersonalWorkspace, setWorkspaceMember } from "./workspaces.ts";
import {
  DATASET_CHUNK_ROWS,
  deleteDataset,
  getDataset,
  importMergedDataset,
  listDatasets,
  readDatasetPage,
  setDatasetVisibility,
  type DatasetViewer,
} from "./datasets.ts";

inTestOrganization();

function viewerIn(userId: string, workspaceId: string, patch: Partial<DatasetViewer> = {}): DatasetViewer {
  return { userId, workspaceId, canEdit: true, canManage: false, ...patch };
}

type Handler = (input: { request: Request; params: { id: string } }) => Promise<Response>;
type RouteHandlers = { options: { server?: { handlers?: unknown } } };

async function call(
  route: RouteHandlers,
  method: string,
  session: string | undefined,
  options: { id?: string; body?: unknown; rawBody?: string; workspaceId?: string; query?: string; token?: string } = {},
) {
  const headers = new Headers();
  if (session) headers.set("cookie", `dash_session=${encodeURIComponent(session)}`);
  if (options.token) headers.set("authorization", `Bearer ${options.token}`);
  if (options.workspaceId) headers.set("x-dash-workspace-id", options.workspaceId);
  if (options.body !== undefined || options.rawBody !== undefined) headers.set("content-type", "application/json");
  const request = new Request(`http://localhost/api/datasets?${options.query ?? ""}`, {
    method,
    headers,
    body: options.rawBody ?? (options.body === undefined ? undefined : JSON.stringify(options.body)),
  });
  const handlers = route.options.server!.handlers as Record<string, Handler>;
  return handlers[method]!({ request, params: { id: options.id ?? "" } });
}

function mergeSpec(leftId: string, rightId: string, resourceA = "mart_revenue", resourceB = "tickets"): MergeSpec {
  return {
    sourceA: { dataSourceId: leftId, resource: resourceA },
    sourceB: { dataSourceId: rightId, resource: resourceB },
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
  };
}

function input(leftId: string, rightId: string, patch: Record<string, unknown> = {}) {
  const spec = mergeSpec(leftId, rightId);
  return {
    name: "Revenue and tickets",
    prompt: "Join finance revenue to support tickets on account id.",
    spec,
    schema: spec.outputSchema,
    rows: [
      { account_id: "a1", revenue: 10 },
      { account_id: "a2", revenue: null },
    ],
    ...patch,
  };
}

describe("merged dataset import", () => {
  let admin: PublicUser;
  let workspaceId: string;
  let left: DataSourceRecord;
  let right: DataSourceRecord;
  let me: DatasetViewer;

  beforeEach(async () => {
    await useFreshOrganization();
    admin = await createUser({
      email: "ada@example.com",
      name: "Ada",
      password: "password123",
      role: "admin",
    });
    workspaceId = await ensurePersonalWorkspace(admin.id);
    me = viewerIn(admin.id, workspaceId, { canManage: true });
    left = await createDataSource({
      name: "Finance warehouse",
      description: "Revenue",
      config: { kind: "postgres", host: "127.0.0.1", database: "finance", user: "analyst" },
      createdBy: admin.id,
    });
    right = await createDataSource({
      name: "Support store",
      description: "Tickets",
      config: { kind: "mongodb", host: "127.0.0.1", database: "support", user: "analyst" },
      createdBy: admin.id,
    });
  });

  async function sourcesIn(targetWorkspace: string) {
    const finance = await createDataSource({
      name: "Finance warehouse",
      description: "Revenue",
      config: { kind: "postgres", host: "127.0.0.1", database: "finance", user: "analyst" },
      createdBy: admin.id,
      workspaceId: targetWorkspace,
    });
    const support = await createDataSource({
      name: "Support store",
      description: "Tickets",
      config: { kind: "mongodb", host: "127.0.0.1", database: "support", user: "analyst" },
      createdBy: admin.id,
      workspaceId: targetWorkspace,
    });
    return { leftId: finance.id, rightId: support.id };
  }

  afterEach(async () => {
    await destroyAppDatabase();
  });

  it("stores the rows, the schema, and the provenance", async () => {
    const summary = await importMergedDataset({
      workspaceId,
      createdBy: admin.id,
      origin: "https://dash.example.com",
      payload: input(left.id, right.id),
    });
    expect(summary).toEqual({
      id: summary.id,
      name: "Revenue and tickets",
      rowCount: 2,
      schema: [
        { name: "account_id", type: "text", nullable: false },
        { name: "revenue", type: "numeric", nullable: true },
      ],
      url: summary.url,
    });
    expect(defaultParseSearch(new URL(summary.url).search)).toEqual({
      workspace: workspaceId,
      dataset: summary.id,
    });
    const dataset = await getDataset(me, summary.id);
    expect(dataset).toMatchObject({
      workspaceId,
      origin: "merged",
      rowCount: 2,
      truncated: false,
      createdBy: admin.id,
      provenance: {
        prompt: "Join finance revenue to support tickets on account id.",
        spec: { joinType: "inner", keys: [{ left: "account_id", right: "account_id" }] },
        sources: [
          { role: "a", dataSourceId: left.id, name: "Finance warehouse", kind: "postgres", resource: "mart_revenue" },
          { role: "b", dataSourceId: right.id, name: "Support store", kind: "mongodb", resource: "tickets" },
        ],
      },
    });
    expect(dataset?.provenance.createdAt).toBe(dataset?.createdAt);
    expect(dataset?.autoRefreshOnSourceUpdate).toBe(false);
    const stored = await (await datasets()).findOne({ _id: summary.id });
    expect(stored).not.toHaveProperty("rows");
    const listed = await listDatasets(me);
    expect(listed.map((item) => item.id)).toEqual([summary.id]);
    expect(listed[0]).not.toHaveProperty("rows");
    expect(listed[0]?.autoRefreshOnSourceUpdate).toBe(false);
    expect(stored?.auto_refresh_on_source_update).toBe(false);
    const page = await readDatasetPage(me, summary.id, 0, 50);
    expect(page?.rows).toEqual([
      { account_id: "a1", revenue: 10 },
      { account_id: "a2", revenue: null },
    ]);
  });

  it("stores a version 2 plan and still reads it", async () => {
    const sales = await createDataSource({
      name: "Sales",
      description: "Deals",
      config: { kind: "mysql", host: "127.0.0.1", database: "sales", user: "analyst" },
      createdBy: admin.id,
    });
    const schema = [
      { name: "_source", type: "string", nullable: false },
      { name: "account_id", type: "text", nullable: false },
    ];
    const summary = await importMergedDataset({
      workspaceId,
      createdBy: admin.id,
      origin: "https://dash.example.com",
      payload: {
        name: "Three sources",
        spec: {
          version: 2,
          sources: [
            { alias: "finance", dataSourceId: left.id, resource: "mart_revenue" },
            { alias: "support", dataSourceId: right.id, resource: "tickets" },
            { alias: "sales", dataSourceId: sales.id, resource: "deals" },
          ],
          steps: [
            {
              op: "union",
              inputs: ["finance", "support", "sales"],
              provenance: "_source",
              dedupe: "all",
              mapping: [
                {
                  output: "account_id",
                  from: [
                    { input: "finance", column: "account_id" },
                    { input: "support", column: "account_id" },
                    { input: "sales", column: "account_id" },
                  ],
                },
              ],
            },
          ],
          outputSchema: schema,
        },
        schema,
        rows: [{ _source: "finance", account_id: "a1" }],
      },
    });
    const dataset = await getDataset(me, summary.id);
    expect(dataset?.provenance.sources.map((source) => source.role)).toEqual(["finance", "support", "sales"]);
    expect(dataset?.provenance.spec).toMatchObject({ version: 2, steps: [{ op: "union" }] });
    expect(dataset?.schema).toEqual(schema);
    const page = await readDatasetPage(me, summary.id, 0, 50);
    expect(page?.rows).toEqual([{ _source: "finance", account_id: "a1" }]);
  });

  it("records a prompt and a spec only when the model sends them", async () => {
    const { prompt: _prompt, spec: _spec, ...payload } = input(left.id, right.id);
    void _prompt;
    void _spec;
    const summary = await importMergedDataset({
      workspaceId,
      createdBy: admin.id,
      origin: "https://dash.example.com",
      payload,
    });
    const dataset = await getDataset(me, summary.id);
    expect(dataset?.provenance.prompt).toBeNull();
    expect(dataset?.provenance.spec).toBeNull();
    expect(dataset?.provenance.sources).toEqual([]);
    expect(summary).toMatchObject({ name: "Revenue and tickets", rowCount: 2 });
  });

  it("imports two resources from one data source", async () => {
    const summary = await importMergedDataset({
      workspaceId,
      createdBy: admin.id,
      origin: "https://dash.example.com",
      payload: input(left.id, left.id, {
        spec: mergeSpec(left.id, left.id, "accounts", "subscriptions"),
      }),
    });
    const dataset = await getDataset(me, summary.id);
    expect(dataset?.provenance.sources.map((source) => source.resource)).toEqual(["accounts", "subscriptions"]);
    expect(new Set(dataset?.provenance.sources.map((source) => source.dataSourceId))).toEqual(new Set([left.id]));
  });

  it("marks a partial merge and keeps the stored row count", async () => {
    const summary = await importMergedDataset({
      workspaceId,
      createdBy: admin.id,
      origin: "https://dash.example.com",
      payload: input(left.id, right.id, { truncated: true, rows: [{ account_id: "a1", revenue: 1 }] }),
    });
    expect(summary.rowCount).toBe(1);
    const dataset = await getDataset(me, summary.id);
    expect(dataset?.truncated).toBe(true);
    const page = await readDatasetPage(me, summary.id, 0, 50);
    expect(page).toMatchObject({ truncated: true, rowCount: 1, rows: [{ account_id: "a1", revenue: 1 }] });
  });

  it("returns one page across a row group boundary", async () => {
    const rows = Array.from({ length: DATASET_CHUNK_ROWS + 5 }, (_, index) => ({
      account_id: `a${index}`,
      revenue: index,
    }));
    const dataset = await importMergedDataset({
      workspaceId,
      createdBy: admin.id,
      origin: "https://dash.example.com",
      payload: input(left.id, right.id, { rows }),
    });
    expect(await (await datasetRows()).countDocuments({ datasetId: dataset.id })).toBe(2);
    const page = await readDatasetPage(me, dataset.id, DATASET_CHUNK_ROWS - 1, 3);
    expect(page?.rows.map((row) => row.revenue)).toEqual([
      DATASET_CHUNK_ROWS - 1,
      DATASET_CHUNK_ROWS,
      DATASET_CHUNK_ROWS + 1,
    ]);
    expect(page?.rowCount).toBe(rows.length);
    const past = await readDatasetPage(me, dataset.id, rows.length, 3);
    expect(past?.rows).toEqual([]);
  });

  it("rejects an invalid import and stores nothing", async () => {
    const cases: Array<{ name: string; payload: unknown; code: string }> = [
      { name: "empty name", payload: input(left.id, right.id, { name: "  " }), code: "invalid_body" },
      { name: "unknown field", payload: input(left.id, right.id, { extra: true }), code: "invalid_body" },
      {
        name: "repeated column",
        payload: input(left.id, right.id, {
          schema: [
            { name: "account_id", type: "text", nullable: false },
            { name: "account_id", type: "text", nullable: false },
          ],
          rows: [],
        }),
        code: "invalid_schema",
      },
      {
        name: "same resource",
        payload: input(left.id, left.id, {
          spec: mergeSpec(left.id, left.id, "accounts", "accounts"),
        }),
        code: "invalid_spec",
      },
      {
        name: "missing source",
        payload: input(left.id, "missing-source"),
        code: "source_not_found",
      },
      {
        name: "extra column",
        payload: input(left.id, right.id, { rows: [{ account_id: "a1", revenue: 1, ticket_id: "t" }] }),
        code: "invalid_row",
      },
      {
        name: "omitted column",
        payload: input(left.id, right.id, { rows: [{ account_id: "a1" }] }),
        code: "invalid_row",
      },
      {
        name: "null required column",
        payload: input(left.id, right.id, { rows: [{ account_id: null, revenue: 1 }] }),
        code: "invalid_row",
      },
      {
        name: "non-finite number",
        payload: input(left.id, right.id, { rows: [{ account_id: "a1", revenue: Number.POSITIVE_INFINITY }] }),
        code: "invalid_row",
      },
      {
        name: "too many rows",
        payload: input(left.id, right.id, {
          rows: Array.from({ length: MAX_MERGED_DATASET_ROWS + 1 }, () => ({ account_id: "a", revenue: 1 })),
        }),
        code: "invalid_row",
      },
      {
        name: "row too large",
        payload: input(left.id, right.id, {
          rows: [{ account_id: "a1", revenue: Array.from({ length: 40 }, () => "x".repeat(1_000)) }],
        }),
        code: "invalid_row",
      },
      {
        name: "row count",
        payload: input(left.id, right.id, { rowCount: 1 }),
        code: "invalid_body",
      },
      {
        name: "deep cell",
        payload: input(left.id, right.id, {
          rows: [{ account_id: "a1", revenue: { a: { b: { c: { d: { e: "x" } } } } } }],
        }),
        code: "invalid_row",
      },
    ];

    for (const item of cases) {
      await expect(
        importMergedDataset({ workspaceId, createdBy: admin.id, origin: "https://dash.example.com", payload: item.payload }),
        item.name,
      ).rejects.toMatchObject({ name: "DatasetError", code: item.code });
    }
    expect(await (await datasets()).countDocuments()).toBe(0);
    expect(await (await datasetRows()).countDocuments()).toBe(0);
  });

  it("removes a partial save when a row write fails", async () => {
    const rows = Array.from({ length: DATASET_CHUNK_ROWS + 1 }, (_, index) => ({
      account_id: `a${index}`,
      revenue: index,
    }));
    const original = Collection.prototype.insertOne;
    let chunkWrites = 0;
    const spy = vi.spyOn(Collection.prototype, "insertOne").mockImplementation(function (
      this: { collectionName: string },
      doc: unknown,
      options?: unknown,
    ) {
      if (this.collectionName === "dataset_rows") {
        chunkWrites += 1;
        if (chunkWrites === 2) return Promise.reject(new Error("disk full"));
      }
      return original.call(this, doc as never, options as never);
    });

    await expect(
      importMergedDataset({ workspaceId, createdBy: admin.id, origin: "https://dash.example.com", payload: input(left.id, right.id, { rows }) }),
    ).rejects.toEqual(expect.objectContaining({ code: "import_failed", status: 500 }));
    spy.mockRestore();
    expect(chunkWrites).toBe(2);
    expect(await (await datasets()).countDocuments()).toBe(0);
    expect(await (await datasetRows()).countDocuments()).toBe(0);
    expect(await listDatasets(me)).toEqual([]);
  });

  it("hides a dataset from another workspace", async () => {
    const shared = await createWorkspace(admin, "Finance");
    const sources = await sourcesIn(shared.id);
    const dataset = await importMergedDataset({
      workspaceId: shared.id,
      createdBy: admin.id,
      origin: "https://dash.example.com",
      payload: input(sources.leftId, sources.rightId),
    });
    expect(await listDatasets(me)).toEqual([]);
    expect(await readDatasetPage(me, dataset.id, 0, 10)).toBeUndefined();
    expect((await listDatasets(viewerIn(admin.id, shared.id, { canManage: true }))).map((item) => item.id)).toEqual([dataset.id]);
  });

  it("serves an import, a list, and one page through the API", async () => {
    const session = await createSession(admin.id);
    const editor = await createUser({
      email: "ed@example.com",
      name: "Ed",
      password: "password123",
      role: "member",
    });
    const viewer = await createUser({
      email: "view@example.com",
      name: "View",
      password: "password123",
      role: "member",
    });
    const shared = await createWorkspace(admin, "Finance");
    await setWorkspaceMember(admin, shared.id, editor.id, "editor");
    await setWorkspaceMember(admin, shared.id, viewer.id, "viewer");
    const editorSession = await createSession(editor.id);
    const viewerSession = await createSession(viewer.id);
    const rows = [
      { account_id: "a1", revenue: 1 },
      { account_id: "a2", revenue: 2 },
    ];

    expect((await call(DatasetImport, "POST", undefined, { body: input(left.id, right.id) })).status).toBe(401);
    expect(
      (await call(DatasetImport, "POST", viewerSession, { workspaceId: shared.id, body: input(left.id, right.id) }))
        .status,
    ).toBe(403);

    const sources = await sourcesIn(shared.id);
    const created = await call(DatasetImport, "POST", editorSession, {
      workspaceId: shared.id,
      body: input(sources.leftId, sources.rightId, { rows, rowCount: 2, truncated: true }),
    });
    expect(created.status).toBe(201);
    const summary = ((await created.json()) as { summary: DatasetImportSummary }).summary;
    expect(summary).toMatchObject({
      name: "Revenue and tickets",
      rowCount: 2,
      schema: mergeSpec(left.id, right.id).outputSchema,
    });
    expect(summary).not.toHaveProperty("rows");
    expect((defaultParseSearch(new URL(summary.url).search) as { dataset?: string }).dataset).toBe(summary.id);
    const dataset = ((await (await call(DatasetItem, "GET", editorSession, { id: summary.id, workspaceId: shared.id })).json()) as {
      dataset: DatasetRecord;
    }).dataset;
    expect(dataset.provenance.prompt).toContain("account id");
    expect(dataset.provenance.spec && "joinType" in dataset.provenance.spec ? dataset.provenance.spec.joinType : undefined).toBe("inner");
    expect(dataset.provenance.sources).toHaveLength(2);

    const list = await call(DatasetIndex, "GET", viewerSession, { workspaceId: shared.id });
    expect(list.status).toBe(200);
    const listed = ((await list.json()) as { datasets: DatasetRecord[] }).datasets;
    expect(listed).toHaveLength(1);
    expect(listed[0]).not.toHaveProperty("rows");

    const deniedPage = await call(DatasetRows, "GET", viewerSession, {
      id: dataset.id,
      workspaceId: shared.id,
      query: "offset=0&limit=10000",
    });
    expect(deniedPage.status).toBe(400);
    const page = await call(DatasetRows, "GET", viewerSession, {
      id: dataset.id,
      workspaceId: shared.id,
      query: "offset=1&limit=1",
    });
    expect(page.status).toBe(200);
    expect(await page.json()).toMatchObject({
      offset: 1,
      limit: 1,
      rowCount: 2,
      truncated: true,
      rows: [{ account_id: "a2", revenue: 2 }],
    });

    const other = await call(DatasetItem, "GET", session, { id: dataset.id, workspaceId });
    expect(other.status).toBe(404);
    const broken = await call(DatasetImport, "POST", editorSession, {
      workspaceId: shared.id,
      rawBody: "{",
    });
    expect(broken.status).toBe(400);
    const missing = await call(DatasetImport, "POST", editorSession, {
      workspaceId: shared.id,
      body: input(sources.leftId, "missing-source"),
    });
    expect(missing.status).toBe(400);
    expect(((await missing.json()) as { error: { code: string } }).error.code).toBe("source_not_found");
    expect(await (await datasets()).countDocuments({ workspaceId: shared.id })).toBe(1);
  });

  describe("visibility", () => {
    async function member(name: string): Promise<PublicUser> {
      return createUser({
        email: `${name.toLowerCase()}@example.com`,
        name,
        password: "password123",
        role: "member",
      });
    }

    it("shares a dataset with the entire organization", async () => {
      const finance = await createWorkspace(admin, "Finance");
      const bea = await member("Bea");
      const beaPersonal = viewerIn(bea.id, await ensurePersonalWorkspace(bea.id), { canManage: true });
      const owner = viewerIn(admin.id, finance.id, { canManage: true });
      const sources = await sourcesIn(finance.id);
      const dataset = await importMergedDataset({
        workspaceId: finance.id,
        createdBy: admin.id,
        origin: "https://dash.example.com",
        payload: input(sources.leftId, sources.rightId),
      });
      expect((await getDataset(owner, dataset.id))?.visibility).toEqual({ kind: "workspace", userIds: [] });
      expect(await listDatasets(beaPersonal)).toEqual([]);

      const shared = await setDatasetVisibility(owner, dataset.id, { kind: "organization" });
      expect(shared).toMatchObject({ visibility: { kind: "organization", userIds: [] }, canManage: true });

      const listed = await listDatasets(beaPersonal);
      expect(listed.map((item) => [item.id, item.workspaceId, item.canManage])).toEqual([
        [dataset.id, finance.id, false],
      ]);
      expect((await readDatasetPage(beaPersonal, dataset.id, 0, 10))?.rows).toHaveLength(2);
      expect(await deleteDataset(beaPersonal, dataset.id)).toBe(false);
      await expect(setDatasetVisibility(beaPersonal, dataset.id, { kind: "workspace" })).rejects.toMatchObject({
        status: 403,
        code: "forbidden",
      });
      expect(await getDataset(owner, dataset.id)).toBeTruthy();
    });

    it("limits a dataset to the creator, the selected people, and the workspace managers", async () => {
      const finance = await createWorkspace(admin, "Finance");
      const ed = await member("Ed");
      const cy = await member("Cy");
      const bea = await member("Bea");
      await setWorkspaceMember(admin, finance.id, ed.id, "editor");
      await setWorkspaceMember(admin, finance.id, cy.id, "editor");
      const edView = viewerIn(ed.id, finance.id);
      const cyView = viewerIn(cy.id, finance.id);
      const beaView = viewerIn(bea.id, await ensurePersonalWorkspace(bea.id), { canManage: true });
      const managerView = viewerIn(admin.id, finance.id, { canManage: true });
      const sources = await sourcesIn(finance.id);
      const dataset = await importMergedDataset({
        workspaceId: finance.id,
        createdBy: ed.id,
        origin: "https://dash.example.com",
        payload: input(sources.leftId, sources.rightId),
      });

      const limited = await setDatasetVisibility(edView, dataset.id, {
        kind: "people",
        userIds: [bea.id, ed.id, bea.id],
      });
      expect(limited.visibility).toEqual({ kind: "people", userIds: [bea.id] });

      expect((await listDatasets(edView)).map((item) => item.id)).toEqual([dataset.id]);
      expect((await listDatasets(beaView)).map((item) => item.id)).toEqual([dataset.id]);
      expect((await readDatasetPage(beaView, dataset.id, 0, 10))?.rowCount).toBe(2);
      expect((await listDatasets(managerView)).map((item) => item.id)).toEqual([dataset.id]);
      expect(await listDatasets(me)).toEqual([]);

      expect(await listDatasets(cyView)).toEqual([]);
      expect(await getDataset(cyView, dataset.id)).toBeUndefined();
      expect(await readDatasetPage(cyView, dataset.id, 0, 10)).toBeUndefined();
      expect(await deleteDataset(cyView, dataset.id)).toBe(false);
      await expect(setDatasetVisibility(cyView, dataset.id, { kind: "organization" })).rejects.toMatchObject({
        status: 404,
      });

      const reopened = await setDatasetVisibility(managerView, dataset.id, { kind: "workspace" });
      expect(reopened.visibility).toEqual({ kind: "workspace", userIds: [] });
      expect((await listDatasets(cyView)).map((item) => item.id)).toEqual([dataset.id]);
      expect(await listDatasets(beaView)).toEqual([]);
      expect(await deleteDataset(cyView, dataset.id)).toBe(true);
      expect(await getDataset(managerView, dataset.id)).toBeUndefined();
    });

    it("rejects an invalid visibility and keeps the current one", async () => {
      const dataset = await importMergedDataset({
        workspaceId,
        createdBy: admin.id,
        origin: "https://dash.example.com",
        payload: input(left.id, right.id),
      });
      const cases: Array<{ name: string; visibility: unknown; code: string }> = [
        { name: "not an object", visibility: "organization", code: "invalid_visibility" },
        { name: "unknown kind", visibility: { kind: "public" }, code: "invalid_visibility" },
        { name: "unknown field", visibility: { kind: "organization", extra: true }, code: "invalid_visibility" },
        { name: "people on organization", visibility: { kind: "organization", userIds: ["x"] }, code: "invalid_visibility" },
        { name: "people not a list", visibility: { kind: "people", userIds: "x" }, code: "invalid_visibility" },
        { name: "person id not text", visibility: { kind: "people", userIds: [7] }, code: "invalid_visibility" },
        { name: "too many people", visibility: { kind: "people", userIds: Array.from({ length: 101 }, (_, i) => `u${i}`) }, code: "invalid_visibility" },
        { name: "unknown person", visibility: { kind: "people", userIds: ["nobody"] }, code: "unknown_person" },
      ];
      for (const item of cases) {
        await expect(setDatasetVisibility(me, dataset.id, item.visibility), item.name).rejects.toMatchObject({
          status: 400,
          code: item.code,
        });
      }
      expect((await getDataset(me, dataset.id))?.visibility).toEqual({ kind: "workspace", userIds: [] });
      await expect(setDatasetVisibility(me, "missing", { kind: "organization" })).rejects.toMatchObject({ status: 404 });
    });

    it("changes the visibility through the API from a browser session only", async () => {
      const finance = await createWorkspace(admin, "Finance");
      const ed = await member("Ed");
      const cy = await member("Cy");
      const vi = await member("Vi");
      await setWorkspaceMember(admin, finance.id, ed.id, "editor");
      await setWorkspaceMember(admin, finance.id, cy.id, "editor");
      await setWorkspaceMember(admin, finance.id, vi.id, "viewer");
      const sources = await sourcesIn(finance.id);
      const dataset = await importMergedDataset({
        workspaceId: finance.id,
        createdBy: ed.id,
        origin: "https://dash.example.com",
        payload: input(sources.leftId, sources.rightId),
      });
      const patch = (session: string | undefined, body: unknown, extra: { token?: string; rawBody?: string } = {}) =>
        call(DatasetItem, "PATCH", session, { id: dataset.id, workspaceId: finance.id, body, ...extra });
      const edSession = await createSession(ed.id);
      const visibility = { kind: "people", userIds: [vi.id] };

      expect((await patch(undefined, { visibility })).status).toBe(401);
      expect((await patch(await createSession(vi.id), { visibility })).status).toBe(403);
      const notCreator = await patch(await createSession(cy.id), { visibility });
      expect(notCreator.status).toBe(403);
      expect(((await notCreator.json()) as { error: { code: string } }).error.code).toBe("forbidden");
      const token = await issueApiToken({
        userId: ed.id,
        workspaceId: finance.id,
        name: "script",
        scopes: ["read", "write"],
        expiresAt: null,
      });
      expect((await patch(undefined, { visibility }, { token: token.token })).status).toBe(403);
      expect((await patch(edSession, undefined, { rawBody: "{" })).status).toBe(400);
      expect((await patch(edSession, { kind: "organization" })).status).toBe(400);
      expect((await patch(edSession, { visibility, extra: true })).status).toBe(400);
      expect((await getDataset(viewerIn(ed.id, finance.id), dataset.id))?.visibility.kind).toBe("workspace");

      const changed = await patch(edSession, { visibility });
      expect(changed.status).toBe(200);
      const record = ((await changed.json()) as { dataset: DatasetRecord }).dataset;
      expect(record).toMatchObject({ visibility, canManage: true });

      const hidden = await call(DatasetItem, "GET", await createSession(cy.id), { id: dataset.id, workspaceId: finance.id });
      expect(hidden.status).toBe(404);
      const viewerList = await call(DatasetIndex, "GET", await createSession(vi.id), { workspaceId: finance.id });
      const seen = ((await viewerList.json()) as { datasets: DatasetRecord[] }).datasets;
      expect(seen.map((item) => [item.id, item.canManage])).toEqual([[dataset.id, false]]);
    });
  });
});
