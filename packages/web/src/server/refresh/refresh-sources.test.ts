import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { MongoClient } from "mongodb";
import pg from "pg";
import { issueApiToken } from "../auth.ts";
import { closeAdapters } from "../adapters/registry.ts";
import { dataSources, datasets, organizationCollection, refreshExecutionControl, refreshHistory, refreshJobsV2, users } from "../db.ts";
import { createDataSource, dataSourceAccess, dataSourceAccessForDataset, getDataSourceConfig, listDataSources } from "../services/data-sources.ts";
import { saveBuiltDataset } from "../services/dataset-build.ts";
import { importMergedDataset } from "../services/datasets.ts";
import { createWorkspace, ensurePersonalWorkspace, setWorkspaceMember } from "../services/workspaces.ts";
import { destroyAppDatabase } from "../test-db.ts";
import { createUser, inTestOrganization, useFreshOrganization } from "../test-organization.ts";
import { claimNextRefreshJob, enqueueRefreshJobInsert } from "./queue.ts";
import { runClaimedRefreshJob } from "./runner.ts";

inTestOrganization();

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
  await (await refreshExecutionControl()).updateOne(
    { _id: "refresh_execution" },
    { $set: { enabled: true } },
    { upsert: true },
  );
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

function dummyConfig() {
  return { kind: "postgres" as const, host: "127.0.0.1", database: "missing", user: "dash" };
}

function storedJoinPayload(name: string, leftId: string, rightId: string) {
  return {
    name,
    schema: [
      { name: "account_id", type: "string", nullable: false },
      { name: "revenue", type: "integer", nullable: false },
      { name: "note", type: "string", nullable: true },
    ],
    rows: [{ account_id: "a1", revenue: 10, note: "seen" }],
    spec: {
      ...joinSpec(leftId, rightId),
      filters: [],
      dedupe: "all",
      outputSchema: [
        { name: "account_id", type: "string", nullable: false },
        { name: "revenue", type: "integer", nullable: false },
        { name: "note", type: "string", nullable: true },
      ],
    },
  };
}

function expectSourceLookupMiss(detail: string | null | undefined, sourceId: string) {
  expect(detail).toContain("Data source not found");
  expect(detail).toContain(`id ${sourceId}`);
  expect(detail).toContain("owner found yes");
  expect(detail).toContain("scopes dataset");
  expect(detail).toContain("personal ");
  expect(detail).toContain("source ");
}

