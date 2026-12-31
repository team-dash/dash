import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { nowIso, refreshAudit, refreshJobsV2, refreshSchedules } from "./db.ts";
import { drainRefreshJobs } from "./refresh/runner.ts";
import { runDueWork } from "./scheduler.ts";
import { currentOrganization, runInOrganization, type OrganizationRef } from "./tenancy/context.ts";
import { createOrganization } from "./tenancy/provisioning.ts";
import { setOrganizationSuspended } from "./tenancy/registry.ts";
import { startTenancy } from "./tenancy/startup.ts";
import { destroyTenancy, send, useFreshTenancy } from "./tenancy/test-tenancy.ts";

// Only one test replaces the function, because no real source stalls on demand.
vi.mock("./refresh/runner.ts", async (original) => {
  const actual = await original<typeof import("./refresh/runner.ts")>();
  return { ...actual, drainRefreshJobs: vi.fn(actual.drainRefreshJobs) };
});

const SECRET = "scheduler-secret-with-32-characters";

beforeEach(async () => {
  await useFreshTenancy();
  vi.stubEnv("DASH_SCHEDULER", "external");
  vi.stubEnv("DASH_SCHEDULER_SECRET", SECRET);
  vi.stubEnv("DASH_REFRESH_EXECUTION", "true");
});
afterEach(async () => {
  vi.unstubAllEnvs();
  await destroyTenancy();
});

const PAST = "2026-01-01T00:00:00.000Z";

/** Add a schedule. Its dataset does not exist, so its job ends with an error after one claim. */
async function addSchedule(organization: OrganizationRef, datasetId: string, nextRunAt = PAST): Promise<void> {
  await runInOrganization(organization, async () => {
    await (await refreshSchedules()).insertOne({
      _id: datasetId,
      workspaceId: `w-${datasetId}`,
      datasetId,
      timezone: "UTC",
      cron: "0 3 * * *",
      kind: "daily",
      enabled: true,
      nextRunAt,
      lastRunAt: null,
      createdBy: "ada",
      createdAt: nowIso(),
      updatedAt: nowIso(),
    });
  });
}

async function claims(organization: OrganizationRef): Promise<number> {
  return runInOrganization(organization, async () =>
    (await refreshAudit()).countDocuments({ action: "refresh_job_claim", result: "ok" }),
  );
}

const tick = (token?: string) => send("POST", "/api/system/tick", { token, noOrigin: true });

it("runs the due work of each active organization, and tells the caller only numbers", async () => {
  const [acme, globex, stopped] = [
    await createOrganization("Acme"),
    await createOrganization("Globex"),
    await createOrganization("Stopped"),
  ];
  for (const id of ["one", "two"]) await addSchedule(acme, id);
  await addSchedule(globex, "three");
  await addSchedule(stopped, "four");
  await setOrganizationSuspended(stopped.id, true);

  const response = await tick(SECRET);
  expect(response.status).toBe(200);
  const answer = (await response.json()) as { nextDueAt: string };
  expect(answer).toEqual({
    ok: true,
    due: 3,
    jobs: 3,
    failed: 0,
    remaining: false,
    nextDueAt: expect.stringMatching(/T03:00:00\.000Z$/),
  });
  expect(answer.nextDueAt > nowIso()).toBe(true);
  expect([await claims(acme), await claims(globex), await claims(stopped)]).toEqual([2, 1, 0]);
});

it("opens no organization that has no work", async () => {
  await createOrganization("Idle");
  const later = await createOrganization("Later");
  await addSchedule(later, "one", "2999-01-01T00:00:00.000Z");
  vi.mocked(drainRefreshJobs).mockClear();
  expect(await runDueWork(Date.now() + 20_000)).toMatchObject({ due: 0, jobs: 0, nextDueAt: "2999-01-01T00:00:00.000Z" });
  expect(drainRefreshJobs).not.toHaveBeenCalled();
});

it("runs each job once when two servers get a wake-up at the same time", async () => {
  const acme = await createOrganization("Acme");
  for (let index = 0; index < 6; index += 1) await addSchedule(acme, `dataset-${index}`);
  const later = Date.now() + 20_000;
  const results = await Promise.all([runDueWork(later), runDueWork(later)]);
  expect(results[0].jobs + results[1].jobs).toBe(6);
  expect(await claims(acme)).toBe(6);
  expect(await runInOrganization(acme, async () => (await refreshJobsV2()).countDocuments())).toBe(6);
});

it("starts no work after the time limit, and says that work remains", async () => {
  const acme = await createOrganization("Acme");
  await addSchedule(acme, "one");
  expect(await runDueWork(Date.now())).toMatchObject({ due: 0, jobs: 0, remaining: true, nextDueAt: PAST });
});

it("does the work of the other organizations while a job of one organization does not end", async () => {
  const [acme, globex] = [await createOrganization("Acme"), await createOrganization("Globex")];
  let release = () => {};
  const { drainRefreshJobs: drain } = await vi.importActual<typeof import("./refresh/runner.ts")>("./refresh/runner.ts");
  vi.mocked(drainRefreshJobs).mockImplementation((...args) =>
    currentOrganization()?.id === acme.id
      ? new Promise((resolve) => (release = () => resolve(0)))
      : drain(...args),
  );
  await addSchedule(acme, "zero");
  expect(await runDueWork(Date.now() + 500)).toMatchObject({ jobs: 0 });
  await addSchedule(globex, "one");
  // The second call does not wait for the job of Acme.
  const startedAt = Date.now();
  expect(await runDueWork(startedAt + 20_000)).toMatchObject({ due: 1, jobs: 1 });
  expect(Date.now() - startedAt).toBeLessThan(10_000);
  release();
  vi.mocked(drainRefreshJobs).mockImplementation(drain);
});

it("answers a second wake-up at once during the first one", async () => {
  await createOrganization("Acme");
  const statuses = await Promise.all([tick(SECRET), tick(SECRET)].map(async (response) => (await response).status));
  expect(statuses.sort()).toEqual([200, 202]);
});

it("refuses a wrong secret, and a server that does not use an external scheduler", async () => {
  for (const token of [undefined, "wrong", `${SECRET}x`]) expect((await tick(token)).status).toBe(401);
  vi.stubEnv("DASH_SCHEDULER", "internal");
  expect((await tick(SECRET)).status).toBe(404);
});

it("does not start with a wrong scheduler configuration", () => {
  vi.stubEnv("DASH_SCHEDULER_SECRET", "short");
  expect(startTenancy).toThrow("32 characters");
  vi.stubEnv("DASH_SCHEDULER", "cron");
  expect(startTenancy).toThrow("internal, external, or off");
  vi.stubEnv("DASH_SCHEDULER", "");
  expect(startTenancy).not.toThrow();
});
