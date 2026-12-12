import type { Neo4jConnectionConfig } from "@dash/core";
import { resolveNeo4jTarget } from "@dash/adapter-neo4j";

/** Environment values for the hosted Neo4j demo. The password stays out of logs. */
export interface Neo4jDemoSettings {
  /** Bolt URI with no user and no password. The scheme selects TLS. */
  connectionString: string;
  host: string;
  database: string;
  user: string;
  password: string;
  /** True for `bolt+s` and `neo4j+s`. Those schemes check the server certificate. */
  encrypted: boolean;
}

export type DemoEnv = Record<string, string | undefined>;

const REQUIRED = ["NEO4J_DEMO_URI", "NEO4J_DEMO_USER", "NEO4J_DEMO_PASSWORD"] as const;

export class Neo4jDemoConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "Neo4jDemoConfigError";
  }
}

function present(value: string | undefined, trim: boolean): boolean {
  if (value === undefined) return false;
  return (trim ? value.trim() : value).length > 0;
}

/** Names of the required variables that are absent or blank. */
export function missingDemoEnv(env: DemoEnv): string[] {
  return REQUIRED.filter((name) => !present(env[name], name !== "NEO4J_DEMO_PASSWORD"));
}

export function demoEnvMessage(missing: readonly string[]): string {
  if (missing.length === 0) return "Set NEO4J_DEMO_URI, NEO4J_DEMO_USER, and NEO4J_DEMO_PASSWORD.";
  if (missing.length === 1) return `Set ${missing[0]}.`;
  if (missing.length === 2) return `Set ${missing[0]} and ${missing[1]}.`;
  const head = missing.slice(0, -1).join(", ");
  return `Set ${head}, and ${missing[missing.length - 1]}.`;
}

/** Remove a secret from text. A short value stays, so the function does not hide a common word. */
export function redactSecrets(message: string, secrets: readonly string[]): string {
  const unique = [...new Set(secrets.filter((secret) => secret.length >= 3))];
  unique.sort((left, right) => right.length - left.length);
  let text = message;
  for (const secret of unique) {
    text = text.split(secret).join("[redacted]");
    const encoded = encodeURIComponent(secret);
    if (encoded !== secret && encoded.length >= 3) text = text.split(encoded).join("[redacted]");
  }
  return text.replace(/([a-z][a-z0-9+.-]*:\/\/)[^@\s/]+@/gi, "$1");
}

/**
 * Read the demo connection from the environment.
 * You can omit `NEO4J_DEMO_DATABASE`. The default name is `neo4j`.
 */
export function readNeo4jDemoConfig(env: DemoEnv): Neo4jDemoSettings {
  const missing = missingDemoEnv(env);
  if (missing.length > 0) throw new Neo4jDemoConfigError(demoEnvMessage(missing));
  const rawUri = env.NEO4J_DEMO_URI!.trim();
  const user = env.NEO4J_DEMO_USER!.trim();
  const password = env.NEO4J_DEMO_PASSWORD!;
  const database = env.NEO4J_DEMO_DATABASE?.trim() || "neo4j";
  try {
    const target = resolveNeo4jTarget({
      kind: "neo4j",
      connectionString: rawUri,
      user,
      password,
      database,
    });
    return {
      connectionString: target.uri,
      host: target.host,
      database: target.database,
      user: target.user,
      password: target.password,
      encrypted: target.encrypted,
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : "Neo4j connection is invalid";
    throw new Neo4jDemoConfigError(redactSecrets(message, [password, rawUri]));
  }
}

/** Writer config. The URI keeps `neo4j+s` or `bolt+s`. The driver then checks the server certificate. */
export function demoWriterConfig(settings: Neo4jDemoSettings): Neo4jConnectionConfig {
  return {
    kind: "neo4j",
    connectionString: settings.connectionString,
    user: settings.user,
    password: settings.password,
    database: settings.database,
  };
}

export function demoSecrets(env: DemoEnv, settings?: Neo4jDemoSettings): string[] {
  const secrets = [env.NEO4J_DEMO_PASSWORD ?? "", settings?.password ?? ""];
  const raw = env.NEO4J_DEMO_URI ?? "";
  if (raw.includes("@")) secrets.push(raw);
  return secrets;
}
