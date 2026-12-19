import { randomBytes } from "node:crypto";
import { Collection, MongoClient } from "mongodb";
import pg from "pg";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { PublicUser } from "@dash/core";
import { createSession, createUser, issueApiToken } from "./auth.ts";
import { closeAdapters } from "./adapters/registry.ts";
import { getDb, workspaces } from "./db.ts";
import { destroyAppDatabase, useFreshAppDatabase } from "./test-db.ts";
import { listDashboards } from "./services/dashboards.ts";
import { createDataSource, deleteDataSource, updateDataSource, type DataSourceAccess } from "./services/data-sources.ts";
import { DEV_SEED_WORKSPACE, getDevSeedState, type DevSeedState } from "./services/dev-seed.ts";
import { queryDataSource } from "./services/query.ts";
import { ensurePersonalWorkspace } from "./services/workspaces.ts";
import { Route as DevSeed } from "../routes/api/dev-seed.ts";
import { Route as DataSourceItem } from "../routes/api/data-sources.$id.ts";

type Handler = (input: { request: Request; params: Record<string, string> }) => Promise<Response>;

async function call(method: string, auth: { session?: string; token?: string }, options: { body?: unknown; query?: string } = {}) {
  const headers = new Headers({ "content-type": "application/json" });
  if (auth.token) headers.set("authorization", `Bearer ${auth.token}`);
  else if (auth.session) headers.set("cookie", `dash_session=${auth.session}`);
  const request = new Request(`http://localhost/api/dev-seed${options.query ?? ""}`, {
    method,
    headers,
    ...(options.body === undefined || method === "GET" ? {} : { body: JSON.stringify(options.body) }),
  });
  const handlers = (DevSeed.options.server as { handlers: Record<string, Handler> }).handlers;
  return handlers[method]!({ request, params: {} });
}

