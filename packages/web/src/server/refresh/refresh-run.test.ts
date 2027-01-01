import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { MongoClient } from "mongodb";
import pg from "pg";
import { closeAdapters } from "../adapters/registry.ts";
import { datasets, refreshExecutionControl, refreshAudit, refreshHistory, refreshJobsV2, refreshSchedules } from "../db.ts";
import { createDataSource } from "../services/data-sources.ts";
import { saveBuiltDataset } from "../services/dataset-build.ts";
import { ensurePersonalWorkspace } from "../services/workspaces.ts";
import { destroyAppDatabase } from "../test-db.ts";
import { createUser, inTestOrganization, useFreshOrganization } from "../test-organization.ts";
import { getRefreshHistory, setRefreshSchedule } from "./actions.ts";
import { safeRefreshStage, sanitizeRefreshMessage } from "./failure.ts";
import { getRefreshPage } from "./page.ts";
import { scanDueSchedules } from "./scan.ts";
import { claimNextRefreshJob, enqueueRefreshJobInsert } from "./queue.ts";
import { drainRefreshJobs, runClaimedRefreshJob } from "./runner.ts";
import type { WorkspaceAuthContext } from "../http.ts";

inTestOrganization();

function authFor(
  user: { id: string; email: string; name: string; role: "admin" | "member"; createdAt: string },
  workspaceId: string,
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
  };
}

function mongoEndpoint() {
  return {
    host: process.env.DASH_TEST_MONGODB_HOST ?? "127.0.0.1",
    port: Number(process.env.DASH_TEST_MONGODB_PORT ?? "27029"),
    user: process.env.DASH_TEST_MONGODB_USER ?? "dash",
    password: process.env.DASH_TEST_MONGODB_PASSWORD ?? "dash",
    authSource: process.env.DASH_TEST_MONGODB_AUTH_SOURCE ?? "admin",
  };
}

function mongoUri(database: string): string {
  const point = mongoEndpoint();
  return `mongodb://${encodeURIComponent(point.user)}:${encodeURIComponent(point.password)}@${point.host}:${point.port}/${database}?authSource=${encodeURIComponent(point.authSource)}`;
}

function postgresEndpoint() {
  return {
    host: process.env.DASH_TEST_POSTGRES_HOST ?? "127.0.0.1",
    port: Number(process.env.DASH_TEST_POSTGRES_PORT ?? 54329),
    user: process.env.DASH_TEST_POSTGRES_USER ?? "dash",
    password: process.env.DASH_TEST_POSTGRES_PASSWORD ?? "dash",
  };
}

async function enableSwitch() {
  process.env.DASH_REFRESH_EXECUTION = "true";
  await (await refreshExecutionControl()).updateOne({ _id: "refresh_execution" }, { $set: { enabled: true } });
}

async function dropPostgres(name: string): Promise<void> {
  await closeAdapters();
  const drop = new pg.Client({ ...postgresEndpoint(), database: "postgres" });
  await drop.connect();
  await drop.query(
    "SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = $1 AND pid <> pg_backend_pid()",
    [name],
  );
  await drop.query(`DROP DATABASE IF EXISTS ${name}`);
  await drop.end();
}

