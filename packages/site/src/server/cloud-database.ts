import { type BackupCollection, type InstanceDatabase, isInstanceDatabaseName } from "@dash/cloud";
import { BSON, MongoClient } from "mongodb";

const { EJSON } = BSON;

import { cloudMongoUri } from "./env";

function client(): MongoClient {
  return new MongoClient(cloudMongoUri(), { serverSelectionTimeoutMS: 5000 });
}

function requireInstanceDatabase(databaseName: string): void {
  if (!isInstanceDatabaseName(databaseName)) {
    throw new Error("The instance database name is not valid.");
  }
}

/** Dump and restore one instance database on the Cloud MongoDB cluster. */
export class MongoInstanceDatabase implements InstanceDatabase {
  async listCollections(databaseName: string): Promise<string[]> {
    requireInstanceDatabase(databaseName);
    const mongo = client();
    try {
      await mongo.connect();
      const rows = await mongo.db(databaseName).listCollections({}, { nameOnly: true }).toArray();
      return rows
        .map((row) => row.name)
        .filter((name) => !name.startsWith("system."))
        .sort();
    } finally {
      await mongo.close();
    }
  }

  async readCollection(databaseName: string, name: string): Promise<unknown[]> {
    requireInstanceDatabase(databaseName);
    const mongo = client();
    try {
      await mongo.connect();
      const docs = await mongo.db(databaseName).collection(name).find({}).toArray();
      return docs.map((doc) => EJSON.serialize(doc));
    } finally {
      await mongo.close();
    }
  }

  async replaceCollections(databaseName: string, collections: BackupCollection[]): Promise<void> {
    requireInstanceDatabase(databaseName);
    const mongo = client();
    try {
      await mongo.connect();
      const db = mongo.db(databaseName);
      const existing = await db.listCollections({}, { nameOnly: true }).toArray();
      for (const row of existing) {
        if (!row.name.startsWith("system."))
          await db
            .collection(row.name)
            .drop()
            .catch(() => undefined);
      }
      for (const collection of collections) {
        if (collection.documents.length === 0) {
          await db.createCollection(collection.name);
          continue;
        }
        const docs = collection.documents.map((doc) =>
          EJSON.deserialize(doc as Record<string, unknown>),
        );
        await db.collection(collection.name).insertMany(docs);
      }
    } finally {
      await mongo.close();
    }
  }

  async dropDatabase(databaseName: string): Promise<void> {
    requireInstanceDatabase(databaseName);
    const mongo = client();
    try {
      await mongo.connect();
      await mongo.db(databaseName).dropDatabase();
    } finally {
      await mongo.close();
    }
  }
}