async function runQueuedRefresh(workspaceId: string, datasetId: string, slot: string, credentialId?: string) {
  await enableSwitch();
  await enqueueRefreshJobInsert({
    workspaceId,
    datasetId,
    kind: "refresh_dataset",
    trigger: "manual",
    slot,
    credentialId: credentialId ?? null,
  });
  const claimed = await claimNextRefreshJob("owner", workspaceId);
  const result = await runClaimedRefreshJob(claimed!);
  const job = await (await refreshJobsV2()).findOne({ _id: claimed!._id });
  const history = await (await refreshHistory()).find({ datasetId }).toArray();
  return { result, job, history };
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
    await useFreshOrganization();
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
    const built = await saveBuiltDataset({
      viewer: { userId: admin.id, workspaceId, canEdit: true, canManage: true },
      access: sessionAccess,
      origin: "https://dash.example.com",
      name: "Revenue and tickets",
      spec: joinSpec(left.id, right.id),
    });
    const jobAccess = await dataSourceAccessForDataset({ workspaceId, createdBy: admin.id });
    expect(jobAccess).toEqual({
      workspaceId,
      includeUnowned: true,
      ownerUserId: admin.id,
      ownerIsAdmin: true,
    });
    expect(await getDataSourceConfig(jobAccess!, left.id)).toBeTruthy();
    const token = await issueApiToken({
      userId: admin.id,
      workspaceId,
      name: "refresh",
      scopes: ["read", "write", "mcp"],
      expiresAt: null,
      refreshRole: "data_management",
    });
    const ran = await runQueuedRefresh(workspaceId, built.id, "unowned-1", token.record.id);
    await dropJoinStores(stores.pgName, stores.mongoName, stores.mongo);
    expect(ran.result, `${ran.job?.errorStage ?? ""} ${ran.job?.errorDetail ?? ""}`).toEqual({ ok: true });
    expect(ran.job?.status).toBe("succeeded");
  });

  it("refreshes a Fernway dataset from Demo Corp sources the owner can query", { timeout: 30_000 }, async () => {
    const admin = await createUser({
      email: "fernway-demo@example.com",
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
    for (const name of ["Snowflake Demo Corp", "MySQL Demo Corp", "Oracle Demo Corp", "Neo4j Demo Corp"]) {
      await createDataSource({
        name,
        description: "",
        config: dummyConfig(),
        createdBy: admin.id,
        workspaceId: fernway,
      });
    }
    const fernwaySession = dataSourceAccess({ via: "session", user: admin, workspace: { id: fernway } });
    const fernwayToken = dataSourceAccess({ via: "token", user: admin, workspace: { id: fernway } });
    const personalSession = dataSourceAccess({ via: "session", user: admin, workspace: { id: personal } });
    expect(await getDataSourceConfig(fernwaySession, left.id)).toBeUndefined();
    expect(await getDataSourceConfig(fernwayToken, left.id)).toBeUndefined();
    expect((await listDataSources(fernwaySession)).map((source) => source.name).sort()).toEqual([
      "MySQL Demo Corp",
      "Neo4j Demo Corp",
      "Oracle Demo Corp",
      "Snowflake Demo Corp",
    ]);
    expect(await getDataSourceConfig(personalSession, left.id)).toBeTruthy();
    expect(await getDataSourceConfig(personalSession, right.id)).toBeTruthy();
    const built = await saveBuiltDataset({
      viewer: { userId: admin.id, workspaceId: personal, canEdit: true, canManage: true },
      access: personalSession,
      origin: "https://dash.example.com",
      name: "Late-Stage Sales Opportunities with Support SLA Breaches",
      spec: joinSpec(left.id, right.id),
    });
    await (await datasets()).updateOne({ _id: built.id }, { $set: { workspaceId: fernway } });
    const jobAccess = await dataSourceAccessForDataset({ workspaceId: fernway, createdBy: admin.id });
    expect(await getDataSourceConfig(jobAccess!, left.id)).toBeTruthy();
    expect(await getDataSourceConfig(jobAccess!, right.id)).toBeTruthy();
    const ran = await runQueuedRefresh(fernway, built.id, "fernway-demo-1");
    await dropJoinStores(stores.pgName, stores.mongoName, stores.mongo);
    expect(ran.result, `${ran.job?.errorStage ?? ""} ${ran.job?.errorDetail ?? ""}`).toEqual({ ok: true });
    expect(ran.job?.status).toBe("succeeded");
  });

  it("refreshes a personal dataset from Fernway sources the owner can query", { timeout: 30_000 }, async () => {
    const admin = await createUser({
      email: "personal-fernway-demo@example.com",
      name: "Admin",
      password: "password123",
      role: "admin",
    });
    const personal = await ensurePersonalWorkspace(admin.id);
    const fernway = (await createWorkspace(admin, "Fernway")).id;
    const stores = await seedJoinStores(admin.id);
    const pgDb = new pg.Client({ ...postgresEndpoint(), database: stores.pgName });
    await pgDb.connect();
    await pgDb.query("CREATE SCHEMA fernway_crm");
    await pgDb.query(
      "CREATE TABLE fernway_crm.opportunities (account_id text primary key, revenue integer not null)",
    );
    await pgDb.query("INSERT INTO fernway_crm.opportunities VALUES ('a1', 10)");
    await pgDb.end();
    await stores.mongo.db(stores.mongoName).collection("support_tickets").insertOne({ account_id: "a1", note: "seen" });
    const left = await createDataSource({
      name: "Postgres Demo Corp",
      description: "",
      config: { kind: "postgres", ...postgresEndpoint(), database: stores.pgName },
      createdBy: admin.id,
      workspaceId: fernway,
    });
    const right = await createDataSource({
      name: "Mongo Demo Corp",
      description: "",
      config: { kind: "mongodb", ...mongoEndpoint(), database: stores.mongoName },
      createdBy: admin.id,
      workspaceId: fernway,
    });
    for (const name of ["Snowflake Demo Corp", "MySQL Demo Corp", "Oracle Demo Corp", "Neo4j Demo Corp"]) {
      await createDataSource({
        name,
        description: "",
        config: dummyConfig(),
        createdBy: admin.id,
        workspaceId: personal,
      });
    }
    const fernwaySession = dataSourceAccess({ via: "session", user: admin, workspace: { id: fernway } });
    const personalSession = dataSourceAccess({ via: "session", user: admin, workspace: { id: personal } });
    const personalToken = dataSourceAccess({ via: "token", user: admin, workspace: { id: personal } });
    expect(await getDataSourceConfig(personalSession, left.id)).toBeUndefined();
    expect(await getDataSourceConfig(personalSession, right.id)).toBeUndefined();
    expect(await getDataSourceConfig(personalToken, left.id)).toBeUndefined();
    expect((await listDataSources(personalSession)).map((source) => source.name).sort()).toEqual([
      "MySQL Demo Corp",
      "Neo4j Demo Corp",
      "Oracle Demo Corp",
      "Snowflake Demo Corp",
    ]);
    expect(await getDataSourceConfig(fernwaySession, left.id)).toBeTruthy();
    expect(await getDataSourceConfig(fernwaySession, right.id)).toBeTruthy();
    const spec = {
      sourceA: { dataSourceId: left.id, resource: "fernway_crm.opportunities" },
      sourceB: { dataSourceId: right.id, resource: "support_tickets" },
      joinType: "inner" as const,
      keys: [{ left: "account_id", right: "account_id" }],
      columns: [
        { output: "account_id", source: "a" as const, column: "account_id" },
        { output: "revenue", source: "a" as const, column: "revenue" },
        { output: "note", source: "b" as const, column: "note" },
      ],
      keyCoercion: "strict" as const,
    };
    const built = await saveBuiltDataset({
      viewer: { userId: admin.id, workspaceId: fernway, canEdit: true, canManage: true },
      access: fernwaySession,
      origin: "https://dash.example.com",
      name: "Late-Stage Sales Opportunities with Support SLA Breaches",
      spec,
    });
    await (await datasets()).updateOne(
      { _id: built.id },
      { $set: { workspaceId: personal, createdBy: admin.id } },
    );
    const stored = await (await datasets()).findOne({ _id: built.id });
    expect(stored).toMatchObject({ workspaceId: personal, createdBy: admin.id });
    expect(stored?.sources?.map((source) => source.dataSourceId).sort()).toEqual([left.id, right.id].sort());
    const jobAccess = await dataSourceAccessForDataset({ workspaceId: personal, createdBy: admin.id });
    expect(await getDataSourceConfig(jobAccess!, left.id)).toBeTruthy();
    expect(await getDataSourceConfig(jobAccess!, right.id)).toBeTruthy();
    const ran = await runQueuedRefresh(personal, built.id, "personal-fernway-demo-1");
    await dropJoinStores(stores.pgName, stores.mongoName, stores.mongo);
    expect(ran.result, `${ran.job?.errorStage ?? ""} ${ran.job?.errorDetail ?? ""}`).toEqual({ ok: true });
    expect(ran.job?.status).toBe("succeeded");
  });

  it("refreshes a personal dataset from a sample source stored in another personal workspace", { timeout: 30_000 }, async () => {
    const admin = await createUser({
      email: "sample-owner-admin@example.com",
      name: "Admin",
      password: "password123",
      role: "admin",
    });
    const seedUser = await createUser({
      email: "sample-seed-user@example.com",
      name: "Seed",
      password: "password123",
      role: "member",
    });
    const personal = await ensurePersonalWorkspace(admin.id);
    const seedPersonal = await ensurePersonalWorkspace(seedUser.id);
    const fernway = (await createWorkspace(admin, "Fernway")).id;
    const stores = await seedJoinStores(admin.id);
    const pgDb = new pg.Client({ ...postgresEndpoint(), database: stores.pgName });
    await pgDb.connect();
    await pgDb.query("CREATE SCHEMA fernway_crm");
    await pgDb.query(
      "CREATE TABLE fernway_crm.opportunities (account_id text primary key, revenue integer not null)",
    );
    await pgDb.query("INSERT INTO fernway_crm.opportunities VALUES ('a1', 10)");
    await pgDb.end();
    await stores.mongo.db(stores.mongoName).collection("support_tickets").insertOne({ account_id: "a1", note: "seen" });
    const left = await createDataSource({
      name: "Postgres Demo Corp",
      description: "",
      config: { kind: "postgres", ...postgresEndpoint(), database: stores.pgName },
      createdBy: seedUser.id,
      workspaceId: seedPersonal,
    });
    const right = await createDataSource({
      name: "Mongo Demo Corp",
      description: "",
      config: { kind: "mongodb", ...mongoEndpoint(), database: stores.mongoName },
      createdBy: seedUser.id,
      workspaceId: seedPersonal,
    });
    await (await organizationCollection<{ _id: string; workspaceId: string; owned: Array<{ sourceId: string }> }>("settings")).updateOne(
        { _id: "dev-seed" },
        { $set: { workspaceId: fernway, owned: [{ sourceId: left.id }, { sourceId: right.id }] } },
        { upsert: true },
      );
    const fernwaySession = dataSourceAccess({ via: "session", user: admin, workspace: { id: fernway } });
    const personalSession = dataSourceAccess({ via: "session", user: admin, workspace: { id: personal } });
    const personalToken = dataSourceAccess({ via: "token", user: admin, workspace: { id: personal } });
    const seedSession = dataSourceAccess({ via: "session", user: seedUser, workspace: { id: seedPersonal } });
    expect(await getDataSourceConfig(seedSession, left.id)).toBeTruthy();
    expect(await getDataSourceConfig(personalSession, left.id)).toBeUndefined();
    expect(await getDataSourceConfig(personalSession, right.id)).toBeUndefined();
    expect(await getDataSourceConfig(personalToken, left.id)).toBeUndefined();
    expect(await getDataSourceConfig(fernwaySession, left.id)).toBeTruthy();
    expect(await getDataSourceConfig(fernwaySession, right.id)).toBeTruthy();
    expect((await listDataSources(fernwaySession)).map((source) => source.name).sort()).toEqual([
      "Mongo Demo Corp",
      "Postgres Demo Corp",
    ]);
    const spec = {
      sourceA: { dataSourceId: left.id, resource: "fernway_crm.opportunities" },
      sourceB: { dataSourceId: right.id, resource: "support_tickets" },
      joinType: "inner" as const,
      keys: [{ left: "account_id", right: "account_id" }],
      columns: [
        { output: "account_id", source: "a" as const, column: "account_id" },
        { output: "revenue", source: "a" as const, column: "revenue" },
        { output: "note", source: "b" as const, column: "note" },
      ],
      keyCoercion: "strict" as const,
    };
    const built = await saveBuiltDataset({
      viewer: { userId: admin.id, workspaceId: fernway, canEdit: true, canManage: true },
      access: fernwaySession,
      origin: "https://dash.example.com",
      name: "Late-Stage Sales Opportunities with Support SLA Breaches",
      spec,
    });
    await (await datasets()).updateOne(
      { _id: built.id },
      { $set: { workspaceId: personal, createdBy: admin.id } },
    );
    const stored = await (await datasets()).findOne({ _id: built.id });
    const storedLeft = await (await dataSources()).findOne({ _id: left.id });
    expect(stored).toMatchObject({ workspaceId: personal, createdBy: admin.id });
    expect(storedLeft).toMatchObject({ workspaceId: seedPersonal, createdBy: seedUser.id });
    const jobAccess = await dataSourceAccessForDataset({ workspaceId: personal, createdBy: admin.id });
    expect(await getDataSourceConfig(jobAccess!, left.id)).toBeTruthy();
    expect(await getDataSourceConfig(jobAccess!, right.id)).toBeTruthy();
    const ran = await runQueuedRefresh(personal, built.id, "sample-personal-demo-1");
    await dropJoinStores(stores.pgName, stores.mongoName, stores.mongo);
    expect(ran.result, `${ran.job?.errorStage ?? ""} ${ran.job?.errorDetail ?? ""}`).toEqual({ ok: true });
    expect(ran.job?.status).toBe("succeeded");
  });

  it("stops a sample source refresh when the member owner loses the sample workspace", { timeout: 20_000 }, async () => {
    const admin = await createUser({
      email: "sample-member-admin@example.com",
      name: "Admin",
      password: "password123",
      role: "admin",
    });
    const member = await createUser({
      email: "sample-member-owner@example.com",
      name: "Member",
      password: "password123",
      role: "member",
    });
    const seedUser = await createUser({
      email: "sample-member-seed@example.com",
      name: "Seed",
      password: "password123",
      role: "member",
    });
    const personal = await ensurePersonalWorkspace(member.id);
    const seedPersonal = await ensurePersonalWorkspace(seedUser.id);
    const fernway = (await createWorkspace(admin, "Fernway")).id;
    await setWorkspaceMember(admin, fernway, member.id, "editor");
    const left = await createDataSource({
      name: "Postgres Demo Corp",
      description: "",
      config: dummyConfig(),
      createdBy: seedUser.id,
      workspaceId: seedPersonal,
    });
    const right = await createDataSource({
      name: "Mongo Demo Corp",
      description: "",
      config: dummyConfig(),
      createdBy: seedUser.id,
      workspaceId: seedPersonal,
    });
    await (await organizationCollection<{ _id: string; workspaceId: string; owned: Array<{ sourceId: string }> }>("settings")).updateOne(
        { _id: "dev-seed" },
        { $set: { workspaceId: fernway, owned: [{ sourceId: left.id }, { sourceId: right.id }] } },
        { upsert: true },
      );
    const fernwaySession = dataSourceAccess({ via: "session", user: member, workspace: { id: fernway } });
    const personalSession = dataSourceAccess({ via: "session", user: member, workspace: { id: personal } });
    expect(await getDataSourceConfig(personalSession, left.id)).toBeUndefined();
    expect(await getDataSourceConfig(fernwaySession, left.id)).toBeTruthy();
    const built = await importMergedDataset({
      workspaceId: fernway,
      createdBy: member.id,
      origin: "https://dash.example.com",
      access: fernwaySession,
      payload: storedJoinPayload("Member sample Fernway", left.id, right.id),
    });
    await (await datasets()).updateOne(
      { _id: built.id },
      { $set: { workspaceId: personal, createdBy: member.id } },
    );
    const before = await runQueuedRefresh(personal, built.id, "sample-member-before-1");
    expect(before.job?.errorDetail ?? "").not.toContain("Data source not found");
    await setWorkspaceMember(admin, fernway, member.id, null);
    const after = await runQueuedRefresh(personal, built.id, "sample-member-after-1");
    expect(after.result).toMatchObject({ ok: false, code: "refresh_failed" });
    expectSourceLookupMiss(after.job?.errorDetail, left.id);
  });

  it("stops a personal dataset refresh when the member owner loses the source workspace", { timeout: 20_000 }, async () => {
    const admin = await createUser({
      email: "fernway-member-owner-admin@example.com",
      name: "Admin",
      password: "password123",
      role: "admin",
    });
    const member = await createUser({
      email: "fernway-member-owner@example.com",
      name: "Member",
      password: "password123",
      role: "member",
    });
    const personal = await ensurePersonalWorkspace(member.id);
    const fernway = (await createWorkspace(admin, "Fernway")).id;
    await setWorkspaceMember(admin, fernway, member.id, "editor");
    const left = await createDataSource({
      name: "Postgres Demo Corp",
      description: "",
      config: dummyConfig(),
      createdBy: admin.id,
      workspaceId: fernway,
    });
    const right = await createDataSource({
      name: "Mongo Demo Corp",
      description: "",
      config: dummyConfig(),
      createdBy: admin.id,
      workspaceId: fernway,
    });
    const fernwaySession = dataSourceAccess({ via: "session", user: member, workspace: { id: fernway } });
    const personalSession = dataSourceAccess({ via: "session", user: member, workspace: { id: personal } });
    expect(await getDataSourceConfig(personalSession, left.id)).toBeUndefined();
    expect(await getDataSourceConfig(fernwaySession, left.id)).toBeTruthy();
    const built = await importMergedDataset({
      workspaceId: fernway,
      createdBy: member.id,
      origin: "https://dash.example.com",
      access: fernwaySession,
      payload: storedJoinPayload("Member personal Fernway", left.id, right.id),
    });
    await (await datasets()).updateOne(
      { _id: built.id },
      { $set: { workspaceId: personal, createdBy: member.id } },
    );
    const before = await runQueuedRefresh(personal, built.id, "member-fernway-before-1");
    expect(before.job?.errorDetail ?? "").not.toContain("Data source not found");
    await setWorkspaceMember(admin, fernway, member.id, null);
    const after = await runQueuedRefresh(personal, built.id, "member-fernway-after-1");
    expect(after.result).toMatchObject({ ok: false, code: "refresh_failed" });
    expectSourceLookupMiss(after.job?.errorDetail, left.id);
  });

  it("does not refresh a member Fernway dataset from an admin personal source", { timeout: 20_000 }, async () => {
    const admin = await createUser({
      email: "fernway-member-admin@example.com",
      name: "Admin",
      password: "password123",
      role: "admin",
    });
    const member = await createUser({
      email: "fernway-member@example.com",
      name: "Member",
      password: "password123",
      role: "member",
    });
    const personal = await ensurePersonalWorkspace(admin.id);
    const fernway = (await createWorkspace(admin, "Fernway")).id;
    await setWorkspaceMember(admin, fernway, member.id, "editor");
    const left = await createDataSource({
      name: "Postgres Demo Corp",
      description: "",
      config: dummyConfig(),
      createdBy: admin.id,
      workspaceId: personal,
    });
    const right = await createDataSource({
      name: "Mongo Demo Corp",
      description: "",
      config: dummyConfig(),
      createdBy: admin.id,
      workspaceId: personal,
    });
    const memberAccess = dataSourceAccess({ via: "session", user: member, workspace: { id: fernway } });
    expect(await getDataSourceConfig(memberAccess, left.id)).toBeUndefined();
    const built = await importMergedDataset({
      workspaceId: fernway,
      createdBy: member.id,
      origin: "https://dash.example.com",
      access: { workspaceId: personal, includeUnowned: false },
      payload: storedJoinPayload("Member Fernway", left.id, right.id),
    });
    await (await datasets()).updateOne({ _id: built.id }, { $set: { createdBy: member.id, workspaceId: fernway } });
    const ran = await runQueuedRefresh(fernway, built.id, "fernway-member-1");
    expect(ran.result).toMatchObject({ ok: false, code: "refresh_failed" });
    expectSourceLookupMiss(ran.job?.errorDetail, left.id);
  });

  it("does not refresh an admin Fernway dataset from another user source", { timeout: 20_000 }, async () => {
    const admin = await createUser({
      email: "fernway-admin-foreign@example.com",
      name: "Admin",
      password: "password123",
      role: "admin",
    });
    const other = await createUser({
      email: "fernway-other-owner@example.com",
      name: "Other",
      password: "password123",
      role: "member",
    });
    const fernway = (await createWorkspace(admin, "Fernway")).id;
    const otherWorkspace = await ensurePersonalWorkspace(other.id);
    const foreign = await createDataSource({
      name: "Foreign",
      description: "",
      config: dummyConfig(),
      createdBy: other.id,
      workspaceId: otherWorkspace,
    });
    const personalSession = dataSourceAccess({
      via: "session",
      user: admin,
      workspace: { id: await ensurePersonalWorkspace(admin.id) },
    });
    expect(await getDataSourceConfig(personalSession, foreign.id)).toBeUndefined();
    const built = await importMergedDataset({
      workspaceId: fernway,
      createdBy: admin.id,
      origin: "https://dash.example.com",
      access: { workspaceId: otherWorkspace, includeUnowned: false },
      payload: storedJoinPayload("Admin foreign", foreign.id, foreign.id),
    });
    const ran = await runQueuedRefresh(fernway, built.id, "fernway-admin-foreign-1");
    expect(ran.result).toMatchObject({ ok: false, code: "refresh_failed" });
    expectSourceLookupMiss(ran.job?.errorDetail, foreign.id);
  });

  it("does not refresh a member dataset from another shared workspace source", { timeout: 20_000 }, async () => {
    const admin = await createUser({
      email: "fernway-member-shared-admin@example.com",
      name: "Admin",
      password: "password123",
      role: "admin",
    });
    const member = await createUser({
      email: "fernway-member-shared@example.com",
      name: "Member",
      password: "password123",
      role: "member",
    });
    const fernway = (await createWorkspace(admin, "Fernway")).id;
    const otherShared = (await createWorkspace(admin, "Other")).id;
    await setWorkspaceMember(admin, fernway, member.id, "editor");
    const foreign = await createDataSource({
      name: "Other shared",
      description: "",
      config: dummyConfig(),
      createdBy: admin.id,
      workspaceId: otherShared,
    });
    const otherAccess = dataSourceAccess({ via: "session", user: admin, workspace: { id: otherShared } });
    const memberFernway = dataSourceAccess({ via: "session", user: member, workspace: { id: fernway } });
    expect(await getDataSourceConfig(otherAccess, foreign.id)).toBeTruthy();
    expect(await getDataSourceConfig(memberFernway, foreign.id)).toBeUndefined();
    const built = await importMergedDataset({
      workspaceId: fernway,
      createdBy: member.id,
      origin: "https://dash.example.com",
      access: otherAccess,
      payload: storedJoinPayload("Member other shared", foreign.id, foreign.id),
    });
    const ran = await runQueuedRefresh(fernway, built.id, "fernway-member-shared-1");
    expect(ran.result).toMatchObject({ ok: false, code: "refresh_failed" });
    expectSourceLookupMiss(ran.job?.errorDetail, foreign.id);
  });

  it("refreshes a shared workspace dataset when the admin owner can query a source with no owner", { timeout: 30_000 }, async () => {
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
    const built = await saveBuiltDataset({
      viewer: { userId: admin.id, workspaceId: personal, canEdit: true, canManage: true },
      access: sessionAccess,
      origin: "https://dash.example.com",
      name: "Shared unowned",
      spec: joinSpec(left.id, right.id),
    });
    await (await datasets()).updateOne({ _id: built.id }, { $set: { workspaceId: shared } });
    const fernwaySession = dataSourceAccess({ via: "session", user: admin, workspace: { id: shared } });
    expect(await getDataSourceConfig(fernwaySession, left.id)).toBeUndefined();
    expect(await getDataSourceConfig(sessionAccess, left.id)).toBeTruthy();
    const ran = await runQueuedRefresh(shared, built.id, "unowned-shared-1");
    await dropJoinStores(stores.pgName, stores.mongoName, stores.mongo);
    expect(ran.result, `${ran.job?.errorStage ?? ""} ${ran.job?.errorDetail ?? ""}`).toEqual({ ok: true });
    expect(ran.job?.status).toBe("succeeded");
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
    await (await organizationCollection<{ _id: string; workspaceId: string; owned: Array<{ sourceId: string }> }>("settings")).updateOne(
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

  it("does not refresh a member dataset from a source with no owner", { timeout: 20_000 }, async () => {
    const member = await createUser({
      email: "unowned-member@example.com",
      name: "Member",
      password: "password123",
      role: "member",
    });
    const workspaceId = await ensurePersonalWorkspace(member.id);
    const left = await createDataSource({
      name: "Left",
      description: "",
      config: dummyConfig(),
      createdBy: member.id,
      workspaceId,
    });
    const right = await createDataSource({
      name: "Right",
      description: "",
      config: dummyConfig(),
      createdBy: member.id,
      workspaceId,
    });
    const access = dataSourceAccess({ via: "session", user: member, workspace: { id: workspaceId } });
    const built = await importMergedDataset({
      workspaceId,
      createdBy: member.id,
      origin: "https://dash.example.com",
      access,
      payload: storedJoinPayload("Member unowned", left.id, right.id),
    });
    await (await dataSources()).updateMany(
      { _id: { $in: [left.id, right.id] } },
      { $unset: { workspaceId: "", createdBy: "" } },
    );
    expect(await getDataSourceConfig(access, left.id)).toBeUndefined();
    const token = await issueApiToken({
      userId: member.id,
      workspaceId,
      name: "refresh",
      scopes: ["read", "write", "mcp"],
      expiresAt: null,
      refreshRole: "data_management",
    });
    const ran = await runQueuedRefresh(workspaceId, built.id, "unowned-member-1", token.record.id);
    expect(ran.result).toMatchObject({ ok: false, code: "refresh_failed" });
    expect(ran.job).toMatchObject({ status: "failed", errorStage: "schema" });
    expectSourceLookupMiss(ran.job?.errorDetail, left.id);
    expect(ran.history[0]).toMatchObject({ status: "failed", errorStage: "schema" });
  });

  it("does not refresh a dataset from another user source", { timeout: 20_000 }, async () => {
    const owner = await createUser({
      email: "source-owner@example.com",
      name: "Owner",
      password: "password123",
      role: "member",
    });
    const other = await createUser({
      email: "source-other@example.com",
      name: "Other",
      password: "password123",
      role: "member",
    });
    const ownerWorkspace = await ensurePersonalWorkspace(owner.id);
    const otherWorkspace = await ensurePersonalWorkspace(other.id);
    const foreign = await createDataSource({
      name: "Foreign",
      description: "",
      config: dummyConfig(),
      createdBy: other.id,
      workspaceId: otherWorkspace,
    });
    const ownerAccess = dataSourceAccess({ via: "session", user: owner, workspace: { id: ownerWorkspace } });
    const otherAccess = dataSourceAccess({ via: "session", user: other, workspace: { id: otherWorkspace } });
    const built = await importMergedDataset({
      workspaceId: otherWorkspace,
      createdBy: other.id,
      origin: "https://dash.example.com",
      access: otherAccess,
      payload: storedJoinPayload("Foreign source", foreign.id, foreign.id),
    });
    await (await datasets()).updateOne(
      { _id: built.id },
      { $set: { workspaceId: ownerWorkspace, createdBy: owner.id } },
    );
    expect(await getDataSourceConfig(ownerAccess, foreign.id)).toBeUndefined();
    const ran = await runQueuedRefresh(ownerWorkspace, built.id, "foreign-1");
    expect(ran.result).toMatchObject({ ok: false, code: "refresh_failed" });
    expect(ran.job).toMatchObject({ status: "failed", errorStage: "schema" });
    expectSourceLookupMiss(ran.job?.errorDetail, foreign.id);
  });

  it("does not refresh after the dataset owner leaves", { timeout: 20_000 }, async () => {
    const member = await createUser({
      email: "owner-left@example.com",
      name: "Member",
      password: "password123",
      role: "member",
    });
    const workspaceId = await ensurePersonalWorkspace(member.id);
    const left = await createDataSource({
      name: "Left",
      description: "",
      config: dummyConfig(),
      createdBy: member.id,
      workspaceId,
    });
    const right = await createDataSource({
      name: "Right",
      description: "",
      config: dummyConfig(),
      createdBy: member.id,
      workspaceId,
    });
    const access = dataSourceAccess({ via: "session", user: member, workspace: { id: workspaceId } });
    const built = await importMergedDataset({
      workspaceId,
      createdBy: member.id,
      origin: "https://dash.example.com",
      access,
      payload: storedJoinPayload("Owner left", left.id, right.id),
    });
    await (await users()).deleteOne({ _id: member.id });
    expect(await dataSourceAccessForDataset({ workspaceId, createdBy: member.id })).toBeUndefined();
    const ran = await runQueuedRefresh(workspaceId, built.id, "owner-left-1");
    expect(ran.result).toMatchObject({ ok: false, code: "not_found" });
    expect(ran.job).toMatchObject({ status: "failed", errorStage: "schema" });
    expect(ran.job?.errorDetail).toBe("schema: The dataset owner cannot use this workspace.");
    expect(ran.job?.errorDetail).not.toContain(left.id);
  });

  it("does not refresh after the dataset owner loses workspace access", { timeout: 20_000 }, async () => {
    const admin = await createUser({
      email: "lost-access-admin@example.com",
      name: "Admin",
      password: "password123",
      role: "admin",
    });
    const member = await createUser({
      email: "lost-access-member@example.com",
      name: "Member",
      password: "password123",
      role: "member",
    });
    const shared = (await createWorkspace(admin, "Fernway")).id;
    await setWorkspaceMember(admin, shared, member.id, "editor");
    const left = await createDataSource({
      name: "Left",
      description: "",
      config: dummyConfig(),
      createdBy: member.id,
      workspaceId: shared,
    });
    const right = await createDataSource({
      name: "Right",
      description: "",
      config: dummyConfig(),
      createdBy: member.id,
      workspaceId: shared,
    });
    const access = { workspaceId: shared, includeUnowned: false };
    const built = await importMergedDataset({
      workspaceId: shared,
      createdBy: member.id,
      origin: "https://dash.example.com",
      access,
      payload: storedJoinPayload("Lost access", left.id, right.id),
    });
    await setWorkspaceMember(admin, shared, member.id, null);
    expect(await dataSourceAccessForDataset({ workspaceId: shared, createdBy: member.id })).toBeUndefined();
    const ran = await runQueuedRefresh(shared, built.id, "lost-access-1");
    expect(ran.result).toMatchObject({ ok: false, code: "not_found" });
    expect(ran.job).toMatchObject({ status: "failed", errorStage: "schema" });
    expect(ran.job?.errorDetail).toBe("schema: The dataset owner cannot use this workspace.");
  });

  it("does not refresh an unowned source after the owner loses the admin role", { timeout: 20_000 }, async () => {
    const admin = await createUser({
      email: "demoted-admin@example.com",
      name: "Admin",
      password: "password123",
      role: "admin",
    });
    const workspaceId = await ensurePersonalWorkspace(admin.id);
    const left = await createDataSource({
      name: "Left",
      description: "",
      config: dummyConfig(),
      createdBy: admin.id,
      workspaceId,
    });
    const right = await createDataSource({
      name: "Right",
      description: "",
      config: dummyConfig(),
      createdBy: admin.id,
      workspaceId,
    });
    const sessionAccess = dataSourceAccess({ via: "session", user: admin, workspace: { id: workspaceId } });
    const built = await importMergedDataset({
      workspaceId,
      createdBy: admin.id,
      origin: "https://dash.example.com",
      access: sessionAccess,
      payload: storedJoinPayload("Demoted admin", left.id, right.id),
    });
    await (await dataSources()).updateMany(
      { _id: { $in: [left.id, right.id] } },
      { $unset: { workspaceId: "", createdBy: "" } },
    );
    await (await users()).updateOne({ _id: admin.id }, { $set: { role: "member" } });
    expect(await dataSourceAccessForDataset({ workspaceId, createdBy: admin.id })).toEqual({
      workspaceId,
      includeUnowned: false,
      ownerUserId: admin.id,
      ownerIsAdmin: false,
    });
    const ran = await runQueuedRefresh(workspaceId, built.id, "demoted-1");
    expect(ran.result).toMatchObject({ ok: false, code: "refresh_failed" });
    expectSourceLookupMiss(ran.job?.errorDetail, left.id);
  });

  it("does not refresh while an admin removes the dataset owner", { timeout: 20_000 }, async () => {
    const member = await createUser({
      email: "pending-owner@example.com",
      name: "Member",
      password: "password123",
      role: "member",
    });
    const workspaceId = await ensurePersonalWorkspace(member.id);
    const left = await createDataSource({
      name: "Left",
      description: "",
      config: dummyConfig(),
      createdBy: member.id,
      workspaceId,
    });
    const right = await createDataSource({
      name: "Right",
      description: "",
      config: dummyConfig(),
      createdBy: member.id,
      workspaceId,
    });
    const access = dataSourceAccess({ via: "session", user: member, workspace: { id: workspaceId } });
    const built = await importMergedDataset({
      workspaceId,
      createdBy: member.id,
      origin: "https://dash.example.com",
      access,
      payload: storedJoinPayload("Removed owner", left.id, right.id),
    });
    await (await users()).updateOne({ _id: member.id }, { $set: { removing: "started" } });
    expect(await dataSourceAccessForDataset({ workspaceId, createdBy: member.id })).toBeUndefined();
    const ran = await runQueuedRefresh(workspaceId, built.id, "removed-owner-1");
    expect(ran.result).toMatchObject({ ok: false, code: "not_found" });
    expect(ran.job?.errorDetail).toBe("schema: The dataset owner cannot use this workspace.");
  });
});
