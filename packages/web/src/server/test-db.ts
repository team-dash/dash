import { randomBytes } from "node:crypto";
import { MongoClient, type Db } from "mongodb";
import { closeDb, dropDb } from "./db.ts";
import { getEnv } from "./env.ts";

/** Isolated database on the shared adapter-test MongoDB cluster. */
export function uniqueAppMongoUri(): string {
  const host = process.env.DASH_TEST_MONGODB_HOST ?? "127.0.0.1";
  const port = process.env.DASH_TEST_MONGODB_PORT ?? "27029";
  const user = process.env.DASH_TEST_MONGODB_USER ?? "dash";
  const password = process.env.DASH_TEST_MONGODB_PASSWORD ?? "dash";
  const authSource = process.env.DASH_TEST_MONGODB_AUTH_SOURCE ?? "admin";
  const name = `dash_app_${randomBytes(4).toString("hex")}`;
  return `mongodb://${encodeURIComponent(user)}:${encodeURIComponent(password)}@${host}:${port}/${name}?authSource=${encodeURIComponent(authSource)}`;
}

export async function useFreshAppDatabase(): Promise<void> {
  await closeDb();
  process.env.DASH_SECRET = "unit-test-secret";
  delete process.env.DEMO_ENVIRONMENT;
  delete process.env.DASH_DATABASE_PATH;
  delete process.env.DASH_CLOUD_MANAGED;
  delete process.env.DASH_OWNER_INVITE_HASH;
  delete process.env.DASH_OWNER_INVITE_EXPIRES_AT;
  process.env.MONGODB_URI = uniqueAppMongoUri();
}

/** Read and change the database as MongoDB holds it, with no organization layer. */
export async function withRawDatabase<T>(run: (db: Db) => Promise<T>): Promise<T> {
  const { mongoUri, databaseName } = getEnv();
  const client = new MongoClient(mongoUri);
  try {
    return await run(client.db(databaseName));
  } finally {
    await client.close();
  }
}

export async function destroyAppDatabase(): Promise<void> {
  await dropDb();
  await closeDb();
}
