import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { ConnectionConfig } from "@dash/core";
import { dataSources } from "../db.ts";
import { createDataSource, getDataSourceConfig } from "../services/data-sources.ts";
import { runInOrganization, type OrganizationRef } from "./context.ts";
import { changeSecretOfDataKey } from "./data-key.ts";
import { installEgressGuard } from "./egress.ts";
import { createPerson, createTestOrganization, destroyTenancy, useFreshTenancy } from "./test-tenancy.ts";

const config = { kind: "postgres", host: "db.example.com", database: "sales", user: "u", password: "p" } as ConnectionConfig;
const access = { workspaceId: "shared", includeUnowned: false };

let one: OrganizationRef;
let two: OrganizationRef;
let userId: string;

beforeEach(async () => {
  installEgressGuard();
  await useFreshTenancy();
  const person = await createPerson("ann");
  userId = person.account._id;
  one = await createTestOrganization("One", person);
  two = await createTestOrganization("Two", person);
});
afterEach(() => {
  vi.unstubAllEnvs();
  return destroyTenancy();
});

const add = () => createDataSource({ name: "Sales", description: "", config, createdBy: userId, workspaceId: "shared" });

it("opens connection settings only in their own organization and data source", async () => {
  const { first, second, row } = await runInOrganization(one, async () => {
    const [a, b] = [await add(), await add()];
    expect(await getDataSourceConfig(access, a.id)).toEqual(config);
    const stored = (await (await dataSources()).findOne({ _id: a.id }))!;
    await (await dataSources()).updateOne({ _id: b.id }, { $set: { configEncrypted: stored.configEncrypted } });
    return { first: a.id, second: b.id, row: stored };
  });
  await runInOrganization(one, () => expect(getDataSourceConfig(access, second)).rejects.toThrow());
  await runInOrganization(two, async () => {
    await (await dataSources()).insertOne(row);
    await expect(getDataSourceConfig(access, first)).rejects.toThrow();
  });
});

it("opens the connection settings with a new secret after the change, and not before", async () => {
  await runInOrganization(one, async () => {
    const { id } = await add();
    vi.stubEnv("DASH_SECRET", "a different secret");
    await expect(getDataSourceConfig(access, id)).rejects.toThrow();
    await expect(changeSecretOfDataKey("not the old secret")).rejects.toThrow();
    expect(await changeSecretOfDataKey("unit-test-secret")).toBe(true);
    expect(await getDataSourceConfig(access, id)).toEqual(config);
    // A second run after a stop changes nothing.
    expect(await changeSecretOfDataKey("unit-test-secret")).toBe(false);
  });
});