describe("refresh run", () => {
  beforeEach(async () => {
    await useFreshOrganization();
    delete process.env.DASH_REFRESH_EXECUTION;
  });
  afterEach(async () => {
    delete process.env.DASH_REFRESH_EXECUTION;
    await closeAdapters();
    await destroyAppDatabase();
  });

  it("removes hosts, URIs, credentials, and row values from a failure message", () => {
    const text = sanitizeRefreshMessage(
      'connect failed mongodb://dash:s3cret@127.0.0.1:27029/fernway password=s3cret host=db.internal value "row-secret" dup key: { account_id: "a1" } connect ECONNREFUSED dbhost:5432 getaddrinfo ENOTFOUND warehouse NJS-503: connection to host warehouse cannot be established password authentication failed for user reader',
    );
    expect(text).not.toContain("s3cret");
    expect(text).not.toContain("mongodb://");
    expect(text).not.toContain("127.0.0.1");
    expect(text).not.toContain("db.internal");
    expect(text).not.toContain("row-secret");
    expect(text).not.toContain("a1");
    expect(text).not.toContain("dbhost");
    expect(text).not.toContain("warehouse");
    expect(text).not.toContain("reader");
    expect(text).toContain("[removed]");
    expect(safeRefreshStage("mongodb://dash:s3cret@127.0.0.1:27017")).toBe("schema");
    expect(safeRefreshStage("build")).toBe("build");
    expect(sanitizeRefreshMessage("Output column note must have type string and nullable false.")).toBe(
      "Output column note must have type string and nullable false.",
    );
  });

  it("refreshes a Postgres and Mongo dataset when the Mongo sample misses a null", { timeout: 30_000 }, async () => {
    const admin = await createUser({
      email: "multi-run@example.com",
      name: "Admin",
      password: "password123",
      role: "admin",
    });
    const workspaceId = await ensurePersonalWorkspace(admin.id);
    const pgName = `dash_pg_${admin.id.slice(0, 8)}`;
    const mongoName = `dash_mg_${admin.id.slice(0, 8)}`;
    const pgAdmin = new pg.Client({ ...postgresEndpoint(), database: "postgres" });
    await pgAdmin.connect();
    await pgAdmin.query(`DROP DATABASE IF EXISTS ${pgName}`);
    await pgAdmin.query(`CREATE DATABASE ${pgName}`);
    await pgAdmin.end();
    const pgDb = new pg.Client({ ...postgresEndpoint(), database: pgName });
    await pgDb.connect();
    await pgDb.query("CREATE TABLE mart_revenue (account_id text primary key, revenue integer not null)");
    const values = Array.from({ length: 60 }, (_, index) => `('a${index}', ${index})`).join(",");
    await pgDb.query(`INSERT INTO mart_revenue VALUES ${values}`);
    await pgDb.end();
    const mongo = new MongoClient(mongoUri(mongoName));
    await mongo.connect();
    await mongo.db(mongoName).collection("tickets").insertMany(
      Array.from({ length: 60 }, (_, index) =>
        index < 50
          ? { account_id: `a${index}`, status: "open", note: "seen" }
          : { account_id: `a${index}`, status: "open" },
      ),
    );
    const left = await createDataSource({
      name: "Postgres Demo Corp",
      description: "",
      config: { kind: "postgres", ...postgresEndpoint(), database: pgName },
      createdBy: admin.id,
      workspaceId,
    });
    const right = await createDataSource({
      name: "Mongo Demo Corp",
      description: "",
      config: { kind: "mongodb", ...mongoEndpoint(), database: mongoName },
      createdBy: admin.id,
      workspaceId,
    });
    const built = await saveBuiltDataset({
      viewer: { userId: admin.id, workspaceId, canEdit: true, canManage: true },
      access: { workspaceId, includeUnowned: false },
      origin: "https://dash.example.com",
      name: "Revenue and tickets",
      spec: {
        sourceA: { dataSourceId: left.id, resource: "mart_revenue" },
        sourceB: { dataSourceId: right.id, resource: "tickets" },
        joinType: "inner",
        keys: [{ left: "account_id", right: "account_id" }],
        columns: [
          { output: "account_id", source: "a", column: "account_id" },
          { output: "revenue", source: "a", column: "revenue" },
          { output: "note", source: "b", column: "note" },
        ],
        keyCoercion: "strict",
      },
    });
    const stored = await (await datasets()).findOne({ _id: built.id });
    expect(stored?.spec && "outputSchema" in stored.spec ? stored.spec.outputSchema : null).toEqual(
      expect.arrayContaining([expect.objectContaining({ name: "note", nullable: true })]),
    );
    await enableSwitch();
    await enqueueRefreshJobInsert({
      workspaceId,
      datasetId: built.id,
      kind: "refresh_dataset",
      trigger: "manual",
      slot: "multi-1",
    });
    const claimed = await claimNextRefreshJob("owner", workspaceId);
    const result = await runClaimedRefreshJob(claimed!);
    const job = await (await refreshJobsV2()).findOne({ _id: claimed!._id });
    const history = await (await refreshHistory()).find({ datasetId: built.id }).toArray();
    const refreshed = await (await datasets()).findOne({ _id: built.id });
    const audit = await (await refreshAudit()).findOne({ targetId: claimed!._id });
    await setRefreshSchedule(authFor(admin, workspaceId), {
      datasetId: built.id,
      kind: "every_n_minutes",
      intervalMinutes: 15,
    });
    await enqueueRefreshJobInsert({
      workspaceId,
      datasetId: built.id,
      kind: "refresh_dataset",
      trigger: "manual",
      slot: "multi-2",
    });
    const claimedAgain = await claimNextRefreshJob("owner", workspaceId);
    const second = await runClaimedRefreshJob(claimedAgain!);
    const schedule = await (await refreshSchedules()).findOne({ workspaceId, datasetId: built.id });
    await mongo.db(mongoName).dropDatabase();
    await mongo.close();
    await dropPostgres(pgName);
    expect(result).toEqual({ ok: true });
    expect(job?.status).toBe("succeeded");
    expect(history).toHaveLength(1);
    expect(history[0]).toMatchObject({ status: "succeeded", rowCount: 60 });
    // MongoDB deletes a record only when this field is a Date.
    const days = [job, history[0], audit].map((row) => Math.round((row!.expireAt!.getTime() - Date.now()) / 86_400_000));
    expect(days).toEqual([14, 90, 365]);
    expect(history[0]?.snapshotId).toBe(refreshed?.currentSnapshotId);
    expect(refreshed?.rowCount).toBe(60);
    expect(refreshed?.schema).toEqual(stored?.schema);
    expect(second).toEqual({ ok: true });
    expect(schedule?.lastRunAt).toBeNull();
    expect(schedule?.lastRefreshAt).toBeTruthy();
  });

  it("stops a refresh when the rebuilt columns differ from the stored dataset schema", { timeout: 30_000 }, async () => {
    const admin = await createUser({
      email: "drift-columns@example.com",
      name: "Admin",
      password: "password123",
      role: "admin",
    });
    const workspaceId = await ensurePersonalWorkspace(admin.id);
    const pgName = `dash_pg_${admin.id.slice(0, 8)}`;
    const mongoName = `dash_mg_${admin.id.slice(0, 8)}`;
    const pgAdmin = new pg.Client({ ...postgresEndpoint(), database: "postgres" });
    await pgAdmin.connect();
    await pgAdmin.query(`DROP DATABASE IF EXISTS ${pgName}`);
    await pgAdmin.query(`CREATE DATABASE ${pgName}`);
    await pgAdmin.end();
    const pgDb = new pg.Client({ ...postgresEndpoint(), database: pgName });
    await pgDb.connect();
    await pgDb.query("CREATE TABLE mart_revenue (account_id text primary key, revenue integer not null)");
    await pgDb.query("INSERT INTO mart_revenue VALUES ('a1', 10)");
    await pgDb.end();
    const mongo = new MongoClient(mongoUri(mongoName));
    await mongo.connect();
    await mongo.db(mongoName).collection("tickets").insertOne({ account_id: "a1", note: "seen" });
    const left = await createDataSource({
      name: "Postgres Demo Corp",
      description: "",
      config: { kind: "postgres", ...postgresEndpoint(), database: pgName },
      createdBy: admin.id,
      workspaceId,
    });
    const right = await createDataSource({
      name: "Mongo Demo Corp",
      description: "",
      config: { kind: "mongodb", ...mongoEndpoint(), database: mongoName },
      createdBy: admin.id,
      workspaceId,
    });
    const built = await saveBuiltDataset({
      viewer: { userId: admin.id, workspaceId, canEdit: true, canManage: true },
      access: { workspaceId, includeUnowned: false },
      origin: "https://dash.example.com",
      name: "Revenue drift",
      spec: {
        sourceA: { dataSourceId: left.id, resource: "mart_revenue" },
        sourceB: { dataSourceId: right.id, resource: "tickets" },
        joinType: "inner",
        keys: [{ left: "account_id", right: "account_id" }],
        columns: [
          { output: "account_id", source: "a", column: "account_id" },
          { output: "revenue", source: "a", column: "revenue" },
        ],
        keyCoercion: "strict",
      },
    });
    const before = await (await datasets()).findOne({ _id: built.id });
    await (await datasets()).updateOne(
      { _id: built.id },
      { $set: { schema: [{ name: "account_id", type: "string", nullable: false }] } },
    );
    await enableSwitch();
    await enqueueRefreshJobInsert({
      workspaceId,
      datasetId: built.id,
      kind: "refresh_dataset",
      trigger: "manual",
      slot: "drift-columns-1",
    });
    const claimed = await claimNextRefreshJob("owner", workspaceId);
    const result = await runClaimedRefreshJob(claimed!);
    const job = await (await refreshJobsV2()).findOne({ _id: claimed!._id });
    const history = await (await refreshHistory()).find({ datasetId: built.id }).toArray();
    const after = await (await datasets()).findOne({ _id: built.id });
    await mongo.db(mongoName).dropDatabase();
    await mongo.close();
    await dropPostgres(pgName);
    expect(result).toMatchObject({ ok: false, code: "schema_drift" });
    expect(job?.status).toBe("failed");
    expect(history).toHaveLength(1);
    expect(history[0]).toMatchObject({ status: "failed", rowCount: null, snapshotId: null });
    expect(history[0]?.schemaHash).toBeTruthy();
    expect(history[0]?.errorStage).toBe("schema");
    expect(history[0]?.errorDetail).toBe("schema: The dataset schema changed.");
    expect(after?.schema).toEqual([{ name: "account_id", type: "string", nullable: false }]);
    expect(after?.currentSnapshotId).toBe(before?.currentSnapshotId);
    expect(after?.rowCount).toBe(before?.rowCount);
  });

  it("marks a failed job failed and keeps lastRefreshAt on the last success", { timeout: 20_000 }, async () => {
    const admin = await createUser({
      email: "fail-run@example.com",
      name: "Admin",
      password: "password123",
      role: "admin",
    });
    const workspaceId = await ensurePersonalWorkspace(admin.id);
    const source = await createDataSource({
      name: "Broken store",
      description: "",
      config: {
        kind: "mongodb",
        connectionString: "mongodb://dash:s3cret@127.0.0.1:1/missing?authSource=admin",
      },
      createdBy: admin.id,
      workspaceId,
    });
    const other = await createDataSource({
      name: "Broken pair",
      description: "",
      config: {
        kind: "mongodb",
        connectionString: "mongodb://dash:s3cret@127.0.0.1:1/missing?authSource=admin",
      },
      createdBy: admin.id,
      workspaceId,
    });
    const { importMergedDataset } = await import("../services/datasets.ts");
    const summary = await importMergedDataset({
      workspaceId,
      createdBy: admin.id,
      origin: "https://dash.example.com",
      access: { workspaceId, includeUnowned: false },
      payload: {
        name: "Broken join",
        schema: [{ name: "account_id", type: "string", nullable: false }],
        rows: [{ account_id: "keep" }],
        spec: {
          sourceA: { dataSourceId: source.id, resource: "orders" },
          sourceB: { dataSourceId: other.id, resource: "customers" },
          joinType: "inner",
          keys: [{ left: "account_id", right: "account_id" }],
          columns: [{ output: "account_id", source: "a", column: "account_id" }],
          filters: [],
          dedupe: "all",
          keyCoercion: "strict",
          outputSchema: [{ name: "account_id", type: "string", nullable: false }],
        },
      },
    });
    await setRefreshSchedule(authFor(admin, workspaceId), {
      datasetId: summary.id,
      kind: "every_n_minutes",
      intervalMinutes: 15,
    });
    await enableSwitch();
    await (await refreshSchedules()).updateOne(
      { workspaceId, datasetId: summary.id },
      { $set: { nextRunAt: "2020-01-01T00:00:00.000Z", lastRefreshAt: "2026-01-01T00:00:00.000Z" } },
    );
    const scan = await scanDueSchedules(new Date("2026-12-24T12:00:00.000Z"), workspaceId);
    expect(scan.queued).toBe(1);
    await drainRefreshJobs(workspaceId, 1);
    const job = await (await refreshJobsV2()).findOne({ datasetId: summary.id });
    const schedule = await (await refreshSchedules()).findOne({ workspaceId, datasetId: summary.id });
    const history = await getRefreshHistory(authFor(admin, workspaceId), summary.id);
    const page = await getRefreshPage(authFor(admin, workspaceId));
    expect(job).toMatchObject({ status: "failed", errorCode: "refresh_failed", errorStage: "schema" });
    expect(job?.errorStage).toBe("schema");
    expect(job?.errorStage).not.toContain("s3cret");
    expect(job?.errorStage).not.toContain("mongodb://");
    expect(job?.errorStage).not.toContain("127.0.0.1");
    expect(job?.errorDetail).toMatch(/^schema: /);
    expect(job?.errorDetail).not.toContain("s3cret");
    expect(job?.errorDetail).not.toContain("mongodb://");
    expect(job?.errorDetail).not.toContain("127.0.0.1");
    expect(await claimNextRefreshJob("owner", workspaceId, new Date(Date.now() + 15_000))).toBeNull();
    expect(schedule?.lastRunAt).toBe("2026-12-24T12:00:00.000Z");
    expect(schedule?.lastRefreshAt).toBe("2026-01-01T00:00:00.000Z");
    expect(history.ok).toBe(true);
    if (history.ok) {
      expect(history.history).toHaveLength(1);
      expect(history.history[0]).toMatchObject({
        status: "failed",
        rowCount: null,
        snapshotId: null,
        errorStage: "schema",
      });
      expect(history.history[0]?.errorDetail).toBe(job?.errorDetail);
    }
    if (page.ok) {
      expect(page.datasets.find((row) => row.id === summary.id)?.lastRefreshAt).toBe("2026-01-01T00:00:00.000Z");
    }
  });
});
