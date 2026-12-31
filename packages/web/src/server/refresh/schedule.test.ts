import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createSession, issueApiToken } from "../auth.ts";
import { refreshExecutionControl, refreshJobsV2, refreshSchedules } from "../db.ts";
import { createDataSource } from "../services/data-sources.ts";
import { importMergedDataset } from "../services/datasets.ts";
import { createWorkspace, ensurePersonalWorkspace, setWorkspaceMember } from "../services/workspaces.ts";
import { destroyAppDatabase } from "../test-db.ts";
import { createUser, inTestOrganization, useFreshOrganization } from "../test-organization.ts";
import { mcpHandler } from "../mcp.ts";
import type { WorkspaceAuthContext } from "../http.ts";
import { setRefreshSchedule } from "./actions.ts";
import { onSourceDataChange } from "./admit.ts";
import { getRefreshPolicies } from "./policies.ts";
import { nextIntervalRun, nextScheduleRun, parseScheduleSpec } from "./schedule-math.ts";
import { cronMeetsMinimumInterval } from "./schedule.ts";
import { SCAN_ROW_CAP, scanDueSchedules } from "./scan.ts";
import * as scan from "./scan.ts";
import { Route as Tick } from "../../routes/api/refresh.tick.ts";
import { Route as Schedule } from "../../routes/api/refresh.schedule.ts";
import { Route as Policies } from "../../routes/api/refresh.policies.ts";
import { toolAllowedForRole } from "./roles.ts";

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

