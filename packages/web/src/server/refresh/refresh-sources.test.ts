import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { MongoClient } from "mongodb";
import pg from "pg";
import { createUser } from "../auth.ts";
import { closeAdapters } from "../adapters/registry.ts";
import { dataSources, datasets, getDb, refreshExecutionControl, refreshHistory, refreshJobsV2 } from "../db.ts";
import { createDataSource, dataSourceAccess, dataSourceAccessForWorkspace, getDataSourceConfig } from "../services/data-sources.ts";
import { saveBuiltDataset } from "../services/dataset-build.ts";
import { importMergedDataset } from "../services/datasets.ts";
import { createWorkspace, ensurePersonalWorkspace } from "../services/workspaces.ts";
import { destroyAppDatabase, useFreshAppDatabase } from "../test-db.ts";
import { claimNextRefreshJob, enqueueRefreshJobInsert } from "./queue.ts";
import { runClaimedRefreshJob } from "./runner.ts";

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
  await (await refreshExecutionControl()).insertOne({ _id: "refresh_execution", enabled: true });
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

async function seedJoinStores(adminId: string) {
  const pgName = `dash_pg_${adminId.slice(0, 8)}`;
  const mongoName = `dash_mg_${adminId.slice(0, 8)}`;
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
  return { pgName, mongoName, mongo };
}

async function dropJoinStores(pgName: string, mongoName: string, mongo: MongoClient) {
  await mongo.db(mongoName).dropDatabase();
  await mongo.close();
  await dropPostgres(pgName);
}

const joinSpec = (leftId: string, rightId: string) => ({
  sourceA: { dataSourceId: leftId, resource: "mart_revenue" },
  sourceB: { dataSourceId: rightId, resource: "tickets" },
  joinType: "inner" as const,
  keys: [{ left: "account_id", right: "account_id" }],
  columns: [
    { output: "account_id", source: "a" as const, column: "account_id" },
    { output: "revenue", source: "a" as const, column: "revenue" },
    { output: "note", source: "b" as const, column: "note" },
  ],
  keyCoercion: "strict" as const,
});

