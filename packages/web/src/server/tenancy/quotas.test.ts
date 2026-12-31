import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { ConnectionConfig, DataAdapter } from "@dash/core";
import { PostgresAdapter } from "@dash/adapter-postgres";
import { closeAdapters, closeOrganizationAdapters, getAdapter } from "../adapters/registry.ts";
import { datasetRows, datasets, refreshExecutionControl } from "../db.ts";
import { enqueueRefreshJobInsert } from "../refresh/queue.ts";
import { createDataSource } from "../services/data-sources.ts";
import { importMergedDataset } from "../services/datasets.ts";
import { runInOrganization, type OrganizationRef } from "./context.ts";
import { installEgressGuard } from "./egress.ts";
import { withQuerySlot } from "./quotas.ts";
import {
  createPerson,
  createTestOrganization,
  destroyTenancy,
  useFreshTenancy,
  type TestPerson,
} from "./test-tenancy.ts";

let ada: TestPerson;
let acme: OrganizationRef;

const config = (port: number): ConnectionConfig => ({
  kind: "postgres",
  connectionString: `postgres://dash:dash@127.0.0.1:${port}/dash`,
});

beforeEach(async () => {
  installEgressGuard();
  await useFreshTenancy();
  ada = await createPerson("ada");
  acme = {
    ...(await createTestOrganization("Acme", ada)),
    limits: { queries: 2, jobs: 1, sources: 1, rows: 300 },
  };
});
afterEach(async () => {
  vi.unstubAllEnvs();
  await closeAdapters();
  await destroyTenancy();
});

it("refuses a source, a dataset, and a job after the limit of the organization", async () => {
  vi.stubEnv("DASH_REFRESH_EXECUTION", "true");
  await runInOrganization(acme, async () => {
    const createdBy = ada.account._id;
    const source = (name: string) => createDataSource({ name, description: "", config: config(5432), createdBy });
    const workspaceId = "w";
    await source("one");
    await expect(source("two")).rejects.toThrow("limit for data sources");

    const rows = Array.from({ length: 200 }, (_, id) => ({ id }));
    const payload = { name: "Rows", schema: [{ name: "id", type: "number", nullable: false }], rows, truncated: false };
    const save = () => importMergedDataset({ workspaceId, createdBy, origin: "http://localhost:3000", payload });
    await save();
    await expect(save()).rejects.toMatchObject({ status: 400, code: "storage_limit" });
    expect([await (await datasets()).countDocuments(), await (await datasetRows()).countDocuments()]).toEqual([1, 1]);

    const job = (datasetId: string) =>
      enqueueRefreshJobInsert({ workspaceId, datasetId, kind: "refresh_dataset", trigger: "manual", slot: datasetId });
    // A new organization has its refresh switch on.
    expect(await (await refreshExecutionControl()).findOne({ _id: "refresh_execution" })).toMatchObject({ enabled: true });
    expect(await job("a")).toMatchObject({ inserted: true });
    expect(await job("b")).toMatchObject({ inserted: false, rateLimited: true });
  });
});

it("lets the queries of one organization wait, and does not delay a different organization", async () => {
  const globex = await createTestOrganization("Globex", ada);
  let running = 0;
  let most = 0;
  const releases: (() => void)[] = [];
  const query = () =>
    withQuerySlot(async () => {
      most = Math.max(most, (running += 1));
      await new Promise<void>((resolve) => releases.push(resolve));
      running -= 1;
    });
  const all = runInOrganization(acme, () => Promise.all([query(), query(), query(), query()]));
  await expect(runInOrganization(globex, () => withQuerySlot(async () => "done"))).resolves.toBe("done");
  while (releases.length > 0) {
    releases.shift()!();
    await new Promise((resolve) => setImmediate(resolve));
  }
  await all;
  expect(most).toBe(2);
  // A query that fails gives its slot back.
  await runInOrganization(acme, async () => {
    for (let index = 0; index < 3; index += 1) {
      await expect(withQuerySlot(() => Promise.reject(new Error("no")))).rejects.toThrow("no");
    }
  });
});

it("closes the connections of a suspended organization, and the oldest ones above the limit", async () => {
  const globex = await createTestOrganization("Globex", ada);
  const closed: DataAdapter[] = [];
  vi.spyOn(PostgresAdapter.prototype, "close").mockImplementation(async function (this: DataAdapter) {
    closed.push(this);
  });
  const adapter = (organization: OrganizationRef, id: string) =>
    runInOrganization(organization, () => getAdapter("w", id, config(5432)));
  const first = adapter(acme, "first");
  const other = adapter(globex, "other");
  expect(adapter(acme, "first")).toBe(first);
  vi.useFakeTimers();
  try {
    for (let index = 0; index < 50; index += 1) adapter(acme, `source-${index}`);
    // A query can still use the adapter that left the cache.
    expect(closed).toHaveLength(0);
    vi.advanceTimersByTime(5 * 60_000);
    expect(closed).toHaveLength(1);
  } finally {
    vi.useRealTimers();
  }
  expect(adapter(acme, "first")).not.toBe(first);
  closed.length = 0;
  await closeOrganizationAdapters(acme.id);
  expect(closed).toHaveLength(50);
  expect(adapter(globex, "other")).toBe(other);
});
