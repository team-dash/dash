import { MongoClient } from "mongodb";

/** Remove the databases of this test run only. The name has a random part. */
export default async function removeDatabases(): Promise<void> {
  const name = process.env.DASH_BROWSER_TEST_DATABASE;
  if (!name || !/^dash_browser_[0-9a-f]{8}$/.test(name)) return;
  const client = await new MongoClient(process.env.MONGODB_URI!).connect();
  try {
    const { databases } = await client.db("admin").admin().listDatabases({ nameOnly: true });
    const own = databases.filter((database) => database.name === name || database.name.startsWith(`${name}_`));
    await Promise.all(own.map((database) => client.db(database.name).dropDatabase()));
  } finally {
    await client.close();
  }
}