describe("refresh source access", () => {
  beforeEach(async () => {
    await useFreshAppDatabase();
    delete process.env.DASH_REFRESH_EXECUTION;
  });
  afterEach(async () => {
    delete process.env.DASH_REFRESH_EXECUTION;
    await closeAdapters();
    await destroyAppDatabase();
  });

  it("refreshes a dataset whose sources have no owner in an admin personal workspace", { timeout: 30_000 }, async () => {
    const admin = await createUser({
      email: "unowned-run@example.com",
      name: "Admin",
      password: "password123",
      role: "admin",
    });
    const workspaceId = await ensurePersonalWorkspace(admin.id);
    const stores = await seedJoinStores(admin.id);
    const left = await createDataSource({
      name: "Postgres Demo Corp",
      description: "",
      config: { kind: "postgres", ...postgresEndpoint(), database: stores.pgName },
      createdBy: admin.id,
      workspaceId,
    });
    const right = await createDataSource({
      name: "Mongo Demo Corp",
      description: "",
      config: { kind: "mongodb", ...mongoEndpoint(), database: stores.mongoName },
      createdBy: admin.id,
      workspaceId,
    });
    await (await dataSources()).updateMany(
      { _id: { $in: [left.id, right.id] } },
      { $unset: { workspaceId: "", createdBy: "" } },
    );
    const sessionAccess = dataSourceAccess({ via: "session", user: admin, workspace: { id: workspaceId } });
    const tokenAccess = dataSourceAccess({ via: "token", user: admin, workspace: { id: workspaceId } });
    expect(await getDataSourceConfig(sessionAccess, left.id)).toBeTruthy();
    expect(await getDataSourceConfig(tokenAccess, left.id)).toBeUndefined();
    const jobAccess = await dataSourceAccessForWorkspace(workspaceId);
    expect(jobAccess).toEqual({ workspaceId, includeUnowned: true });
    expect(await getDataSourceConfig(jobAccess, left.id)).toBeTruthy();
    const built = await saveBuiltDataset({
      viewer: { userId: admin.id, workspaceId, canEdit: true, canManage: true },
      access: sessionAccess,
      origin: "https://dash.example.com",
      name: "Revenue and tickets",
      spec: joinSpec(left.id, right.id),
    });
    await enableSwitch();
    await enqueueRefreshJobInsert({
      workspaceId,
      datasetId: built.id,
      kind: "refresh_dataset",
      trigger: "manual",
      slot: "unowned-1",
    });
    const claimed = await claimNextRefreshJob("owner", workspaceId);
    const result = await runClaimedRefreshJob(claimed!);
    const job = await (await refreshJobsV2()).findOne({ _id: claimed!._id });
    await dropJoinStores(stores.pgName, stores.mongoName, stores.mongo);
    expect(result, `${job?.errorStage ?? ""} ${job?.errorDetail ?? ""}`).toEqual({ ok: true });
    expect(job?.status).toBe("succeeded");
  });

  it("does not refresh a shared workspace dataset from a source with no owner", { timeout: 20_000 }, async () => {
    const admin = await createUser({
      email: "unowned-shared@example.com",
      name: "Admin",
      password: "password123",
      role: "admin",
    });
    const personal = await ensurePersonalWorkspace(admin.id);
    const shared = (await createWorkspace(admin, "Fernway")).id;
    const stores = await seedJoinStores(admin.id);
    const left = await createDataSource({
      name: "Postgres Demo Corp",
      description: "",
      config: { kind: "postgres", ...postgresEndpoint(), database: stores.pgName },
      createdBy: admin.id,
      workspaceId: personal,
    });
    const right = await createDataSource({
      name: "Mongo Demo Corp",
      description: "",
      config: { kind: "mongodb", ...mongoEndpoint(), database: stores.mongoName },
      createdBy: admin.id,
      workspaceId: personal,
    });
    await (await dataSources()).updateMany(
      { _id: { $in: [left.id, right.id] } },
      { $unset: { workspaceId: "", createdBy: "" } },
    );
    const sessionAccess = dataSourceAccess({ via: "session", user: admin, workspace: { id: personal } });
    const built = await importMergedDataset({
      workspaceId: personal,
      createdBy: admin.id,
      origin: "https://dash.example.com",
      access: sessionAccess,
      payload: {
        name: "Shared unowned",
        schema: [
          { name: "account_id", type: "string", nullable: false },
          { name: "revenue", type: "integer", nullable: false },
          { name: "note", type: "string", nullable: true },
        ],
        rows: [{ account_id: "a1", revenue: 10, note: "seen" }],
        spec: {
          ...joinSpec(left.id, right.id),
          filters: [],
          dedupe: "all",
          outputSchema: [
            { name: "account_id", type: "string", nullable: false },
            { name: "revenue", type: "integer", nullable: false },
            { name: "note", type: "string", nullable: true },
          ],
        },
      },
    });
    await (await datasets()).updateOne({ _id: built.id }, { $set: { workspaceId: shared } });
    await enableSwitch();
    await enqueueRefreshJobInsert({
      workspaceId: shared,
      datasetId: built.id,
      kind: "refresh_dataset",
      trigger: "manual",
      slot: "unowned-shared-1",
    });
    const claimed = await claimNextRefreshJob("owner", shared);
    const result = await runClaimedRefreshJob(claimed!);
    const job = await (await refreshJobsV2()).findOne({ _id: claimed!._id });
    const history = await (await refreshHistory()).find({ datasetId: built.id }).toArray();
    await dropJoinStores(stores.pgName, stores.mongoName, stores.mongo);
    expect(result).toMatchObject({ ok: false, code: "refresh_failed" });
    expect(job).toMatchObject({ status: "failed", errorStage: "schema" });
    expect(job?.errorDetail).toBe("schema: Data source not found");
    expect(history[0]).toMatchObject({ status: "failed", errorStage: "schema" });
  });

  it("refreshes a sample workspace dataset when the sample record names the sources", { timeout: 30_000 }, async () => {
    const admin = await createUser({
      email: "sample-run@example.com",
      name: "Admin",
      password: "password123",
      role: "admin",
    });
    const personal = await ensurePersonalWorkspace(admin.id);
    const fernway = (await createWorkspace(admin, "Fernway")).id;
    const stores = await seedJoinStores(admin.id);
    const left = await createDataSource({
      name: "Postgres Demo Corp",
      description: "",
      config: { kind: "postgres", ...postgresEndpoint(), database: stores.pgName },
      createdBy: admin.id,
      workspaceId: personal,
    });
    const right = await createDataSource({
      name: "Mongo Demo Corp",
      description: "",
      config: { kind: "mongodb", ...mongoEndpoint(), database: stores.mongoName },
      createdBy: admin.id,
      workspaceId: personal,
    });
    await (await getDb())
      .collection<{ _id: string; workspaceId: string; owned: Array<{ sourceId: string }> }>("settings")
      .updateOne(
        { _id: "dev-seed" },
        { $set: { workspaceId: fernway, owned: [{ sourceId: left.id }, { sourceId: right.id }] } },
        { upsert: true },
      );
    const fernwayAccess = { workspaceId: fernway, includeUnowned: false };
    expect(await getDataSourceConfig(fernwayAccess, left.id)).toBeTruthy();
    const built = await saveBuiltDataset({
      viewer: { userId: admin.id, workspaceId: fernway, canEdit: true, canManage: true },
      access: fernwayAccess,
      origin: "https://dash.example.com",
      name: "Fernway join",
      spec: joinSpec(left.id, right.id),
    });
    await enableSwitch();
    await enqueueRefreshJobInsert({
      workspaceId: fernway,
      datasetId: built.id,
      kind: "refresh_dataset",
      trigger: "manual",
      slot: "sample-1",
    });
    const claimed = await claimNextRefreshJob("owner", fernway);
    const result = await runClaimedRefreshJob(claimed!);
    const job = await (await refreshJobsV2()).findOne({ _id: claimed!._id });
    await dropJoinStores(stores.pgName, stores.mongoName, stores.mongo);
    expect(result).toEqual({ ok: true });
    expect(job?.status).toBe("succeeded");
  });
});
