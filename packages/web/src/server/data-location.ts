import { MongoServerError, type Db } from "mongodb";
import { randomId } from "./crypto.ts";
import { DATA_COLLECTIONS, IDENTITY_COLLECTION } from "./db-collections.ts";

/**
 * Where the data collections live. `settings` is the settings database.
 * `separate` is a database that holds the same `dataId` in its identity record.
 */
interface DataLocationDoc {
  _id: "data_location";
  place: "settings" | "separate";
  dataId?: string;
  /** False until the data database holds the identity record. A stopped start continues from here. */
  confirmed?: boolean;
  /** True after a deletion removed the data. */
  removed?: boolean;
}

interface DataIdentityDoc {
  _id: "data";
  dataId: string;
}

/** The configuration names a data database that is not the recorded one. Dash must not start. */
export class DataLocationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "DataLocationError";
  }
}

function isDuplicateKey(error: unknown): boolean {
  return error instanceof MongoServerError && error.code === 11000;
}

async function holdsData(db: Db): Promise<boolean> {
  const found = await Promise.all(
    DATA_COLLECTIONS.map((name) => db.collection(name).findOne({}, { projection: { _id: 1 } })),
  );
  return found.some((row) => row !== null);
}

async function readIdentity(data: Db): Promise<DataIdentityDoc | null> {
  return data.collection<DataIdentityDoc>(IDENTITY_COLLECTION).findOne({ _id: "data" });
}

/** Record the settings database as the data location, or fail when the data is in a different database. */
async function confirmShared(settings: Db): Promise<void> {
  const records = settings.collection<DataLocationDoc>("settings");
  await records
    .updateOne({ _id: "data_location" }, { $setOnInsert: { place: "settings" } }, { upsert: true })
    .catch((error: unknown) => {
      if (!isDuplicateKey(error)) throw error;
    });
  const record = await records.findOne({ _id: "data_location" });
  if (record?.place === "separate") {
    throw new DataLocationError(
      "The data of this installation is in a separate database. Set DASH_DATA_MONGODB_URI to that database.",
    );
  }
}

/** Reserve a new separate database. The record comes first, so a stopped start can continue. */
async function reserveSeparate(settings: Db, data: Db): Promise<void> {
  if (await holdsData(settings)) {
    throw new DataLocationError(
      "The settings database already holds the data of this installation, and Dash cannot move it. Remove DASH_DATA_MONGODB_URI.",
    );
  }
  if ((await readIdentity(data)) || (await holdsData(data))) {
    throw new DataLocationError(
      "DASH_DATA_MONGODB_URI names a database that already holds data. Use an empty database.",
    );
  }
  await settings
    .collection<DataLocationDoc>("settings")
    .updateOne(
      { _id: "data_location", place: { $ne: "separate" } },
      { $set: { place: "separate", dataId: randomId(), confirmed: false } },
      { upsert: true },
    )
    .catch((error: unknown) => {
      // A different server reserved the database first. The next read uses its record.
      if (!isDuplicateKey(error)) throw error;
    });
}

/**
 * Before a deletion, make sure that `data` is the database with the data. A
 * wrong variable points at an empty database, and the real data then stays
 * with no record of it.
 */
export async function assertDataLocation(settings: Db, data: Db): Promise<void> {
  const record = await settings.collection<DataLocationDoc>("settings").findOne({ _id: "data_location" });
  if (!record || record.removed || (record.place === "separate" && record.confirmed !== true)) return;
  const correct =
    record.place === "separate"
      ? settings !== data && (await readIdentity(data))?.dataId === record.dataId
      : settings === data;
  if (!correct) throw new DataLocationError("The configuration does not name the data database of this organization.");
}

export async function markDataRemoved(settings: Db): Promise<void> {
  await settings
    .collection<DataLocationDoc>("settings")
    .updateOne({ _id: "data_location" }, { $set: { removed: true } });
}

/**
 * Compare the configured data database with the recorded one. Without this
 * check, a changed variable shows old data or no data, and nothing reports it.
 */
export async function confirmDataLocation(settings: Db, data: Db, separate: boolean): Promise<void> {
  if (!separate) return confirmShared(settings);
  const records = settings.collection<DataLocationDoc>("settings");
  if ((await records.findOne({ _id: "data_location" }))?.place !== "separate") {
    await reserveSeparate(settings, data);
  }
  const record = await records.findOne({ _id: "data_location" });
  if (!record?.dataId) throw new DataLocationError("The data location record is not complete.");
  if (record.confirmed !== true) {
    await data
      .collection<DataIdentityDoc>(IDENTITY_COLLECTION)
      .insertOne({ _id: "data", dataId: record.dataId })
      .catch((error: unknown) => {
        if (!isDuplicateKey(error)) throw error;
      });
  }
  if ((await readIdentity(data))?.dataId !== record.dataId) {
    throw new DataLocationError(
      "DASH_DATA_MONGODB_URI does not name the data database of this installation. Correct the variable.",
    );
  }
  if (record.confirmed !== true) {
    await records.updateOne({ _id: "data_location", dataId: record.dataId }, { $set: { confirmed: true } });
  }
}