/** Polls the run state the same way the Settings page does. */
async function settled(): Promise<DevSeedState> {
  const deadline = Date.now() + 90_000;
  for (;;) {
    const state = await getDevSeedState();
    if (state.status !== "running") return state;
    if (Date.now() > deadline) throw new Error("The seed run did not finish");
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
}

const pgEndpoint = {
  host: process.env.DASH_TEST_POSTGRES_HOST ?? "127.0.0.1",
  port: Number(process.env.DASH_TEST_POSTGRES_PORT ?? 54329),
  user: process.env.DASH_TEST_POSTGRES_USER ?? "dash",
  password: process.env.DASH_TEST_POSTGRES_PASSWORD ?? "dash",
};
const mongoEndpoint = {
  host: process.env.DASH_TEST_MONGODB_HOST ?? "127.0.0.1",
  port: Number(process.env.DASH_TEST_MONGODB_PORT ?? 27029),
  user: process.env.DASH_TEST_MONGODB_USER ?? "dash",
  password: process.env.DASH_TEST_MONGODB_PASSWORD ?? "dash",
  authSource: process.env.DASH_TEST_MONGODB_AUTH_SOURCE ?? "admin",
};
// Fresh warehouse databases: the adapter tests list every schema in `dash`.
const warehouse = `dash_seed_web_${randomBytes(4).toString("hex")}`;
const pgAdmin = new pg.Client({ ...pgEndpoint, database: process.env.DASH_TEST_POSTGRES_DATABASE ?? "dash" });
const mongo = new MongoClient(
  `mongodb://${encodeURIComponent(mongoEndpoint.user)}:${encodeURIComponent(mongoEndpoint.password)}@${mongoEndpoint.host}:${mongoEndpoint.port}/?authSource=${mongoEndpoint.authSource}`,
);

// Each seeding test writes every domain, then queries or removes it.
const SEED_TEST_TIMEOUT = 60_000;

describe("development seeding", () => {
  const previous = { flag: process.env.DEMO_ENVIRONMENT, nodeEnv: process.env.NODE_ENV };
  let admin: PublicUser;
  let session: string;

  beforeAll(async () => {
    await pgAdmin.connect();
    await pgAdmin.query(`CREATE DATABASE ${warehouse}`);
    await mongo.connect();
  });

  afterAll(async () => {
    await pgAdmin.query(`DROP DATABASE IF EXISTS ${warehouse} WITH (FORCE)`);
    await pgAdmin.end();
    await mongo.db(warehouse).dropDatabase();
    await mongo.close();
  });

  function ownerAccess(): DataSourceAccess {
    return { workspaceId: `personal:${admin.id}`, includeUnowned: false };
  }

  beforeEach(async () => {
    await useFreshAppDatabase();
    process.env.DEMO_ENVIRONMENT = "true";
    delete process.env.NODE_ENV;
    admin = await createUser({ email: "admin@example.com", name: "Admin", password: "password123", role: "admin" });
    session = await createSession(admin.id);
  });

  afterEach(async () => {
    await settled().catch(() => undefined);
    await closeAdapters();
    await destroyAppDatabase();
    if (previous.flag === undefined) delete process.env.DEMO_ENVIRONMENT;
    else process.env.DEMO_ENVIRONMENT = previous.flag;
    if (previous.nodeEnv === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = previous.nodeEnv;
  });

  it("answers 404 unless DEMO_ENVIRONMENT is true, and refuses API tokens", async () => {
    delete process.env.DEMO_ENVIRONMENT;
    for (const method of ["GET", "POST", "DELETE"]) {
      expect((await call(method, { session }, { body: {} })).status).toBe(404);
    }
    process.env.DEMO_ENVIRONMENT = "true";
    process.env.NODE_ENV = "production";
    expect((await call("GET", { session })).status).toBe(200);
    delete process.env.NODE_ENV;

    const workspaceId = await ensurePersonalWorkspace(admin.id);
    const { token } = await issueApiToken({ userId: admin.id, workspaceId, name: "ci", scopes: ["read", "write"], expiresAt: null });
    expect((await call("GET", { token })).status).toBe(403);
    expect((await call("GET", { session })).status).toBe(200);
  });

  it("seeds Postgres and MongoDB sources, and every seeded widget returns rows", async () => {
    const postgres = await createDataSource({
      name: "Product Postgres",
      description: "",
      config: { kind: "postgres", ...pgEndpoint, database: warehouse },
      createdBy: admin.id,
    });
    const support = await createDataSource({
      name: "Support MongoDB",
      description: "",
      config: { kind: "mongodb", ...mongoEndpoint, database: warehouse },
      createdBy: admin.id,
    });
    const appDatabase = await createDataSource({
      name: "App database",
      description: "",
      config: { kind: "mongodb", connectionString: process.env.MONGODB_URI! },
      createdBy: admin.id,
    });

    const planned = await (await call("GET", { session }, { query: "?size=small" })).json();
    const statuses = Object.fromEntries(planned.plan.sources.map((item: { id: string; status: string }) => [item.id, item.status]));
    expect(statuses).toEqual({ [postgres.id]: "target", [support.id]: "target", [appDatabase.id]: "refused" });

    expect((await call("POST", { session }, { body: { planId: "stale", size: "small" } })).status).toBe(409);
    const started = await call("POST", { session }, { body: { planId: planned.plan.planId, size: "small" } });
    expect(started.status).toBe(202);
    const busy = await call("POST", { session }, { body: { planId: planned.plan.planId, size: "small" } });
    expect(busy.status).toBe(409);
    // A run must not act on a connection that changes under it.
    const itemHandlers = (DataSourceItem.options.server as { handlers: Record<string, Handler> }).handlers;
    const deleting = await itemHandlers.DELETE!({
      request: new Request(`http://localhost/api/data-sources/${postgres.id}`, { method: "DELETE", headers: { cookie: `dash_session=${session}` } }),
      params: { id: postgres.id },
    });
    expect(deleting.status).toBe(409);

    const state = await settled();
    expect(state.error).toBeNull();
    expect(state.status).toBe("succeeded");
    expect(state.steps.every((step) => step.status === "done" && step.rows > 0)).toBe(true);
    const workspace = await (await workspaces()).findOne({ _id: state.workspaceId! });
    expect(workspace?.name).toBe(DEV_SEED_WORKSPACE);
    const pages = await listDashboards(state.workspaceId!);
    expect(pages.map((page) => page.name).sort()).toEqual(
      ["Customer support", "Executive overview", "Marketing performance", "Product engagement", "Revenue & billing", "Sales pipeline"],
    );
    for (const page of pages) {
      for (const widget of page.widgets) {
        expect([postgres.id, support.id], `${page.name}/${widget.title}`).toContain(widget.dataSourceId);
        const result = await queryDataSource(ownerAccess(), widget.dataSourceId!, widget.query!);
        expect(result.rows.length, `${page.name}/${widget.title}`).toBeGreaterThan(0);
      }
    }

    // A second run replaces the data and the dashboards.
    const again = await call("POST", { session }, { body: { planId: planned.plan.planId, size: "small" } });
    expect(again.status).toBe(202);
    const second = await settled();
    expect(second.status).toBe("succeeded");
    expect(second.workspaceId).toBe(state.workspaceId);
    expect(await listDashboards(state.workspaceId!)).toHaveLength(6);

    // Removal drops the seeded data and dashboards.
    expect((await call("DELETE", { session })).status).toBe(202);
    const removed = await settled();
    expect(removed.status).toBe("succeeded");
    expect(removed.hasSeedData).toBe(false);
    expect(await listDashboards(state.workspaceId!)).toEqual([]);
    const schemas = new pg.Client({ ...pgEndpoint, database: warehouse });
    await schemas.connect();
    try {
      const rows = await schemas.query("SELECT schema_name FROM information_schema.schemata WHERE schema_name LIKE 'fernway_%'");
      expect(rows.rows).toEqual([]);
    } finally {
      await schemas.end();
    }
    expect(await mongo.db(warehouse).listCollections().toArray()).toEqual([]);
  }, SEED_TEST_TIMEOUT);

  async function seedPostgresOnly() {
    const source = await createDataSource({
      name: "Warehouse",
      description: "",
      config: { kind: "postgres", ...pgEndpoint, database: warehouse },
      createdBy: admin.id,
    });
    const planned = await (await call("GET", { session }, { query: "?size=small" })).json();
    expect((await call("POST", { session }, { body: { planId: planned.plan.planId, size: "small" } })).status).toBe(202);
    return source;
  }

  async function fernwaySchemas(database = warehouse): Promise<string[]> {
    const client = new pg.Client({ ...pgEndpoint, database });
    await client.connect();
    try {
      const rows = await client.query("SELECT schema_name FROM information_schema.schemata WHERE schema_name LIKE 'fernway_%' ORDER BY 1");
      return rows.rows.map((row) => String(row.schema_name));
    } finally {
      await client.end();
    }
  }

  async function manifestCount(database: string): Promise<number> {
    const client = new pg.Client({ ...pgEndpoint, database });
    await client.connect();
    try {
      const rows = await client.query(
        "SELECT count(*)::int AS n FROM information_schema.tables WHERE table_schema LIKE 'fernway_%' AND table_name = 'dash_seed_manifest'",
      );
      return Number(rows.rows[0]?.n ?? 0);
    } finally {
      await client.end();
    }
  }

  async function opportunityName(database: string): Promise<string> {
    const client = new pg.Client({ ...pgEndpoint, database });
    await client.connect();
    try {
      const rows = await client.query("SELECT name FROM fernway_crm.opportunities ORDER BY opportunity_id LIMIT 1");
      return String(rows.rows[0]?.name ?? "");
    } finally {
      await client.end();
    }
  }

  async function withPg(database: string, sql: string): Promise<void> {
    const client = new pg.Client({ ...pgEndpoint, database });
    await client.connect();
    try {
      await client.query(sql);
    } finally {
      await client.end();
    }
  }

  async function opportunityCount(database: string): Promise<number> {
    const client = new pg.Client({ ...pgEndpoint, database });
    await client.connect();
    try {
      const rows = await client.query("SELECT count(*)::int AS n FROM fernway_crm.opportunities");
      return Number(rows.rows[0]?.n ?? 0);
    } finally {
      await client.end();
    }
  }

  it("keeps the removal record until a source points at the seeded target again", async () => {
    const source = await seedPostgresOnly();
    expect((await settled()).status).toBe("succeeded");
    const seeded = await fernwaySchemas();
    expect(seeded).toHaveLength(7);

    await updateDataSource(ownerAccess(), source.id, { config: { kind: "postgres", ...pgEndpoint, database: `${warehouse}_moved` } });
    expect((await call("DELETE", { session })).status).toBe(202);
    const blocked = await settled();
    expect(blocked.status).toBe("failed");
    expect(blocked.steps.every((step) => step.status === "failed" && step.error?.includes("points somewhere else"))).toBe(true);
    expect(blocked.hasSeedData).toBe(true);
    expect(await fernwaySchemas()).toEqual(seeded);

    // Deleted, the source leaves no way to the data, so the record stays.
    await deleteDataSource(ownerAccess(), source.id);
    expect((await call("DELETE", { session })).status).toBe(202);
    const orphaned = await settled();
    expect(orphaned.status).toBe("failed");
    expect(orphaned.steps.every((step) => step.error?.includes("No data source points at"))).toBe(true);
    expect(orphaned.hasSeedData).toBe(true);

    // A new source with the original target can remove the data.
    await createDataSource({ name: "Warehouse again", description: "", config: { kind: "postgres", ...pgEndpoint, database: warehouse }, createdBy: admin.id });
    expect((await call("DELETE", { session })).status).toBe(202);
    const removed = await settled();
    expect(removed.status).toBe("succeeded");
    expect(removed.hasSeedData).toBe(false);
    expect(await fernwaySchemas()).toEqual([]);
  }, SEED_TEST_TIMEOUT);

  it("tracks the workspace and each dashboard when a dashboard write fails", async () => {
    const insertOne = Collection.prototype.insertOne;
    let dashboardsWritten = 0;
    const spy = vi.spyOn(Collection.prototype, "insertOne").mockImplementation(function (this: Collection, ...args) {
      if (this.collectionName === "dashboards" && ++dashboardsWritten === 2) {
        return Promise.reject(new Error("Dashboard write failed"));
      }
      return insertOne.apply(this, args);
    });
    let state: DevSeedState;
    try {
      await seedPostgresOnly();
      state = await settled();
    } finally {
      spy.mockRestore();
    }
    expect(state.status).toBe("failed");
    expect(state.error).toBe("Dashboard write failed");
    expect(state.workspaceId).not.toBeNull();
    expect(state.dashboards).toHaveLength(1);
    expect(await listDashboards(state.workspaceId!)).toHaveLength(1);

    expect((await call("DELETE", { session })).status).toBe(202);
    const removed = await settled();
    expect(removed.status).toBe("succeeded");
    expect(await listDashboards(state.workspaceId!)).toEqual([]);
    expect(await fernwaySchemas()).toEqual([]);
  }, SEED_TEST_TIMEOUT);

  it("skips a database that is not there and seeds the other sources", async () => {
    await createDataSource({
      name: "Product Postgres",
      description: "",
      config: { kind: "postgres", ...pgEndpoint, database: warehouse },
      createdBy: admin.id,
    });
    await createDataSource({
      name: "Missing BigQuery",
      description: "",
      config: { kind: "bigquery", projectId: "dash", apiEndpoint: "http://127.0.0.1:59991" },
      createdBy: admin.id,
    });
    const planned = await (await call("GET", { session }, { query: "?size=small" })).json();
    expect((await call("POST", { session }, { body: { planId: planned.plan.planId, size: "small" } })).status).toBe(202);
    const state = await settled();
    const bigQuery = state.steps.filter((step) => step.sourceName === "Missing BigQuery");
    const postgres = state.steps.filter((step) => step.sourceName === "Product Postgres");
    expect(bigQuery.length).toBeGreaterThan(0);
    expect(bigQuery.every((step) => step.status === "skipped")).toBe(true);
    expect(postgres.length).toBeGreaterThan(0);
    expect(postgres.every((step) => step.status === "done" && step.rows > 0)).toBe(true);
    expect(state.status).toBe("succeeded");
    expect(state.error).toBeNull();

    expect((await call("DELETE", { session })).status).toBe(202);
    expect((await settled()).status).toBe("succeeded");
  }, SEED_TEST_TIMEOUT);

  it("rejects a member, an unknown source, and a kind with no writer", async () => {
    const member = await createUser({ email: "member@example.com", name: "Member", password: "password123", role: "member" });
    const memberSession = await createSession(member.id);
    expect((await call("POST", { session: memberSession }, { body: { planId: "x", size: "small" } })).status).toBe(403);
    expect((await call("DELETE", { session: memberSession })).status).toBe(403);

    expect((await call("GET", { session }, { query: "?size=small&sourceId=missing" })).status).toBe(404);
    expect((await call("POST", { session }, { body: { planId: "x", size: "small", sourceId: "missing" } })).status).toBe(404);
    expect((await call("DELETE", { session }, { query: "?sourceId=missing" })).status).toBe(404);

    const stripe = await createDataSource({
      name: "Billing",
      description: "",
      config: { kind: "stripe", apiKey: "sk_test_example" },
      createdBy: admin.id,
    });
    expect((await call("POST", { session }, { body: { planId: "x", size: "small", sourceId: stripe.id } })).status).toBe(400);

    const postgres = await createDataSource({
      name: "Warehouse",
      description: "",
      config: { kind: "postgres", ...pgEndpoint, database: warehouse },
      createdBy: admin.id,
    });
    const automatic = await (await call("GET", { session }, { query: "?size=small" })).json();
    const selected = await (await call("GET", { session }, { query: `?size=small&sourceId=${postgres.id}` })).json();
    expect(selected.plan.assignments).toHaveLength(7);
    expect(new Set(selected.plan.assignments.map((item: { sourceId: string }) => item.sourceId))).toEqual(new Set([postgres.id]));
    expect(selected.plan.planId).not.toBe(automatic.plan.planId);
    expect((await call("POST", { session }, { body: { planId: automatic.plan.planId, size: "small", sourceId: postgres.id } })).status).toBe(409);
  });

  it("removes seed data for one source and leaves the other source intact", async () => {
    const other = `dash_seed_web_b_${randomBytes(4).toString("hex")}`;
    await pgAdmin.query(`CREATE DATABASE ${other}`);
    try {
      const sourceA = await createDataSource({
        name: "Warehouse A",
        description: "",
        config: { kind: "postgres", ...pgEndpoint, database: warehouse },
        createdBy: admin.id,
      });
      const sourceB = await createDataSource({
        name: "Warehouse B",
        description: "",
        config: { kind: "postgres", ...pgEndpoint, database: other },
        createdBy: admin.id,
      });
      const planA = await (await call("GET", { session }, { query: `?size=small&sourceId=${sourceA.id}` })).json();
      const planB = await (await call("GET", { session }, { query: `?size=small&sourceId=${sourceB.id}` })).json();
      expect((await call("POST", { session }, { body: { planId: planA.plan.planId, size: "small", sourceId: sourceA.id } })).status).toBe(202);
      expect((await settled()).status).toBe("succeeded");
      expect((await call("POST", { session }, { body: { planId: planB.plan.planId, size: "small", sourceId: sourceB.id } })).status).toBe(202);
      expect((await settled()).status).toBe("succeeded");

      expect(await fernwaySchemas(warehouse)).toHaveLength(7);
      expect(await manifestCount(warehouse)).toBe(7);
      expect(await fernwaySchemas(other)).toHaveLength(7);
      expect(await manifestCount(other)).toBe(7);
      const rowsBefore = await opportunityCount(other);
      expect(rowsBefore).toBeGreaterThan(0);

      expect((await call("DELETE", { session }, { query: `?sourceId=${sourceA.id}` })).status).toBe(202);
      const removed = await settled();
      expect(removed.status).toBe("succeeded");
      expect(await fernwaySchemas(warehouse)).toEqual([]);
      expect(await fernwaySchemas(other)).toHaveLength(7);
      expect(await manifestCount(other)).toBe(7);
      expect(await opportunityCount(other)).toBe(rowsBefore);

      const kept = await (await call("GET", { session })).json();
      expect(kept.state.hasSeedData).toBe(true);
    } finally {
      await pgAdmin.query(`DROP DATABASE IF EXISTS ${other} WITH (FORCE)`);
    }
  }, 180_000);

  it("seeds every Postgres source, and a second run keeps each database", async () => {
    const other = `dash_seed_web_c_${randomBytes(4).toString("hex")}`;
    await pgAdmin.query(`CREATE DATABASE ${other}`);
    try {
      await createDataSource({
        name: "Warehouse A",
        description: "",
        config: { kind: "postgres", ...pgEndpoint, database: warehouse },
        createdBy: admin.id,
      });
      await createDataSource({
        name: "Warehouse B",
        description: "",
        config: { kind: "postgres", ...pgEndpoint, database: other },
        createdBy: admin.id,
      });
      const planned = await (await call("GET", { session }, { query: "?size=small" })).json();
      const appSources = planned.plan.assignments.filter((item: { domain: string }) => item.domain === "app");
      expect(appSources).toHaveLength(2);
      expect((await call("POST", { session }, { body: { planId: planned.plan.planId, size: "small" } })).status).toBe(202);
      const first = await settled();
      expect(first.status).toBe("succeeded");
      expect(first.steps.filter((step) => step.sourceName === "Warehouse A").every((step) => step.status === "done" && step.rows > 0)).toBe(true);
      expect(first.steps.filter((step) => step.sourceName === "Warehouse B").every((step) => step.status === "done" && step.rows > 0)).toBe(true);
      const rowsA = await opportunityCount(warehouse);
      const rowsB = await opportunityCount(other);
      expect(rowsA).toBeGreaterThan(0);
      expect(rowsB).toBe(rowsA);

      expect((await call("POST", { session }, { body: { planId: planned.plan.planId, size: "small" } })).status).toBe(202);
      const second = await settled();
      expect(second.status).toBe("succeeded");
      expect(await opportunityCount(warehouse)).toBe(rowsA);
      expect(await opportunityCount(other)).toBe(rowsB);
      expect(await manifestCount(warehouse)).toBe(7);
      expect(await manifestCount(other)).toBe(7);
    } finally {
      await pgAdmin.query(`DROP DATABASE IF EXISTS ${other} WITH (FORCE)`);
    }
  }, 180_000);

  it("writes a shared database once and removal of the other source leaves it", async () => {
    await createDataSource({
      name: "Warehouse old",
      description: "",
      config: { kind: "postgres", ...pgEndpoint, database: warehouse },
      createdBy: admin.id,
    });
    await createDataSource({
      name: "Warehouse copy",
      description: "",
      config: { kind: "postgres", ...pgEndpoint, database: warehouse },
      createdBy: admin.id,
    });
    const planned = await (await call("GET", { session }, { query: "?size=small" })).json();
    const appSources = planned.plan.assignments.filter((item: { domain: string; sourceId: string }) => item.domain === "app");
    expect(appSources).toHaveLength(2);
    const writerId = appSources[0]!.sourceId as string;
    const copyId = appSources[1]!.sourceId as string;
    const writerName = planned.plan.sources.find((item: { id: string; name: string }) => item.id === writerId).name as string;
    const copyName = planned.plan.sources.find((item: { id: string; name: string }) => item.id === copyId).name as string;

    expect((await call("POST", { session }, { body: { planId: planned.plan.planId, size: "small" } })).status).toBe(202);
    const seeded = await settled();
    expect(seeded.status).toBe("succeeded");
    expect(seeded.steps.filter((step) => step.sourceName === writerName).every((step) => step.status === "done" && step.rows > 0)).toBe(true);
    expect(seeded.steps.filter((step) => step.sourceName === copyName).every((step) => step.status === "skipped" && step.error?.includes("already writes"))).toBe(true);
    const rows = await opportunityCount(warehouse);
    expect(rows).toBeGreaterThan(0);
    expect(await manifestCount(warehouse)).toBe(7);

    expect((await call("POST", { session }, { body: { planId: planned.plan.planId, size: "small" } })).status).toBe(202);
    const again = await settled();
    expect(again.status).toBe("succeeded");
    expect(await opportunityCount(warehouse)).toBe(rows);
    expect(await manifestCount(warehouse)).toBe(7);

    expect((await call("DELETE", { session }, { query: `?sourceId=${copyId}` })).status).toBe(202);
    const kept = await settled();
    expect(kept.status).toBe("succeeded");
    expect(await fernwaySchemas()).toHaveLength(7);
    expect(await opportunityCount(warehouse)).toBe(rows);

    expect((await call("DELETE", { session }, { query: `?sourceId=${writerId}` })).status).toBe(202);
    const removed = await settled();
    expect(removed.status).toBe("succeeded");
    expect(await fernwaySchemas()).toEqual([]);
  }, 180_000);

  async function freshUntilSettled(): Promise<DevSeedState> {
    const deadline = Date.now() + 120_000;
    let seedBeforeEraseDone = false;
    for (;;) {
      const state = await getDevSeedState();
      const erase = state.steps.filter((step) => step.phase === "erase");
      const seed = state.steps.filter((step) => step.phase === "seed");
      const eraseOpen = erase.some((step) => step.status === "pending" || step.status === "running");
      const seedActive = seed.some((step) => step.status === "running" || step.status === "done");
      if (eraseOpen && seedActive) seedBeforeEraseDone = true;
      if (state.status !== "running") {
        expect(seedBeforeEraseDone).toBe(false);
        return state;
      }
      if (Date.now() > deadline) throw new Error("The seed run did not finish");
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  }

  it("erases one source, then seeds it, and leaves the other source in place", async () => {
    const other = `dash_seed_web_fresh_${randomBytes(4).toString("hex")}`;
    await pgAdmin.query(`CREATE DATABASE ${other}`);
    try {
      const sourceA = await createDataSource({
        name: "Warehouse A",
        description: "",
        config: { kind: "postgres", ...pgEndpoint, database: warehouse },
        createdBy: admin.id,
      });
      const sourceB = await createDataSource({
        name: "Warehouse B",
        description: "",
        config: { kind: "postgres", ...pgEndpoint, database: other },
        createdBy: admin.id,
      });
      const planA = await (await call("GET", { session }, { query: `?size=small&sourceId=${sourceA.id}` })).json();
      const planB = await (await call("GET", { session }, { query: `?size=small&sourceId=${sourceB.id}` })).json();
      expect((await call("POST", { session }, { body: { planId: planA.plan.planId, size: "small", sourceId: sourceA.id } })).status).toBe(202);
      expect((await settled()).status).toBe("succeeded");
      expect((await call("POST", { session }, { body: { planId: planB.plan.planId, size: "small", sourceId: sourceB.id } })).status).toBe(202);
      expect((await settled()).status).toBe("succeeded");

      const original = await opportunityName(warehouse);
      const keptName = await opportunityName(other);
      await withPg(warehouse, "UPDATE fernway_crm.opportunities SET name = 'mutated-marker'");
      await withPg(other, "UPDATE fernway_crm.opportunities SET name = 'mutated-marker'");
      await withPg(warehouse, "DROP TABLE IF EXISTS fernway_crm.team_notes");
      await withPg(warehouse, "CREATE TABLE fernway_crm.team_notes (id int)");
      await withPg(warehouse, "INSERT INTO fernway_crm.team_notes VALUES (7)");
      const again = await (await call("GET", { session }, { query: `?size=small&sourceId=${sourceA.id}` })).json();
      expect(again.erase.targets.every((item: { sourceId: string }) => item.sourceId === sourceA.id)).toBe(true);
      expect(again.erase.targets.length).toBeGreaterThan(0);
      expect(again.erase.kept).toEqual([]);
      expect((await call("POST", { session }, { body: { planId: again.plan.planId, size: "small", sourceId: sourceA.id, fresh: true } })).status).toBe(202);
      expect((await call("POST", { session }, { body: { planId: again.plan.planId, size: "small", sourceId: sourceA.id, fresh: true } })).status).toBe(409);
      const state = await freshUntilSettled();
      expect(state.status).toBe("succeeded");
      expect(state.error).toBeNull();
      const seedAt = state.steps.findIndex((step) => step.phase === "seed");
      expect(seedAt).toBeGreaterThan(0);
      expect(state.steps.slice(0, seedAt).every((step) => step.phase === "erase" && step.status === "done")).toBe(true);
      expect(state.steps.slice(seedAt).every((step) => step.phase === "seed" && step.status === "done" && step.rows > 0)).toBe(true);
      expect(await opportunityName(warehouse)).toBe(original);
      expect(await opportunityName(other)).toBe("mutated-marker");
      expect(await opportunityCount(other)).toBeGreaterThan(0);
      expect(keptName.length).toBeGreaterThan(0);
      const notes = new pg.Client({ ...pgEndpoint, database: warehouse });
      await notes.connect();
      try {
        const rows = await notes.query("SELECT id FROM fernway_crm.team_notes");
        expect(rows.rows).toEqual([{ id: 7 }]);
      } finally {
        await notes.end();
      }
      expect(await manifestCount(warehouse)).toBe(7);
      expect(await manifestCount(other)).toBe(7);
    } finally {
      await withPg(warehouse, "DROP TABLE IF EXISTS fernway_crm.team_notes").catch(() => undefined);
      await pgAdmin.query(`DROP DATABASE IF EXISTS ${other} WITH (FORCE)`);
    }
  }, 240_000);

  it("does not erase rows that another source owns on the same database", async () => {
    await createDataSource({
      name: "Warehouse old",
      description: "",
      config: { kind: "postgres", ...pgEndpoint, database: warehouse },
      createdBy: admin.id,
    });
    await createDataSource({
      name: "Warehouse copy",
      description: "",
      config: { kind: "postgres", ...pgEndpoint, database: warehouse },
      createdBy: admin.id,
    });
    const planned = await (await call("GET", { session }, { query: "?size=small" })).json();
    const appSources = planned.plan.assignments.filter((item: { domain: string; sourceId: string }) => item.domain === "app");
    const writerId = appSources[0]!.sourceId as string;
    const copyId = appSources[1]!.sourceId as string;
    const writerName = planned.plan.sources.find((item: { id: string; name: string }) => item.id === writerId).name as string;
    expect((await call("POST", { session }, { body: { planId: planned.plan.planId, size: "small" } })).status).toBe(202);
    expect((await settled()).status).toBe("succeeded");
    const rows = await opportunityCount(warehouse);
    await withPg(warehouse, "UPDATE fernway_crm.opportunities SET name = 'mutated-marker'");

    const copyPlan = await (await call("GET", { session }, { query: `?size=small&sourceId=${copyId}` })).json();
    expect(copyPlan.erase.targets).toEqual([]);
    expect(copyPlan.erase.kept.length).toBeGreaterThan(0);
    expect(copyPlan.erase.kept.every((item: { ownerName: string }) => item.ownerName === writerName)).toBe(true);
    expect((await call("POST", { session }, { body: { planId: copyPlan.plan.planId, size: "small", sourceId: copyId, fresh: true } })).status).toBe(202);
    const skipped = await settled();
    expect(skipped.status).toBe("succeeded");
    expect(skipped.steps.filter((step) => step.phase === "seed").every((step) => step.status === "skipped")).toBe(true);
    expect(await opportunityName(warehouse)).toBe("mutated-marker");
    expect(await opportunityCount(warehouse)).toBe(rows);
    expect(await manifestCount(warehouse)).toBe(7);

    const writerPlan = await (await call("GET", { session }, { query: `?size=small&sourceId=${writerId}` })).json();
    expect(writerPlan.erase.targets.length).toBeGreaterThan(0);
    expect((await call("POST", { session }, { body: { planId: writerPlan.plan.planId, size: "small", sourceId: writerId, fresh: true } })).status).toBe(202);
    const refreshed = await freshUntilSettled();
    expect(refreshed.status).toBe("succeeded");
    expect(await opportunityName(warehouse)).not.toBe("mutated-marker");
    expect(await opportunityCount(warehouse)).toBe(rows);
    expect(await manifestCount(warehouse)).toBe(7);
  }, 240_000);

  it("clears a failed run, then seeds again, and keeps a user table", async () => {
    const source = await seedPostgresOnly();
    expect((await settled()).status).toBe("succeeded");
    await withPg(warehouse, "DROP TABLE IF EXISTS fernway_crm.team_notes");
    await withPg(warehouse, "CREATE TABLE fernway_crm.team_notes (id int)");
    await withPg(warehouse, "INSERT INTO fernway_crm.team_notes VALUES (7)");
    await withPg(warehouse, "DROP TABLE fernway_crm.leads");
    await (await getDb()).collection<{ _id: string }>("settings").updateOne(
      { _id: "dev-seed" },
      {
        $set: {
          status: "running",
          heartbeatAt: new Date(Date.now() - 10 * 60_000).toISOString(),
          error: "stopped halfway",
          steps: [
            {
              domain: "crm",
              label: "Sales CRM",
              sourceId: source.id,
              sourceName: "Warehouse",
              kind: "postgres",
              namespace: "fernway_crm",
              status: "failed",
              rows: 0,
              error: "stopped halfway",
              phase: "seed",
            },
          ],
        },
      },
    );

    const planned = await (await call("GET", { session }, { query: `?size=small&sourceId=${source.id}` })).json();
    expect((await call("POST", { session }, { body: { planId: planned.plan.planId, size: "small", sourceId: source.id, fresh: true } })).status).toBe(202);
    const state = await settled();
    expect(state.status).toBe("succeeded");
    expect(state.error).toBeNull();
    expect(state.steps.some((step) => step.error === "stopped halfway")).toBe(false);
    expect(await opportunityCount(warehouse)).toBeGreaterThan(0);
    expect(await manifestCount(warehouse)).toBe(7);
    const notes = new pg.Client({ ...pgEndpoint, database: warehouse });
    await notes.connect();
    try {
      expect((await notes.query("SELECT id FROM fernway_crm.team_notes")).rows).toEqual([{ id: 7 }]);
      const leads = await notes.query("SELECT count(*)::int AS n FROM fernway_crm.leads");
      expect(Number(leads.rows[0]?.n ?? 0)).toBeGreaterThan(0);
    } finally {
      await notes.end();
    }
    expect(await listDashboards(state.workspaceId!)).toHaveLength(6);
    await withPg(warehouse, "DROP TABLE IF EXISTS fernway_crm.team_notes");
  }, 180_000);

  it("does not seed when the erase cannot reach the saved target", async () => {
    const source = await seedPostgresOnly();
    expect((await settled()).status).toBe("succeeded");
    const seeded = await fernwaySchemas();
    await updateDataSource(ownerAccess(), source.id, { config: { kind: "postgres", ...pgEndpoint, database: `${warehouse}_moved` } });
    const planned = await (await call("GET", { session }, { query: `?size=small&sourceId=${source.id}` })).json();
    expect((await call("POST", { session }, { body: { planId: planned.plan.planId, size: "small", sourceId: source.id, fresh: true } })).status).toBe(202);
    const state = await settled();
    expect(state.status).toBe("failed");
    expect(state.error).toContain("did not seed");
    expect(state.steps.every((step) => step.phase === "erase")).toBe(true);
    expect(state.steps.some((step) => step.phase === "seed" && step.status === "done")).toBe(false);
    expect(await fernwaySchemas()).toEqual(seeded);
  }, 180_000);
});
