import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import {
  LAYOUT_COLLECTION,
  PLATFORM_COLLECTIONS,
  TENANT_COLLECTIONS,
} from "./db-collections.ts";
import { DatabaseLayoutError, closeDb, organizationCollection, platformCollection, removeOrganizationData } from "./db.ts";
import { runInOrganization, type OrganizationRef } from "./tenancy/context.ts";
import { destroyAppDatabase, useFreshAppDatabase, withRawDatabase } from "./test-db.ts";

const ONE: OrganizationRef = { id: "1111111111111111", name: "One" };
const TWO: OrganizationRef = { id: "2222222222222222", name: "Two" };

afterEach(destroyAppDatabase);

const names = () =>
  withRawDatabase(async (db) => (await db.listCollections({}, { nameOnly: true }).toArray()).map(({ name }) => name).sort());

it("does not change a database of an earlier Dash version", async () => {
  await useFreshAppDatabase();
  const old = { _id: "ada" as never, email: "ada@example.com", role: "admin" };
  await withRawDatabase((db) => db.collection("users").insertOne(old));
  await expect(platformCollection("accounts")).rejects.toBeInstanceOf(DatabaseLayoutError);
  expect(await withRawDatabase((db) => db.collection("users").find().toArray())).toEqual([old]);
  expect((await names()).filter((name) => name !== LAYOUT_COLLECTION)).toEqual(["users"]);
  // A second start does not accept the record of the first one.
  await expect(platformCollection("accounts")).rejects.toBeInstanceOf(DatabaseLayoutError);
  await withRawDatabase((db) => db.dropDatabase());
});

it("starts again on its own database, and on one that Dash Cloud prepared", async () => {
  await useFreshAppDatabase();
  await withRawDatabase((db) => db.collection("cloud_instance").insertOne({ instanceId: "x" }));
  await (await platformCollection<{ _id: string }>("accounts")).insertOne({ _id: "ada" });
  await closeDb();
  expect(await (await platformCollection("accounts")).countDocuments()).toBe(1);
});

/** The indexes for the functions of `db.ts` that read all organizations. */
const PLATFORM_READS: Record<string, string[]> = {
  users: ["users_account"],
  refresh_schedules: ["refresh_schedules_all"],
  refresh_jobs_v2: ["refresh_jobs_v2_leases", "refresh_jobs_v2_waiting"],
};

it("starts each index of an organization collection with the organization", async () => {
  await useFreshAppDatabase();
  await platformCollection("accounts");
  await withRawDatabase(async (db) => {
    for (const name of TENANT_COLLECTIONS) {
      const indexes = await db.collection(name).indexes();
      const others = indexes.filter(
        ({ key, expireAfterSeconds, name: index }) =>
          index !== "_id_" && expireAfterSeconds === undefined && Object.keys(key)[0] !== "organizationId",
      );
      expect(others.map(({ name: index }) => index).sort(), name).toEqual(PLATFORM_READS[name] ?? []);
      expect(indexes.some(({ key }) => Object.keys(key)[0] === "organizationId"), name).toBe(true);
      // A unique index with no organization would show one organization that a different one uses a value.
      expect(others.filter(({ unique }) => unique), name).toEqual([]);
    }
  });
});

it("removes all data of one organization and no data of a different one", async () => {
  await useFreshAppDatabase();
  for (const organization of [ONE, TWO]) {
    await runInOrganization(organization, async () => {
      for (const name of TENANT_COLLECTIONS) await (await organizationCollection<{ _id: string }>(name)).insertOne({ _id: "row" });
    });
  }
  await removeOrganizationData(ONE.id);
  await withRawDatabase(async (db) => {
    for (const { name } of await db.listCollections().toArray()) {
      expect(await db.collection(name).countDocuments({ organizationId: ONE.id }), name).toBe(0);
    }
    for (const name of TENANT_COLLECTIONS) expect(await db.collection(name).countDocuments(), name).toBe(1);
  });
});

it("opens the database of Dash only in one file", () => {
  const server = new URL(".", import.meta.url).pathname;
  const files = readdirSync(server, { recursive: true, encoding: "utf8" }).filter(
    (file) => file.endsWith(".ts") && !file.endsWith(".test.ts") && !file.startsWith("test-"),
  );
  const readers = files.filter((file) => readFileSync(join(server, file), "utf8").includes("mongoUri"));
  expect(readers.sort()).toEqual(["db.ts", "env.ts"]);
});

it("gives each collection one owner", () => {
  expect(TENANT_COLLECTIONS.filter((name) => (PLATFORM_COLLECTIONS as readonly string[]).includes(name))).toEqual([]);
});
