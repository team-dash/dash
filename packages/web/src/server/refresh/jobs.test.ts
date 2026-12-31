import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { MongoClient } from "mongodb";
import { issueAgentCredential, revokeAgentCredential } from "../agent-credentials.ts";
import { closeAdapters } from "../adapters/registry.ts";
import { refreshExecutionControl, refreshJobsV2, schemaSnapshots } from "../db.ts";
import { createDataSource } from "../services/data-sources.ts";
import { datasetViewer, importMergedDataset, readDatasetRows } from "../services/datasets.ts";
import { ensurePersonalWorkspace } from "../services/workspaces.ts";
import { destroyAppDatabase } from "../test-db.ts";
import { createUser, inTestOrganization, useFreshOrganization } from "../test-organization.ts";
import { mcpHandler } from "../mcp.ts";
import type { WorkspaceAuthContext } from "../http.ts";
import { onSourceDataChange, requestDatasetRefresh } from "./admit.ts";
import { getRefreshAudit, triggerDatasetRefresh, triggerSourceRefresh } from "./actions.ts";
import { updateDatasetRefreshSettings } from "./policies.ts";
import {
  JOB_BACKOFF_CAP_MS,
  WORKSPACE_ENQUEUE_CAP,
  claimNextRefreshJob,
  enqueueRefreshJobInsert,
  retryDelayMs,
  retryOrFailRefreshJob,
} from "./queue.ts";
import { drainRefreshJobs, runClaimedRefreshJob } from "./runner.ts";
import { recordSourceSchema } from "./snapshots.ts";
import { schemaForDataSource } from "../services/query.ts";
import { readCurrentDatasetRows } from "./snapshots-data.ts";
import { Route as Audit } from "../../routes/api/refresh.audit.ts";

inTestOrganization();