async function seed(userId: string, workspaceId: string) {
  const left = await createDataSource({
    name: "Left",
    description: "",
    config: { kind: "postgres", host: "127.0.0.1", database: "dash", user: "dash" },
    createdBy: userId,
    workspaceId,
  });
  const right = await createDataSource({
    name: "Right",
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
      name: "Joined",
      schema: [{ name: "account_id", type: "text", nullable: false }],
      rows: [{ account_id: "a1" }],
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

describe("refresh schedules", () => {
  beforeEach(async () => {
    await useFreshOrganization();
    delete process.env.DASH_REFRESH_EXECUTION;
  });
  afterEach(async () => {
    delete process.env.DASH_REFRESH_EXECUTION;
    await destroyAppDatabase();
  });

  it("computes the next run across a DST spring-forward and a monthly edge day", () => {
    const spring = nextScheduleRun("30 2 * * *", "America/New_York", new Date("2026-03-08T06:00:00.000Z"));
    expect(spring?.toISOString()).toBe("2026-03-08T07:00:00.000Z");
    const firstFall = nextScheduleRun("30 1 * * *", "America/New_York", new Date("2026-11-01T04:00:00.000Z"));
    expect(firstFall?.toISOString()).toBe("2026-11-01T05:30:00.000Z");
    const afterFall = nextScheduleRun("30 1 * * *", "America/New_York", firstFall!);
    expect(afterFall?.toISOString()).toBe("2026-11-02T06:30:00.000Z");
    const monthly = nextScheduleRun("0 9 31 * *", "UTC", new Date("2026-02-01T00:00:00.000Z"), { clampMonthDay: true });
    expect(monthly?.toISOString()).toBe("2026-02-28T09:00:00.000Z");
    const custom = nextScheduleRun("0 6 * * 1", "UTC", new Date("2026-12-24T00:00:00.000Z"));
    expect(custom?.toISOString()).toBe("2026-12-28T06:00:00.000Z");
    expect(parseScheduleSpec({ kind: "every_n_minutes", intervalMinutes: 10 })).toMatchObject({
      error: "The schedule interval must be at least 15 minutes.",
    });
    expect(parseScheduleSpec({ kind: "daily", timezone: "Not/AZone" })).toMatchObject({ timezone: "UTC" });
    const lordHoweGap = nextScheduleRun("15 2 * * *", "Australia/Lord_Howe", new Date("2026-10-03T15:00:00.000Z"));
    expect(lordHoweGap?.toISOString()).toBe("2026-10-03T15:30:00.000Z");
    const lordHoweFold = nextScheduleRun("45 1 * * *", "Australia/Lord_Howe", new Date("2026-04-04T14:00:00.000Z"));
    expect(lordHoweFold?.toISOString()).toBe("2026-04-04T14:45:00.000Z");
    const afterLordHoweFold = nextScheduleRun("45 1 * * *", "Australia/Lord_Howe", lordHoweFold!);
    expect(afterLordHoweFold?.toISOString()).toBe("2026-04-05T15:15:00.000Z");
    const santiagoGap = nextScheduleRun("30 0 * * *", "America/Santiago", new Date("2026-09-06T03:00:00.000Z"));
    expect(santiagoGap?.toISOString()).toBe("2026-09-06T04:00:00.000Z");
    const santiagoFold = nextScheduleRun("30 23 * * *", "America/Santiago", new Date("2026-04-05T02:00:00.000Z"));
    expect(santiagoFold?.toISOString()).toBe("2026-04-05T02:30:00.000Z");
    const afterSantiagoFold = nextScheduleRun("30 23 * * *", "America/Santiago", santiagoFold!);
    expect(afterSantiagoFold?.toISOString()).toBe("2026-04-06T03:30:00.000Z");
    const trollGap = nextScheduleRun("30 1 * * *", "Antarctica/Troll", new Date("2026-03-29T00:00:00.000Z"));
    expect(trollGap?.toISOString()).toBe("2026-03-29T01:00:00.000Z");
    const trollFold = nextScheduleRun("30 1 * * *", "Antarctica/Troll", new Date("2026-10-24T20:00:00.000Z"));
    expect(trollFold?.toISOString()).toBe("2026-10-24T23:30:00.000Z");
    const afterTrollFold = nextScheduleRun("30 1 * * *", "Antarctica/Troll", trollFold!);
    expect(afterTrollFold?.toISOString()).toBe("2026-10-26T01:30:00.000Z");
    const tokyo = nextScheduleRun("0 9 * * *", "Asia/Tokyo", new Date("2026-03-07T23:00:00.000Z"));
    expect(tokyo?.toISOString()).toBe("2026-03-08T00:00:00.000Z");
  });

  it("stores a schedule, rejects a short interval, and hides a foreign dataset", async () => {
    const owner = await createUser({ email: "sched-owner@example.com", name: "Owner", password: "password123", role: "admin" });
    const other = await createUser({ email: "sched-other@example.com", name: "Other", password: "password123", role: "member" });
    const ownerWs = await ensurePersonalWorkspace(owner.id);
    const otherWs = await ensurePersonalWorkspace(other.id);
    const { datasetId } = await seed(owner.id, ownerWs);
    const saved = await setRefreshSchedule(authFor(owner, ownerWs), {
      datasetId,
      kind: "daily",
      hour: 9,
      minute: 0,
      groupId: "finance",
    });
    expect(saved).toMatchObject({ ok: true, schedule: { kind: "daily", timezone: "UTC", groupId: "finance" } });
    const policies = await getRefreshPolicies(authFor(owner, ownerWs), { datasetId });
    expect(policies).toMatchObject({ ok: true, policies: [{ schedule: { kind: "daily", groupId: "finance" } }] });
    const short = await setRefreshSchedule(authFor(owner, ownerWs), {
      datasetId,
      kind: "every_n_minutes",
      intervalMinutes: 5,
    });
    expect(short).toMatchObject({ ok: false, code: "schedule_invalid" });
    const foreign = await setRefreshSchedule(authFor(other, otherWs), { datasetId, kind: "manual" });
    const missing = await setRefreshSchedule(authFor(other, otherWs), { datasetId: "no-such", kind: "manual" });
    expect(foreign).toEqual(missing);
    const analyst = await setRefreshSchedule(authFor(owner, ownerWs, { via: "token", refreshRole: "data_analyst" }), {
      datasetId,
      kind: "manual",
    });
    expect(analyst).toMatchObject({ ok: false, code: "role_forbidden" });
    const viewerAuth = authFor(owner, ownerWs);
    viewerAuth.workspace = { ...viewerAuth.workspace, role: "viewer", canManage: false };
    const viewer = await setRefreshSchedule(viewerAuth, { datasetId, kind: "manual" });
    expect(viewer).toMatchObject({ ok: false, code: "forbidden" });
  });

  it("advances a due schedule and enqueues nothing while the switch is off", async () => {
    const admin = await createUser({ email: "tick@example.com", name: "Admin", password: "password123", role: "admin" });
    const workspaceId = await ensurePersonalWorkspace(admin.id);
    const { datasetId } = await seed(admin.id, workspaceId);
    await setRefreshSchedule(authFor(admin, workspaceId), { datasetId, kind: "hourly", minute: 0 });
    await (await refreshSchedules()).updateOne(
      { workspaceId, datasetId },
      { $set: { nextRunAt: "2020-01-01T00:00:00.000Z" } },
    );
    const scan = await scanDueSchedules(new Date("2026-12-24T12:00:00.000Z"), workspaceId);
    expect(scan).toMatchObject({ due: 1, queued: 0, executionAllowed: false });
    expect(await (await refreshJobsV2()).countDocuments({ datasetId })).toBe(0);
    const stored = await (await refreshSchedules()).findOne({ workspaceId, datasetId });
    expect(stored?.nextRunAt && stored.nextRunAt > "2026-12-24T12:00:00.000Z").toBe(true);
    expect(stored?.lastRunAt).toBe("2026-12-24T12:00:00.000Z");
  });

  it("rejects a cron wrap gap and accepts a safe minute step", () => {
    expect(cronMeetsMinimumInterval("*/16 * * * *")).toBe(false);
    expect(cronMeetsMinimumInterval("*/25 * * * *")).toBe(false);
    expect(cronMeetsMinimumInterval("*/15 * * * *")).toBe(true);
    expect(cronMeetsMinimumInterval("*/20 * * * *")).toBe(true);
    expect(cronMeetsMinimumInterval("*/30 * * * *")).toBe(true);
    expect(cronMeetsMinimumInterval("0, * * * *")).toBe(false);
    expect(parseScheduleSpec({ kind: "custom", cron: "0, * * * *", timezone: "UTC" })).toMatchObject({
      error: "The cron expression is not valid.",
    });
    expect(parseScheduleSpec({ kind: "custom", cron: "0 9 * * 1-5", timezone: "UTC" })).toMatchObject({
      error: "The cron expression is not valid.",
    });
    expect(parseScheduleSpec({ kind: "every_n_minutes", intervalMinutes: 16 })).toMatchObject({ intervalMinutes: 16 });
  });

  it("computes epoch-aligned runs for intervals above 60 minutes", () => {
    const after = new Date("2026-01-01T00:10:00.000Z");
    expect(nextIntervalRun(90, after).toISOString()).toBe("2026-01-01T01:30:00.000Z");
    expect(nextIntervalRun(120, after).toISOString()).toBe("2026-01-01T02:00:00.000Z");
  });

  it("finds Feb 29 in a leap year, treats weekday 7 as Sunday, and rejects a dead cron", async () => {
    expect(nextScheduleRun("0 9 29 2 *", "UTC", new Date("2027-01-20T00:00:00.000Z"))?.toISOString()).toBe(
      "2028-02-29T09:00:00.000Z",
    );
    expect(nextScheduleRun("0 6 * * 7", "UTC", new Date("2026-12-24T00:00:00.000Z"))?.toISOString()).toBe(
      "2026-12-27T06:00:00.000Z",
    );
    const admin = await createUser({ email: "dead-cron@example.com", name: "Admin", password: "password123", role: "admin" });
    const workspaceId = await ensurePersonalWorkspace(admin.id);
    const { datasetId } = await seed(admin.id, workspaceId);
    const dead = await setRefreshSchedule(authFor(admin, workspaceId), {
      datasetId,
      kind: "custom",
      cron: "0 9 31 2 *",
      timezone: "UTC",
    });
    expect(dead).toMatchObject({ ok: false, code: "schedule_invalid" });
    const bad = await setRefreshSchedule(authFor(admin, workspaceId), {
      datasetId,
      kind: "custom",
      cron: "0 9 * *",
      timezone: "UTC",
    });
    expect(bad).toMatchObject({ ok: false, code: "schedule_invalid" });
  });

  it("keeps a tick inside the caller workspace and skips a paused schedule", async () => {
    const owner = await createUser({ email: "tick-owner@example.com", name: "Owner", password: "password123", role: "admin" });
    const other = await createUser({ email: "tick-other@example.com", name: "Other", password: "password123", role: "member" });
    const ownerWs = await ensurePersonalWorkspace(owner.id);
    const otherWs = await ensurePersonalWorkspace(other.id);
    const owned = await seed(owner.id, ownerWs);
    const foreign = await seed(other.id, otherWs);
    await setRefreshSchedule(authFor(owner, ownerWs), { datasetId: owned.datasetId, kind: "hourly", minute: 0 });
    await setRefreshSchedule(authFor(other, otherWs), { datasetId: foreign.datasetId, kind: "hourly", minute: 0 });
    await (await refreshSchedules()).updateOne({ workspaceId: ownerWs, datasetId: owned.datasetId }, { $set: { nextRunAt: "2020-01-01T00:00:00.000Z" } });
    await (await refreshSchedules()).updateOne({ workspaceId: otherWs, datasetId: foreign.datasetId }, { $set: { nextRunAt: "2020-01-01T00:00:00.000Z" } });
    await scanDueSchedules(new Date("2026-12-24T12:00:00.000Z"), ownerWs);
    const foreignStored = await (await refreshSchedules()).findOne({ workspaceId: otherWs, datasetId: foreign.datasetId });
    expect(foreignStored?.nextRunAt).toBe("2020-01-01T00:00:00.000Z");
    await setRefreshSchedule(authFor(owner, ownerWs), { datasetId: owned.datasetId, kind: "hourly", minute: 0, paused: true });
    await (await refreshSchedules()).updateOne({ workspaceId: ownerWs, datasetId: owned.datasetId }, { $set: { nextRunAt: "2020-01-01T00:00:00.000Z", enabled: false } });
    const paused = await scanDueSchedules(new Date("2026-12-24T12:00:00.000Z"), ownerWs);
    expect(paused.due).toBe(0);
  });

  it("enqueues one job for two scans of the same slot and skips an overlapping scan", async () => {
    const admin = await createUser({ email: "slot@example.com", name: "Admin", password: "password123", role: "admin" });
    const workspaceId = await ensurePersonalWorkspace(admin.id);
    const { datasetId } = await seed(admin.id, workspaceId);
    await setRefreshSchedule(authFor(admin, workspaceId), { datasetId, kind: "hourly", minute: 0 });
    process.env.DASH_REFRESH_EXECUTION = "true";
    await (await refreshExecutionControl()).updateOne({ _id: "refresh_execution" }, { $set: { enabled: true } });
    await (await refreshSchedules()).updateOne({ workspaceId, datasetId }, { $set: { nextRunAt: "2020-01-01T00:00:00.000Z" } });
    const first = scanDueSchedules(new Date("2026-12-24T12:00:00.000Z"), workspaceId);
    const overlap = scanDueSchedules(new Date("2026-12-24T12:00:00.000Z"), workspaceId);
    const [done, skipped] = await Promise.all([first, overlap]);
    expect(done.skipped).toBe(false);
    expect(skipped.skipped).toBe(true);
    expect(skipped.executionAllowed).toBe(true);
    await (await refreshSchedules()).updateOne({ workspaceId, datasetId }, { $set: { nextRunAt: "2020-01-01T00:00:00.000Z" } });
    const again = await scanDueSchedules(new Date("2026-12-24T12:05:00.000Z"), workspaceId);
    expect(again.queued).toBe(0);
    expect(await (await refreshJobsV2()).countDocuments({ datasetId, trigger: "schedule" })).toBe(1);
  });

  it("does not skip a workspace tick while another workspace or the all-workspaces scan runs", async () => {
    const owner = await createUser({ email: "scan-a@example.com", name: "Owner", password: "password123", role: "admin" });
    const other = await createUser({ email: "scan-b@example.com", name: "Other", password: "password123", role: "member" });
    const ownerWs = await ensurePersonalWorkspace(owner.id);
    const otherWs = await ensurePersonalWorkspace(other.id);
    const owned = await seed(owner.id, ownerWs);
    const foreign = await seed(other.id, otherWs);
    await setRefreshSchedule(authFor(owner, ownerWs), { datasetId: owned.datasetId, kind: "hourly", minute: 0 });
    await setRefreshSchedule(authFor(other, otherWs), { datasetId: foreign.datasetId, kind: "hourly", minute: 0 });
    await (await refreshSchedules()).updateOne({ workspaceId: ownerWs, datasetId: owned.datasetId }, { $set: { nextRunAt: "2020-01-01T00:00:00.000Z" } });
    await (await refreshSchedules()).updateOne({ workspaceId: otherWs, datasetId: foreign.datasetId }, { $set: { nextRunAt: "2020-01-01T00:00:00.000Z" } });
    const first = scanDueSchedules(new Date("2026-12-24T12:00:00.000Z"), ownerWs);
    const second = scanDueSchedules(new Date("2026-12-24T12:00:00.000Z"), otherWs);
    const [ownerScan, otherScan] = await Promise.all([first, second]);
    expect(ownerScan.skipped).toBe(false);
    expect(otherScan.skipped).toBe(false);
    await (await refreshSchedules()).updateOne({ workspaceId: otherWs, datasetId: foreign.datasetId }, { $set: { nextRunAt: "2020-01-01T00:00:00.000Z" } });
    const all = scanDueSchedules(new Date("2026-12-24T12:00:00.000Z"));
    const tick = scanDueSchedules(new Date("2026-12-24T12:00:00.000Z"), otherWs);
    const [allScan, tickScan] = await Promise.all([all, tick]);
    expect(allScan.skipped).toBe(false);
    expect(tickScan.skipped).toBe(false);
  });

  it("does not queue a dataset with auto refresh off after a source event", async () => {
    const admin = await createUser({ email: "flag@example.com", name: "Admin", password: "password123", role: "admin" });
    const workspaceId = await ensurePersonalWorkspace(admin.id);
    const { datasetId, sourceId } = await seed(admin.id, workspaceId);
    const result = await onSourceDataChange({ workspaceId, sourceId, changed: true });
    expect(result.queuedDatasetIds).toEqual([]);
    expect(result.skippedDatasetIds).toEqual([datasetId]);
    expect(await (await refreshJobsV2()).countDocuments({ datasetId })).toBe(0);
  });

  it("refuses a schedule write for Data Analyst and lets Data Analyst read policies", async () => {
    expect(toolAllowedForRole("get_refresh_policies", "data_analyst")).toBe(true);
    expect(toolAllowedForRole("set_refresh_schedule", "data_analyst")).toBe(false);
    expect(toolAllowedForRole("set_refresh_schedule", "data_management")).toBe(true);
    const admin = await createUser({ email: "sched-role@example.com", name: "Admin", password: "password123", role: "admin" });
    const workspaceId = await ensurePersonalWorkspace(admin.id);
    const { datasetId } = await seed(admin.id, workspaceId);
    const analyst = await issueApiToken({
      userId: admin.id,
      workspaceId,
      name: "Analyst",
      scopes: ["read", "write", "mcp"],
      expiresAt: null,
      refreshRole: "data_analyst",
    });
    const scheduleHandlers = Schedule.options.server!.handlers as { POST: (input: { request: Request }) => Promise<Response> };
    const denied = await scheduleHandlers.POST({
      request: new Request("http://localhost/api/refresh/schedule", {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${analyst.token}` },
        body: JSON.stringify({ datasetId, kind: "manual" }),
      }),
    });
    expect(denied.status).toBe(403);
    expect(await denied.json()).toMatchObject({ ok: false, code: "role_forbidden" });
    const policyHandlers = Policies.options.server!.handlers as { GET: (input: { request: Request }) => Promise<Response> };
    const read = await policyHandlers.GET({
      request: new Request(`http://localhost/api/refresh/policies?datasetId=${datasetId}`, {
        headers: { authorization: `Bearer ${analyst.token}` },
      }),
    });
    expect(read.status).toBe(200);
    expect(await read.json()).toMatchObject({ ok: true });
    const mcp = await mcpHandler.fetch(
      new Request("http://localhost/mcp", {
        method: "POST",
        headers: { "content-type": "application/json", accept: "application/json, text/event-stream" },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 2,
          method: "tools/call",
          params: { name: "set_refresh_schedule", arguments: { datasetId, kind: "manual" } },
        }),
      }),
      {
        authInfo: {
          token: "test-token",
          clientId: admin.id,
          scopes: ["read", "write", "mcp"],
          extra: { workspaceId, via: "token", refreshRole: "data_analyst" },
        },
      },
    );
    const text = await mcp.text();
    const line = text.split("\n").find((item) => item.startsWith("data:")) ?? text;
    const payload = JSON.parse(line.replace(/^data:\s*/, "")).result as { structuredContent?: { ok: boolean; code?: string }; content: Array<{ text: string }> };
    expect(payload.structuredContent ?? JSON.parse(payload.content[0]!.text)).toMatchObject({ ok: false, code: "role_forbidden" });
  });

  it("runs an authenticated tick and enqueues nothing while the switch is off", async () => {
    const admin = await createUser({ email: "tick-auth@example.com", name: "Admin", password: "password123", role: "admin" });
    const workspaceId = await ensurePersonalWorkspace(admin.id);
    const { datasetId } = await seed(admin.id, workspaceId);
    await setRefreshSchedule(authFor(admin, workspaceId), { datasetId, kind: "hourly", minute: 0 });
    await (await refreshSchedules()).updateOne(
      { workspaceId, datasetId },
      { $set: { nextRunAt: "2020-01-01T00:00:00.000Z" } },
    );
    const session = await createSession(admin.id);
    const handlers = Tick.options.server!.handlers as { POST: (input: { request: Request }) => Promise<Response> };
    const response = await handlers.POST({
      request: new Request("http://localhost/api/refresh/tick", {
        method: "POST",
        headers: { cookie: `dash_session=${session}` },
      }),
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ ok: true, queued: 0, executionAllowed: false });
    expect(await (await refreshJobsV2()).countDocuments({ datasetId })).toBe(0);
  });

  it("refuses a tick for Data Analyst and a viewer and leaves the next run unchanged", async () => {
    const admin = await createUser({ email: "tick-role@example.com", name: "Admin", password: "password123", role: "admin" });
    const viewerUser = await createUser({ email: "tick-viewer@example.com", name: "Viewer", password: "password123", role: "member" });
    const workspace = await createWorkspace(admin, "Tick roles");
    await setWorkspaceMember(admin, workspace.id, viewerUser.id, "viewer");
    const { datasetId } = await seed(admin.id, workspace.id);
    await setRefreshSchedule(authFor(admin, workspace.id), { datasetId, kind: "hourly", minute: 0 });
    await (await refreshSchedules()).updateOne(
      { workspaceId: workspace.id, datasetId },
      { $set: { nextRunAt: "2020-01-01T00:00:00.000Z" } },
    );
    const analyst = await issueApiToken({
      userId: admin.id,
      workspaceId: workspace.id,
      name: "Analyst",
      scopes: ["read", "write", "mcp"],
      expiresAt: null,
      refreshRole: "data_analyst",
    });
    const handlers = Tick.options.server!.handlers as { POST: (input: { request: Request }) => Promise<Response> };
    const analystTick = await handlers.POST({
      request: new Request("http://localhost/api/refresh/tick", {
        method: "POST",
        headers: { authorization: `Bearer ${analyst.token}` },
      }),
    });
    expect(analystTick.status).toBe(403);
    expect(await analystTick.json()).toMatchObject({ ok: false, code: "role_forbidden" });
    const viewerSession = await createSession(viewerUser.id);
    const viewerTick = await handlers.POST({
      request: new Request("http://localhost/api/refresh/tick", {
        method: "POST",
        headers: { cookie: `dash_session=${viewerSession}`, "x-dash-workspace-id": workspace.id },
      }),
    });
    expect(viewerTick.status).toBe(403);
    expect(await viewerTick.json()).toMatchObject({ ok: false, code: "role_forbidden" });
    const stored = await (await refreshSchedules()).findOne({ workspaceId: workspace.id, datasetId });
    expect(stored?.nextRunAt).toBe("2020-01-01T00:00:00.000Z");
  });

  it("returns the refresh error envelope when the tick scan fails", async () => {
    const admin = await createUser({ email: "tick-fail@example.com", name: "Admin", password: "password123", role: "admin" });
    await ensurePersonalWorkspace(admin.id);
    const session = await createSession(admin.id);
    const spy = vi.spyOn(scan, "scanDueSchedules").mockRejectedValue(new Error("scan failed"));
    const handlers = Tick.options.server!.handlers as { POST: (input: { request: Request }) => Promise<Response> };
    const response = await handlers.POST({
      request: new Request("http://localhost/api/refresh/tick", {
        method: "POST",
        headers: { cookie: `dash_session=${session}` },
      }),
    });
    spy.mockRestore();
    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({
      ok: false,
      code: "scan_failed",
      message: "The refresh schedule scan failed.",
    });
  });

  it("releases a scan lock after an error and caps due rows", async () => {
    const admin = await createUser({ email: "scan-lock@example.com", name: "Admin", password: "password123", role: "admin" });
    const workspaceId = await ensurePersonalWorkspace(admin.id);
    await expect(scanDueSchedules(new Date("invalid"), workspaceId)).rejects.toThrow();
    const afterWorkspaceError = await scanDueSchedules(new Date("2026-12-24T12:00:00.000Z"), workspaceId);
    expect(afterWorkspaceError.skipped).toBe(false);
    await expect(scanDueSchedules(new Date("invalid"))).rejects.toThrow();
    const afterGlobalError = await scanDueSchedules(new Date("2026-12-24T12:00:00.000Z"));
    expect(afterGlobalError.skipped).toBe(false);
    const rows = [
      {
        _id: "cap-late",
        workspaceId,
        datasetId: "cap-ds-late",
        timezone: "UTC",
        cron: "0 * * * *",
        enabled: true,
        nextRunAt: "2021-01-01T00:00:00.000Z",
        lastRunAt: null,
        createdBy: admin.id,
        createdAt: "2026-01-01T00:00:00.000Z",
        updatedAt: "2026-01-01T00:00:00.000Z",
        kind: "hourly",
      },
    ];
    for (let index = 0; index < SCAN_ROW_CAP; index += 1) {
      rows.push({
        _id: `cap-${index}`,
        workspaceId,
        datasetId: `cap-ds-${index}`,
        timezone: "UTC",
        cron: "0 * * * *",
        enabled: true,
        nextRunAt: "2020-01-01T00:00:00.000Z",
        lastRunAt: null,
        createdBy: admin.id,
        createdAt: "2026-01-01T00:00:00.000Z",
        updatedAt: "2026-01-01T00:00:00.000Z",
        kind: "hourly",
      });
    }
    await (await refreshSchedules()).insertMany(rows);
    const capScan = await scanDueSchedules(new Date("2026-12-24T14:00:00.000Z"), workspaceId);
    expect(capScan.due).toBe(SCAN_ROW_CAP);
    const late = await (await refreshSchedules()).findOne({ workspaceId, datasetId: "cap-ds-late" });
    expect(late?.nextRunAt).toBe("2021-01-01T00:00:00.000Z");
  }, 20_000);

  it("rejects a wrap cron on REST and MCP and lists only visible workspace policies", async () => {
    const owner = await createUser({ email: "policy-owner@example.com", name: "Owner", password: "password123", role: "admin" });
    const other = await createUser({ email: "policy-other@example.com", name: "Other", password: "password123", role: "member" });
    const ownerWs = await ensurePersonalWorkspace(owner.id);
    const otherWs = await ensurePersonalWorkspace(other.id);
    const owned = await seed(owner.id, ownerWs);
    const foreign = await seed(other.id, otherWs);
    await setRefreshSchedule(authFor(owner, ownerWs), { datasetId: owned.datasetId, kind: "hourly", minute: 0 });
    await setRefreshSchedule(authFor(other, otherWs), { datasetId: foreign.datasetId, kind: "hourly", minute: 0 });
    const listed = await getRefreshPolicies(authFor(owner, ownerWs), {});
    expect(listed.ok).toBe(true);
    if (listed.ok) {
      expect(listed.policies.map((row) => row.datasetId)).toEqual([owned.datasetId]);
    }
    const session = await createSession(owner.id);
    const scheduleHandlers = Schedule.options.server!.handlers as { POST: (input: { request: Request }) => Promise<Response> };
    for (const cron of ["0,50 * * * *", "*/16 * * * *"]) {
      const rest = await scheduleHandlers.POST({
        request: new Request("http://localhost/api/refresh/schedule", {
          method: "POST",
          headers: { "content-type": "application/json", cookie: `dash_session=${session}` },
          body: JSON.stringify({ datasetId: owned.datasetId, kind: "custom", cron, timezone: "UTC" }),
        }),
      });
      expect(rest.status).toBe(400);
      expect(await rest.json()).toMatchObject({ ok: false, code: "schedule_invalid" });
      const mcp = await mcpHandler.fetch(
        new Request("http://localhost/mcp", {
          method: "POST",
          headers: { "content-type": "application/json", accept: "application/json, text/event-stream" },
          body: JSON.stringify({
            jsonrpc: "2.0",
            id: 9,
            method: "tools/call",
            params: { name: "set_refresh_schedule", arguments: { datasetId: owned.datasetId, kind: "custom", cron, timezone: "UTC" } },
          }),
        }),
        { authInfo: { token: "test-token", clientId: owner.id, scopes: ["read", "write", "mcp"], extra: { workspaceId: ownerWs, via: "session" } } },
      );
      const text = await mcp.text();
      const line = text.split("\n").find((item) => item.startsWith("data:")) ?? text;
      const payload = JSON.parse(line.replace(/^data:\s*/, "")).result as {
        structuredContent?: { ok: boolean; code?: string };
        content: Array<{ text: string }>;
      };
      expect(payload.structuredContent ?? JSON.parse(payload.content[0]!.text)).toMatchObject({ ok: false, code: "schedule_invalid" });
    }
  });

  it("refuses a tick without a credential and publishes schedule tool schemas", async () => {
    const handlers = Tick.options.server!.handlers as { POST: (input: { request: Request }) => Promise<Response> };
    const denied = await handlers.POST({ request: new Request("http://localhost/api/refresh/tick", { method: "POST" }) });
    expect(denied.status).toBe(401);
    expect(await denied.json()).toMatchObject({ ok: false, code: "unauthenticated" });
    const admin = await createUser({ email: "schema@example.com", name: "Admin", password: "password123", role: "admin" });
    const workspaceId = await ensurePersonalWorkspace(admin.id);
    const listed = await mcpHandler.fetch(
      new Request("http://localhost/mcp", {
        method: "POST",
        headers: { "content-type": "application/json", accept: "application/json, text/event-stream" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
      }),
      { authInfo: { token: "test-token", clientId: admin.id, scopes: ["read", "write", "mcp"], extra: { workspaceId, via: "session" } } },
    );
    const text = await listed.text();
    const line = text.split("\n").find((item) => item.startsWith("data:")) ?? text;
    const tools = JSON.parse(line.replace(/^data:\s*/, "")).result.tools as Array<{ name: string; inputSchema?: unknown; outputSchema?: unknown }>;
    for (const name of ["set_refresh_schedule", "get_refresh_policies"]) {
      const tool = tools.find((item) => item.name === name);
      expect(tool?.inputSchema).toBeTruthy();
      expect(tool?.outputSchema).toBeTruthy();
    }
  });
});
