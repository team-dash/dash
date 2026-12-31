import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { MongoClient } from "mongodb";
import { DATA_COLLECTIONS, IDENTITY_COLLECTION, SETTINGS_COLLECTIONS } from "./db-collections.ts";
import { DataLocationError } from "./data-location.ts";
import { closeDb, dashboards, dropDb, getDataDb, getDb } from "./db.ts";
import { destroyAppDatabase, uniqueAppMongoUri, useFreshAppDatabase } from "./test-db.ts";

async function names(uri: string): Promise<string[]> {
  const client = new MongoClient(uri);
  try {
    const rows = await client.db().listCollections({}, { nameOnly: true }).toArray();
    return rows.map((row) => row.name).sort();
  } finally {
    await client.close();
  }
}

/** Apply a new value the way a server restart does. */
async function restartWith(dataUri: string | undefined): Promise<void> {
  await closeDb();
  if (dataUri === undefined) delete process.env.DASH_DATA_MONGODB_URI;
  else process.env.DASH_DATA_MONGODB_URI = dataUri;
}

async function addDashboard(): Promise<void> {
  await (await dashboards()).insertOne({
    _id: "board",
    workspaceId: "workspace",
    name: "Board",
    description: "",
    widgets: [],
    createdBy: "user",
    createdAt: "",
    updatedAt: "",
  });
}

describe("data location", () => {
  beforeEach(async () => {
    await useFreshAppDatabase();
  });

  afterEach(async () => {
    await destroyAppDatabase();
    delete process.env.DASH_DATA_MONGODB_URI;
  });

  it("puts each collection in its own database and reads it again after a restart", async () => {
    const dataUri = uniqueAppMongoUri();
    await restartWith(dataUri);
    await addDashboard();
    expect((await getDataDb()).databaseName).not.toBe((await getDb()).databaseName);
    const settings = await names(process.env.MONGODB_URI!);
    const data = await names(dataUri);
    expect(settings.filter((name) => (DATA_COLLECTIONS as readonly string[]).includes(name))).toEqual([]);
    expect(data.filter((name) => (SETTINGS_COLLECTIONS as readonly string[]).includes(name))).toEqual([]);
    const known: string[] = [...SETTINGS_COLLECTIONS, ...DATA_COLLECTIONS, IDENTITY_COLLECTION];
    expect([...settings, ...data].filter((name) => !known.includes(name))).toEqual([]);

    await restartWith(dataUri);
    expect(await (await dashboards()).countDocuments()).toBe(1);
  });

  it("does not start when the variable goes away or names a different database", async () => {
    const dataUri = uniqueAppMongoUri();
    const otherUri = uniqueAppMongoUri();
    await restartWith(dataUri);
    await addDashboard();

    await restartWith(undefined);
    await expect(getDb()).rejects.toBeInstanceOf(DataLocationError);
    await restartWith(otherUri);
    await expect(getDb()).rejects.toBeInstanceOf(DataLocationError);

    await restartWith(dataUri);
    expect(await (await dashboards()).countDocuments()).toBe(1);
    const other = new MongoClient(otherUri);
    await other.db().dropDatabase();
    await other.close();
  });

  it("does not start when the variable appears on an install that already has data", async () => {
    await addDashboard();
    const dataUri = uniqueAppMongoUri();
    await restartWith(dataUri);
    await expect(getDb()).rejects.toThrow(/Remove DASH_DATA_MONGODB_URI/);

    await restartWith(undefined);
    expect(await (await dashboards()).countDocuments()).toBe(1);
    const unused = new MongoClient(dataUri);
    await unused.db().dropDatabase();
    await unused.close();
  });

  it("does not use the data database of a different install", async () => {
    const dataUri = uniqueAppMongoUri();
    await restartWith(dataUri);
    await addDashboard();
    const first = process.env.MONGODB_URI!;

    process.env.MONGODB_URI = uniqueAppMongoUri();
    await restartWith(dataUri);
    await expect(getDb()).rejects.toThrow(/already holds data/);
    const second = new MongoClient(process.env.MONGODB_URI);
    await second.db().dropDatabase();
    await second.close();

    process.env.MONGODB_URI = first;
    await restartWith(dataUri);
    expect(await (await dashboards()).countDocuments()).toBe(1);
    await dropDb();
  });
});