function authFor(
  user: { id: string; email: string; name: string; role: "admin" | "member"; createdAt: string },
  workspaceId: string,
  patch: Partial<WorkspaceAuthContext> = {},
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
    ...patch,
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

async function enableSwitch() {
  process.env.DASH_REFRESH_EXECUTION = "true";
  await (await refreshExecutionControl()).updateOne({ _id: "refresh_execution" }, { $set: { enabled: true } });
}

async function seedPostgres(userId: string, workspaceId: string, name = "Joined") {
  const left = await createDataSource({
    name: `${name} left`,
    description: "",
    config: { kind: "postgres", host: "127.0.0.1", database: "dash", user: "dash" },
    createdBy: userId,
    workspaceId,
  });
  const right = await createDataSource({
    name: `${name} right`,
    description: "",
    config: { kind: "postgres", host: "127.0.0.1", database: "dash", user: "dash" },
    createdBy: userId,
    workspaceId,
  });
  const summary = await importMergedDataset({
    workspaceId,
    createdBy: userId,
    origin: "https://dash.example.com",
    access: { workspaceId, includeUnowned: false },
    payload: {
      name,
      schema: [{ name: "account_id", type: "text", nullable: false }],
      rows: [{ account_id: "keep" }],
      spec: {
        sourceA: { dataSourceId: left.id, resource: "orders" },
        sourceB: { dataSourceId: right.id, resource: "customers" },
        joinType: "inner",
        keys: [{ left: "account_id", right: "account_id" }],
        columns: [{ output: "account_id", source: "a", column: "account_id" }],
        filters: [],
        dedupe: "all",
        keyCoercion: "strict",
        outputSchema: [{ name: "account_id", type: "text", nullable: false }],
      },
    },
  });
  return { datasetId: summary.id, sourceId: left.id };
}

describe("refresh jobs", () => {
  beforeEach(async () => {
    await useFreshOrganization();
    delete process.env.DASH_REFRESH_EXECUTION;
  });
  afterEach(async () => {
    delete process.env.DASH_REFRESH_EXECUTION;
    await closeAdapters();
    await destroyAppDatabase();
  });

  it("does not enqueue while the switch is off", async () => {
    const admin = await createUser({ email: "off-jobs@example.com", name: "Admin", password: "password123", role: "admin" });
    const workspaceId = await ensurePersonalWorkspace(admin.id);
    const { datasetId, sourceId } = await seedPostgres(admin.id, workspaceId);
    await updateDatasetRefreshSettings(authFor(admin, workspaceId), { datasetId, autoRefreshOnSourceUpdate: true });
    const sourceEvent = await onSourceDataChange({ workspaceId, sourceId, changed: true });
    expect(sourceEvent.queuedDatasetIds).toEqual([]);
    expect(await requestDatasetRefresh({ workspaceId, datasetId, trigger: "manual" })).toMatchObject({
      ok: false,
      code: "refresh_disabled",
    });
    expect(await triggerDatasetRefresh(authFor(admin, workspaceId), datasetId)).toMatchObject({
      ok: false,
      code: "refresh_disabled",
    });
    expect(await triggerSourceRefresh(authFor(admin, workspaceId), sourceId)).toMatchObject({
      ok: false,
      code: "refresh_disabled",
    });
    expect(await (await refreshJobsV2()).countDocuments({ workspaceId })).toBe(0);
    expect(await claimNextRefreshJob("owner")).toBeNull();
    expect(await drainRefreshJobs(workspaceId, 1)).toBe(0);
  });

  it("does not apply rows when the switch turns off after a claim", async () => {
    const admin = await createUser({ email: "off-lease@example.com", name: "Admin", password: "password123", role: "admin" });
    const workspaceId = await ensurePersonalWorkspace(admin.id);
    const { datasetId } = await seedPostgres(admin.id, workspaceId);
    await enableSwitch();
    const before = await readCurrentDatasetRows(workspaceId, datasetId);
    await enqueueRefreshJobInsert({
      workspaceId,
      datasetId,
      kind: "refresh_dataset",
      trigger: "manual",
      slot: "off-lease-1",
    });
    const claimed = await claimNextRefreshJob("owner", workspaceId);
    expect(claimed).toBeTruthy();
    delete process.env.DASH_REFRESH_EXECUTION;
    const result = await runClaimedRefreshJob(claimed!);
    expect(result).toMatchObject({ ok: false, code: "refresh_disabled" });
    expect(await readCurrentDatasetRows(workspaceId, datasetId)).toEqual(before);
    expect(await readDatasetRows(datasetViewer(authFor(admin, workspaceId)), datasetId)).toEqual([{ account_id: "keep" }]);
    const stored = await (await refreshJobsV2()).findOne({ _id: claimed!._id });
    expect(stored?.status).toBe("queued");
    expect(stored?.errorCode).toBe("refresh_disabled");
    expect(await claimNextRefreshJob("owner", workspaceId)).toBeNull();
    expect(await drainRefreshJobs(workspaceId, 1)).toBe(0);
  });

  it("returns the same job for a repeated slot", async () => {
    const admin = await createUser({ email: "dedupe@example.com", name: "Admin", password: "password123", role: "admin" });
    const workspaceId = await ensurePersonalWorkspace(admin.id);
    const { datasetId } = await seedPostgres(admin.id, workspaceId);
    await enableSwitch();
    const first = await enqueueRefreshJobInsert({
      workspaceId,
      datasetId,
      kind: "refresh_dataset",
      trigger: "schedule",
      slot: "2020-01-01T00:00:00.000Z",
    });
    const second = await enqueueRefreshJobInsert({
      workspaceId,
      datasetId,
      kind: "refresh_dataset",
      trigger: "schedule",
      slot: "2020-01-01T00:00:00.000Z",
    });
    expect(first.inserted).toBe(true);
    expect(second.inserted).toBe(false);
    expect(second.job?._id).toBe(first.job?._id);
    expect(await (await refreshJobsV2()).countDocuments({ datasetId })).toBe(1);
  });

  it("returns the active manual job for a second trigger of the same dataset", async () => {
    const admin = await createUser({ email: "manual-dedupe@example.com", name: "Admin", password: "password123", role: "admin" });
    const workspaceId = await ensurePersonalWorkspace(admin.id);
    const { datasetId } = await seedPostgres(admin.id, workspaceId);
    await enableSwitch();
    const first = await triggerDatasetRefresh(authFor(admin, workspaceId), datasetId);
    const second = await triggerDatasetRefresh(authFor(admin, workspaceId), datasetId);
    expect(first).toMatchObject({ ok: true, queued: true });
    expect(second).toMatchObject({ ok: true, queued: true });
    if (first.ok && second.ok) expect(second.jobId).toBe(first.jobId);
    expect(await (await refreshJobsV2()).countDocuments({ datasetId, trigger: "manual" })).toBe(1);
  });

  it("does not treat the same slot in two workspaces as one job", async () => {
    const owner = await createUser({ email: "slot-owner@example.com", name: "Owner", password: "password123", role: "admin" });
    const other = await createUser({ email: "slot-other@example.com", name: "Other", password: "password123", role: "member" });
    const ownerWs = await ensurePersonalWorkspace(owner.id);
    const otherWs = await ensurePersonalWorkspace(other.id);
    const owned = await seedPostgres(owner.id, ownerWs);
    const foreign = await seedPostgres(other.id, otherWs);
    await enableSwitch();
    const left = await enqueueRefreshJobInsert({
      workspaceId: ownerWs,
      datasetId: owned.datasetId,
      kind: "refresh_dataset",
      trigger: "schedule",
      slot: "shared-slot",
    });
    const right = await enqueueRefreshJobInsert({
      workspaceId: otherWs,
      datasetId: foreign.datasetId,
      kind: "refresh_dataset",
      trigger: "schedule",
      slot: "shared-slot",
    });
    expect(left.inserted).toBe(true);
    expect(right.inserted).toBe(true);
    expect(left.job?._id).not.toBe(right.job?._id);
  });

  it("lets only one claim win and reclaims a stale lease", async () => {
    const admin = await createUser({ email: "claim@example.com", name: "Admin", password: "password123", role: "admin" });
    const workspaceId = await ensurePersonalWorkspace(admin.id);
    const first = await seedPostgres(admin.id, workspaceId, "One");
    const second = await seedPostgres(admin.id, workspaceId, "Two");
    await enableSwitch();
    await enqueueRefreshJobInsert({
      workspaceId,
      datasetId: first.datasetId,
      kind: "refresh_dataset",
      trigger: "manual",
      slot: "claim-1",
    });
    const [left, right] = await Promise.all([claimNextRefreshJob("a"), claimNextRefreshJob("b")]);
    const winners = [left, right].filter(Boolean);
    expect(winners).toHaveLength(1);
    await enqueueRefreshJobInsert({
      workspaceId,
      datasetId: second.datasetId,
      kind: "refresh_dataset",
      trigger: "manual",
      slot: "claim-2",
    });
    expect(await claimNextRefreshJob("d", workspaceId)).toBeNull();
    const job = winners[0]!;
    await (await refreshJobsV2()).updateOne(
      { _id: job._id },
      { $set: { leaseUntil: "2020-01-01T00:00:00.000Z" } },
    );
    const reclaimed = await claimNextRefreshJob("c", workspaceId, new Date());
    expect(reclaimed?._id).toBe(job._id);
    expect(reclaimed?.leaseOwner).toBe("c");
  });

  it("delays a retry and fails after the attempt cap", async () => {
    expect(retryDelayMs(1, () => 0)).toBe(30_000);
    expect(retryDelayMs(2, () => 0)).toBe(60_000);
    expect(retryDelayMs(30, () => 0.99)).toBe(JOB_BACKOFF_CAP_MS);
    const admin = await createUser({ email: "backoff@example.com", name: "Admin", password: "password123", role: "admin" });
    const workspaceId = await ensurePersonalWorkspace(admin.id);
    const { datasetId } = await seedPostgres(admin.id, workspaceId);
    await enableSwitch();
    await enqueueRefreshJobInsert({
      workspaceId,
      datasetId,
      kind: "refresh_dataset",
      trigger: "manual",
      slot: "backoff-1",
    });
    const claimed = await claimNextRefreshJob("owner");
    expect(claimed).toBeTruthy();
    const now = new Date("2026-12-24T12:00:00.000Z");
    expect(await retryOrFailRefreshJob(claimed!, "refresh_failed", now, () => 0)).toBe("queued");
    const stored = await (await refreshJobsV2()).findOne({ _id: claimed!._id });
    expect(stored?.status).toBe("queued");
    expect(Date.parse(stored!.nextAttemptAt)).toBe(now.getTime() + 30_000);
    expect(await claimNextRefreshJob("owner", workspaceId, now)).toBeNull();
    await (await refreshJobsV2()).updateOne({ _id: claimed!._id }, { $set: { attempt: 8, status: "leased", leaseOwner: "owner" } });
    const last = await (await refreshJobsV2()).findOne({ _id: claimed!._id });
    expect(await retryOrFailRefreshJob(last!, "refresh_failed", now, () => 0)).toBe("failed");
    expect((await (await refreshJobsV2()).findOne({ _id: claimed!._id }))?.status).toBe("failed");
  });

  it("keeps the last good rows when a refresh fails", async () => {
    const admin = await createUser({ email: "keep@example.com", name: "Admin", password: "password123", role: "admin" });
    const workspaceId = await ensurePersonalWorkspace(admin.id);
    const { datasetId } = await seedPostgres(admin.id, workspaceId);
    await enableSwitch();
    const before = await readCurrentDatasetRows(workspaceId, datasetId);
    await enqueueRefreshJobInsert({
      workspaceId,
      datasetId,
      kind: "refresh_dataset",
      trigger: "manual",
      slot: "fail-1",
    });
    await drainRefreshJobs(workspaceId, 1);
    expect(await readCurrentDatasetRows(workspaceId, datasetId)).toEqual(before);
    expect(await readDatasetRows(datasetViewer(authFor(admin, workspaceId)), datasetId)).toEqual([{ account_id: "keep" }]);
  });

  it("stops a job on a schema hash mismatch and keeps the last good rows", async () => {
    const admin = await createUser({ email: "drift@example.com", name: "Admin", password: "password123", role: "admin" });
    const workspaceId = await ensurePersonalWorkspace(admin.id);
    const dbName = `dash_job_${admin.id.slice(0, 8)}`;
    const client = new MongoClient(mongoUri(dbName));
    await client.connect();
    await client.db(dbName).collection("orders").insertOne({ account_id: "a1" });
    await client.db(dbName).collection("customers").insertOne({ account_id: "a1" });
    const mongo = { kind: "mongodb" as const, ...mongoEndpoint(), database: dbName };
    const left = await createDataSource({
      name: "Orders",
      description: "",
      config: mongo,
      createdBy: admin.id,
      workspaceId,
    });
    const right = await createDataSource({
      name: "Customers",
      description: "",
      config: mongo,
      createdBy: admin.id,
      workspaceId,
    });
    const summary = await importMergedDataset({
      workspaceId,
      createdBy: admin.id,
      origin: "https://dash.example.com",
      access: { workspaceId, includeUnowned: false },
      payload: {
        name: "Mongo join",
        schema: [{ name: "account_id", type: "text", nullable: false }],
        rows: [{ account_id: "keep" }],
        spec: {
          sourceA: { dataSourceId: left.id, resource: "orders" },
          sourceB: { dataSourceId: right.id, resource: "customers" },
          joinType: "inner",
          keys: [{ left: "account_id", right: "account_id" }],
          columns: [{ output: "account_id", source: "a", column: "account_id" }],
          filters: [],
          dedupe: "all",
          keyCoercion: "strict",
          outputSchema: [{ name: "account_id", type: "text", nullable: false }],
        },
      },
    });
    const schema = await schemaForDataSource({ workspaceId, includeUnowned: false }, left.id);
    await recordSourceSchema(workspaceId, left.id, schema);
    await (await schemaSnapshots()).updateMany(
      { workspaceId, sourceId: left.id },
      { $set: { schemaHash: "0".repeat(64) } },
    );
    await enableSwitch();
    const queued = await enqueueRefreshJobInsert({
      workspaceId,
      datasetId: summary.id,
      sourceId: left.id,
      kind: "refresh_dataset",
      trigger: "manual",
      slot: "drift-1",
    });
    const claimed = await claimNextRefreshJob("owner", workspaceId);
    expect(claimed?._id).toBe(queued.job?._id);
    const result = await runClaimedRefreshJob(claimed!);
    await client.db(dbName).dropDatabase();
    await client.close();
    expect(result).toMatchObject({ ok: false, code: "schema_drift" });
    expect(await readCurrentDatasetRows(workspaceId, summary.id)).toEqual([{ account_id: "keep" }]);
  });

  it("fails a claim when the credential is revoked", async () => {
    const admin = await createUser({ email: "cred@example.com", name: "Admin", password: "password123", role: "admin" });
    const workspaceId = await ensurePersonalWorkspace(admin.id);
    const { datasetId } = await seedPostgres(admin.id, workspaceId);
    await enableSwitch();
    const issued = await issueAgentCredential({
      userId: admin.id,
      workspaceId,
      name: "Agent",
      scopes: ["read", "write", "mcp"],
      role: "data_management",
      expiresAt: null,
    });
    await enqueueRefreshJobInsert({
      workspaceId,
      datasetId,
      kind: "refresh_dataset",
      trigger: "manual",
      credentialId: issued.record.id,
      slot: "cred-1",
    });
    await revokeAgentCredential(admin.id, issued.record.id);
    expect(await claimNextRefreshJob("owner", workspaceId)).toBeNull();
    const stored = await (await refreshJobsV2()).findOne({ datasetId });
    expect(stored).toMatchObject({ status: "failed", errorCode: "credential_revoked" });
  });

  it("rate limits a workspace and hides jobs from another workspace", async () => {
    const owner = await createUser({ email: "limit-owner@example.com", name: "Owner", password: "password123", role: "admin" });
    const other = await createUser({ email: "limit-other@example.com", name: "Other", password: "password123", role: "member" });
    const ownerWs = await ensurePersonalWorkspace(owner.id);
    const otherWs = await ensurePersonalWorkspace(other.id);
    const owned = await seedPostgres(owner.id, ownerWs);
    await seedPostgres(other.id, otherWs);
    await enableSwitch();
    for (let index = 0; index < WORKSPACE_ENQUEUE_CAP; index += 1) {
      const queued = await enqueueRefreshJobInsert({
        workspaceId: ownerWs,
        datasetId: `limit-${index}`,
        kind: "refresh_dataset",
        trigger: "manual",
        slot: `limit-${index}`,
      });
      expect(queued.inserted).toBe(true);
    }
    const blocked = await enqueueRefreshJobInsert({
      workspaceId: ownerWs,
      datasetId: "limit-over",
      kind: "refresh_dataset",
      trigger: "manual",
      slot: "limit-over",
    });
    expect(blocked).toMatchObject({ inserted: false, rateLimited: true, job: null });
    expect(await claimNextRefreshJob("other", otherWs)).toBeNull();
    expect(await (await refreshJobsV2()).countDocuments({ workspaceId: otherWs })).toBe(0);
    expect(owned.datasetId).toBeTruthy();
  });

  it("does not apply rows after the lease expires and another worker claims the job", async () => {
    const admin = await createUser({ email: "lease-run@example.com", name: "Admin", password: "password123", role: "admin" });
    const workspaceId = await ensurePersonalWorkspace(admin.id);
    const dbName = `dash_lease_${admin.id.slice(0, 8)}`;
    const client = new MongoClient(mongoUri(dbName));
    await client.connect();
    await client.db(dbName).collection("orders").insertOne({ account_id: "a1" });
    await client.db(dbName).collection("customers").insertOne({ account_id: "a1" });
    const mongo = { kind: "mongodb" as const, ...mongoEndpoint(), database: dbName };
    const left = await createDataSource({
      name: "Orders",
      description: "",
      config: mongo,
      createdBy: admin.id,
      workspaceId,
    });
    const right = await createDataSource({
      name: "Customers",
      description: "",
      config: mongo,
      createdBy: admin.id,
      workspaceId,
    });
    const summary = await importMergedDataset({
      workspaceId,
      createdBy: admin.id,
      origin: "https://dash.example.com",
      access: { workspaceId, includeUnowned: false },
      payload: {
        name: "Lease join",
        schema: [{ name: "account_id", type: "text", nullable: false }],
        rows: [{ account_id: "keep" }],
        spec: {
          sourceA: { dataSourceId: left.id, resource: "orders" },
          sourceB: { dataSourceId: right.id, resource: "customers" },
          joinType: "inner",
          keys: [{ left: "account_id", right: "account_id" }],
          columns: [{ output: "account_id", source: "a", column: "account_id" }],
          filters: [],
          dedupe: "all",
          keyCoercion: "strict",
          outputSchema: [{ name: "account_id", type: "text", nullable: false }],
        },
      },
    });
    await enableSwitch();
    await enqueueRefreshJobInsert({
      workspaceId,
      datasetId: summary.id,
      kind: "refresh_dataset",
      trigger: "manual",
      slot: "lease-run-1",
    });
    const first = await claimNextRefreshJob("owner-a", workspaceId);
    expect(first).toBeTruthy();
    await (await refreshJobsV2()).updateOne({ _id: first!._id }, { $set: { leaseUntil: "2020-01-01T00:00:00.000Z" } });
    const second = await claimNextRefreshJob("owner-b", workspaceId);
    expect(second?._id).toBe(first!._id);
    const stale = await runClaimedRefreshJob(first!);
    await client.db(dbName).dropDatabase();
    await client.close();
    expect(stale).toMatchObject({ ok: false, code: "refresh_timeout" });
    expect(await readCurrentDatasetRows(workspaceId, summary.id)).toEqual([{ account_id: "keep" }]);
  });

  it("stops a leased job when the credential is revoked and keeps the last good rows", async () => {
    const admin = await createUser({ email: "cred-run@example.com", name: "Admin", password: "password123", role: "admin" });
    const workspaceId = await ensurePersonalWorkspace(admin.id);
    const { datasetId } = await seedPostgres(admin.id, workspaceId);
    await enableSwitch();
    const issued = await issueAgentCredential({
      userId: admin.id,
      workspaceId,
      name: "Agent",
      scopes: ["read", "write", "mcp"],
      role: "data_management",
      expiresAt: null,
    });
    await enqueueRefreshJobInsert({
      workspaceId,
      datasetId,
      kind: "refresh_dataset",
      trigger: "manual",
      credentialId: issued.record.id,
      slot: "cred-run-1",
    });
    const claimed = await claimNextRefreshJob("owner", workspaceId);
    expect(claimed).toBeTruthy();
    await revokeAgentCredential(admin.id, issued.record.id);
    const result = await runClaimedRefreshJob(claimed!);
    expect(result).toMatchObject({ ok: false, code: "credential_revoked" });
    expect(await readCurrentDatasetRows(workspaceId, datasetId)).toEqual([{ account_id: "keep" }]);
    expect((await (await refreshJobsV2()).findOne({ _id: claimed!._id }))?.status).toBe("failed");
  });

  it("lets Data Analyst read audit rows and hides another workspace", async () => {
    const owner = await createUser({ email: "audit-owner@example.com", name: "Owner", password: "password123", role: "admin" });
    const other = await createUser({ email: "audit-other@example.com", name: "Other", password: "password123", role: "member" });
    const ownerWs = await ensurePersonalWorkspace(owner.id);
    const otherWs = await ensurePersonalWorkspace(other.id);
    const owned = await seedPostgres(owner.id, ownerWs);
    await seedPostgres(other.id, otherWs);
    await enableSwitch();
    await triggerDatasetRefresh(authFor(owner, ownerWs), owned.datasetId);
    const listed = await getRefreshAudit(authFor(owner, ownerWs, { via: "token", refreshRole: "data_analyst" }), {});
    expect(listed.ok).toBe(true);
    if (listed.ok) {
      expect(listed.audit.some((row) => row.action === "enqueue_refresh_job")).toBe(true);
    }
    const foreign = await getRefreshAudit(authFor(other, otherWs), { datasetId: owned.datasetId });
    expect(foreign).toMatchObject({ ok: false, code: "not_found" });
    const handlers = Audit.options.server!.handlers as { GET: (input: { request: Request }) => Promise<Response> };
    const denied = await handlers.GET({ request: new Request("http://localhost/api/refresh/audit") });
    expect(denied.status).toBe(401);
    const tools = await mcpHandler.fetch(
      new Request("http://localhost/mcp", {
        method: "POST",
        headers: { "content-type": "application/json", accept: "application/json, text/event-stream" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
      }),
      { authInfo: { token: "test-token", clientId: owner.id, scopes: ["read", "mcp"], extra: { workspaceId: ownerWs } } },
    );
    const text = await tools.text();
    const line = text.split("\n").find((item) => item.startsWith("data:")) ?? text;
    const listedTools = JSON.parse(line.replace(/^data:\s*/, "")).result.tools as Array<{
      name: string;
      inputSchema?: unknown;
      outputSchema?: unknown;
    }>;
    const tool = listedTools.find((item) => item.name === "get_refresh_audit");
    expect(tool?.inputSchema).toBeTruthy();
    expect(tool?.outputSchema).toBeTruthy();
  });
});
