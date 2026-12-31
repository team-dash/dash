import { MongoClient } from "mongodb";

/** Remove the database of this test run only. The name has a random part. */
export default async function removeDatabase(): Promise<void> {
  const name = process.env.DASH_BROWSER_TEST_DATABASE;
  if (!name || !/^dash_browser_[0-9a-f]{8}$/.test(name)) return;
  const client = await new MongoClient(process.env.MONGODB_URI!).connect();
  try {
    await client.db(name).dropDatabase();
  } finally {
    await client.close();
  }
}
