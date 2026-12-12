import { pathToFileURL } from "node:url";
import neo4j from "neo4j-driver";
import {
  demoSecrets,
  missingDemoEnv,
  demoEnvMessage,
  readNeo4jDemoConfig,
  redactSecrets,
  type DemoEnv,
  type Neo4jDemoSettings,
} from "./neo4j-demo-env.ts";

/** One read keeps an Aura Free instance awake. The query does not write. */
export const KEEPALIVE_QUERY = "MATCH (n) RETURN count(n) AS n LIMIT 1";

export const KEEPALIVE_SKIPPED = "The Neo4j demo secrets are not set. This keep-alive exits.";

function countValue(value: unknown): number {
  if (neo4j.isInt(value)) return value.toNumber();
  const count = Number(value ?? 0);
  if (!Number.isFinite(count)) throw new Error("Neo4j keep-alive returned no count");
  return count;
}

/** Run the keep-alive read. The URI scheme selects TLS and certificate checks. */
export async function countDemoNodes(settings: Neo4jDemoSettings): Promise<number> {
  const driver = neo4j.driver(settings.connectionString, neo4j.auth.basic(settings.user, settings.password), {
    connectionTimeout: 10_000,
    maxConnectionPoolSize: 1,
    telemetryDisabled: true,
    userAgent: "dash-seed-keepalive",
  });
  try {
    const session = driver.session({ database: settings.database, defaultAccessMode: neo4j.session.READ });
    try {
      const result = await session.run(KEEPALIVE_QUERY);
      const record = result.records[0];
      if (!record) throw new Error("Neo4j keep-alive returned no count");
      return countValue(record.get("n"));
    } finally {
      await session.close();
    }
  } finally {
    await driver.close();
  }
}

export interface RunKeepaliveInput {
  env: DemoEnv;
  log?: (line: string) => void;
  warn?: (line: string) => void;
  error?: (line: string) => void;
}

/**
 * Read one count from Neo4j.
 * When all three secrets are absent, return 0.
 * When only some secrets are set, return 1.
 */
export async function runNeo4jDemoKeepalive(input: RunKeepaliveInput): Promise<number> {
  const warn = input.warn ?? ((line: string) => console.warn(line));
  const fail = input.error ?? ((line: string) => console.error(line));
  const log = input.log ?? ((line: string) => console.log(line));
  const missing = missingDemoEnv(input.env);
  if (missing.length === 3) {
    warn(KEEPALIVE_SKIPPED);
    return 0;
  }
  if (missing.length > 0) {
    fail(demoEnvMessage(missing));
    return 1;
  }
  let settings: Neo4jDemoSettings;
  try {
    settings = readNeo4jDemoConfig(input.env);
  } catch (error) {
    const message = error instanceof Error ? error.message : "Neo4j connection is invalid";
    fail(redactSecrets(message, demoSecrets(input.env)));
    return 1;
  }
  try {
    const count = await countDemoNodes(settings);
    log(`host=${settings.host} database=${settings.database}`);
    log(`nodes=${count}`);
    return 0;
  } catch (error) {
    const message = error instanceof Error ? error.message : "Neo4j keep-alive failed";
    fail(redactSecrets(message, demoSecrets(input.env, settings)));
    return 1;
  }
}

function isDirectRun(): boolean {
  const entry = process.argv[1];
  if (!entry) return false;
  return import.meta.url === pathToFileURL(entry).href;
}

if (isDirectRun()) {
  runNeo4jDemoKeepalive({ env: process.env })
    .then((code) => {
      process.exitCode = code;
    })
    .catch((error: unknown) => {
      const message = error instanceof Error ? error.message : "Neo4j keep-alive failed";
      console.error(redactSecrets(message, demoSecrets(process.env)));
      process.exitCode = 1;
    });
}
