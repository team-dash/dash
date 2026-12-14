import { createCouchbaseAdapter } from "@dash/adapter-couchbase";
import { createElasticsearchAdapter } from "@dash/adapter-elasticsearch";
import { createOpenSearchAdapter } from "@dash/adapter-opensearch";
import type { AdapterQueryResult, CouchbaseConnectionConfig, ElasticsearchConnectionConfig, OpenSearchConnectionConfig } from "@dash/core";
import { connect } from "couchbase";
import { afterAll, beforeAll, describe } from "vitest";
import { registerExportContract } from "./contract.ts";
import { createDatasetExporter } from "./exporter.ts";

const NOT_READY = "Test cluster is not ready. Start it with `pnpm test:services:start`.";
const EXPORT_BUCKET = "dash_export";
const READ_COLUMNS = ["id", "label", "amount", "active", "meta"] as const;

function envPort(name: string, fallback: number): number {
  const value = Number(process.env[name] ?? fallback);
  if (!Number.isInteger(value) || value < 1) {
    throw new Error(`Invalid ${name}`);
  }
  return value;
}

function basicAuth(user: string, password: string): string {
  return `Basic ${Buffer.from(`${user}:${password}`).toString("base64")}`;
}

function elasticsearchConfig(): ElasticsearchConnectionConfig {
  return {
    kind: "elasticsearch",
    host: process.env.DASH_TEST_ELASTICSEARCH_HOST ?? "127.0.0.1",
    port: envPort("DASH_TEST_ELASTICSEARCH_PORT", 9219),
    user: "elastic",
    password: process.env.DASH_TEST_ELASTICSEARCH_PASSWORD ?? "dash_test",
    tls: false,
  };
}

function openSearchConfig(): OpenSearchConnectionConfig {
  const host = process.env.DASH_TEST_OPENSEARCH_HOST ?? "127.0.0.1";
  const node = process.env.DASH_TEST_OPENSEARCH_NODE ?? `http://${host}:${envPort("DASH_TEST_OPENSEARCH_PORT", 9209)}`;
  return { kind: "opensearch", node };
}

function couchbaseConfig(): CouchbaseConnectionConfig {
  const network = process.env.DASH_TEST_COUCHBASE_NETWORK ?? "external";
  if (network !== "default" && network !== "external") {
    throw new Error(`Invalid DASH_TEST_COUCHBASE_NETWORK`);
  }
  return {
    kind: "couchbase",
    host: process.env.DASH_TEST_COUCHBASE_HOST ?? "127.0.0.1",
    port: envPort("DASH_TEST_COUCHBASE_PORT", 11299),
    bucket: EXPORT_BUCKET,
    scope: "_default",
    user: process.env.DASH_TEST_COUCHBASE_USER ?? "dash",
    password: process.env.DASH_TEST_COUCHBASE_PASSWORD ?? "dashdash",
    network,
  };
}

function missingObject(error: unknown): boolean {
  const message = error instanceof Error ? error.message.toLowerCase() : "";
  return (
    message.includes("not found") ||
    message.includes("no such index") ||
    message.includes("index_not_found") ||
    message.includes("does not exist")
  );
}

async function readRows(
  query: (resource: string) => Promise<AdapterQueryResult>,
  resource: string,
): Promise<Record<string, unknown>[]> {
  try {
    const result = await query(resource);
    return result.rows;
  } catch (error) {
    if (missingObject(error)) {
      return [];
    }
    throw error;
  }
}

describe("Elasticsearch export", () => {
  const config = elasticsearchConfig();
  const adapter = createElasticsearchAdapter(config);
  const origin = `http://${config.host}:${config.port ?? 9219}`;
  const auth = basicAuth(config.user ?? "elastic", config.password ?? "");
  beforeAll(async () => {
    const result = await adapter.testConnection();
    if (!result.ok) {
      throw new Error(`${NOT_READY} ${result.message}`);
    }
  });
  afterAll(async () => {
    await adapter.close();
    await deleteScratchIndices(origin, auth);
  });
  registerExportContract({
    open: () => createDatasetExporter(config),
    target: (table) => ({ name: table }),
    rows: (target) =>
      stableRows(() =>
        readRows(
          (resource) =>
            adapter.query({
              resource,
              columns: [...READ_COLUMNS],
              orderBy: [{ column: "id", direction: "asc" }],
              limit: 20,
            }),
          target.name,
        ),
      ),
    drop: async (target) => {
      await fetch(`${origin}/${target.name}`, { method: "DELETE", headers: { Authorization: auth } }).catch(
        () => undefined,
      );
    },
  });
});

describe("OpenSearch export", () => {
  const config = openSearchConfig();
  const adapter = createOpenSearchAdapter(config);
  beforeAll(async () => {
    const result = await adapter.testConnection();
    if (!result.ok) {
      throw new Error(`${NOT_READY} ${result.message}`);
    }
  });
  afterAll(async () => {
    await deleteScratchIndices(config.node ?? "http://127.0.0.1:9209");
    await adapter.close();
  });
  registerExportContract({
    open: () => createDatasetExporter(config),
    target: (table) => ({ name: table }),
    rows: (target) =>
      stableRows(() =>
        readRows(
          (resource) =>
            adapter.query({
              resource,
              columns: [...READ_COLUMNS],
              orderBy: [{ column: "id", direction: "asc" }],
              limit: 20,
            }),
          target.name,
        ),
      ),
    drop: async (target) => {
      const node = config.node ?? "http://127.0.0.1:9209";
      await fetch(`${node}/${target.name}`, { method: "DELETE" }).catch(() => undefined);
    },
  });
});

describe("Couchbase export", () => {
  const config = couchbaseConfig();
  const adapter = createCouchbaseAdapter(config);
  beforeAll(async () => {
    try {
      await ensureExportBucket();
      const result = await adapter.testConnection();
      if (!result.ok) {
        throw new Error(result.message);
      }
    } catch (error) {
      throw new Error(`${NOT_READY} ${error instanceof Error ? error.message : ""}`);
    }
  });
  afterAll(async () => {
    await adapter.close();
    await deleteExportBucket().catch(() => undefined);
  });
  registerExportContract({
    open: () => createDatasetExporter(config),
    target: (table) => ({ name: table }),
    rows: (target) =>
      waitForDocuments(() =>
        readRows(
          (resource) =>
            adapter.query({
              resource,
              columns: [...READ_COLUMNS],
              orderBy: [{ column: "id", direction: "asc" }],
              limit: 20,
            }),
          target.name,
        ),
      ),
    drop: async (target) => {
      const cluster = await connect(couchbaseUrl(config), {
        username: config.user ?? "dash",
        password: config.password ?? "",
      });
      try {
        await cluster.bucket(EXPORT_BUCKET).collections().dropCollection(target.name, "_default");
      } catch {
        // The collection is already gone.
      } finally {
        await cluster.close();
      }
    },
  });
});

function couchbaseUrl(config: CouchbaseConnectionConfig): string {
  const host = config.host ?? "127.0.0.1";
  const port = config.port ?? 11210;
  const network = config.network ? `?network=${config.network}` : "";
  return `couchbase://${host}:${port}${network}`;
}

function managementAuth(): { url: string; auth: string } {
  const port = envPort("DASH_TEST_COUCHBASE_MGMT_PORT", 18099);
  const user = process.env.DASH_TEST_COUCHBASE_USER ?? "dash";
  const password = process.env.DASH_TEST_COUCHBASE_PASSWORD ?? "dashdash";
  return {
    url: `http://127.0.0.1:${port}/pools/default/buckets/${EXPORT_BUCKET}`,
    auth: basicAuth(user, password),
  };
}

async function ensureExportBucket(): Promise<void> {
  const { url, auth } = managementAuth();
  const found = await fetch(url, { headers: { Authorization: auth }, redirect: "manual" });
  if (found.status === 404) {
    await found.body?.cancel();
    const body = new URLSearchParams({
      name: EXPORT_BUCKET,
      bucketType: "couchbase",
      ramQuotaMB: "100",
      replicaNumber: "0",
    });
    const created = await fetch(url.slice(0, url.lastIndexOf("/")), {
      method: "POST",
      headers: { Authorization: auth, "Content-Type": "application/x-www-form-urlencoded" },
      body,
      redirect: "manual",
    });
    await created.body?.cancel();
    if (created.status !== 202 && created.status !== 200) {
      throw new Error(`Couchbase export bucket was not created (${created.status}).`);
    }
  } else if (!found.ok) {
    throw new Error(`Couchbase export bucket was not readable (${found.status}).`);
  } else {
    await found.body?.cancel();
  }
  const deadline = Date.now() + 60_000;
  let last = "Couchbase export bucket did not become ready.";
  while (Date.now() < deadline) {
    const cluster = await connect(couchbaseUrl(couchbaseConfig()), {
      username: process.env.DASH_TEST_COUCHBASE_USER ?? "dash",
      password: process.env.DASH_TEST_COUCHBASE_PASSWORD ?? "dashdash",
      timeouts: { connectTimeout: 5_000, queryTimeout: 5_000 },
    }).catch((error: unknown) => {
      last = error instanceof Error ? error.message : last;
      return undefined;
    });
    if (!cluster) {
      await delay(500);
      continue;
    }
    try {
      const result = await cluster.query<number>("SELECT RAW COUNT(*) FROM system:buckets AS b WHERE b.`name` = $1", {
        parameters: [EXPORT_BUCKET],
        timeout: 5_000,
        readOnly: true,
      });
      if (result.rows[0] === 1) {
        return;
      }
    } catch (error) {
      last = error instanceof Error ? error.message : last;
    } finally {
      await cluster.close().catch(() => undefined);
    }
    await delay(500);
  }
  throw new Error(last);
}

async function deleteExportBucket(): Promise<void> {
  const { url, auth } = managementAuth();
  await fetch(url, { method: "DELETE", headers: { Authorization: auth }, redirect: "manual" });
}

async function deleteScratchIndices(origin: string, auth?: string): Promise<void> {
  const headers = auth ? { Authorization: auth } : undefined;
  const listed = await fetch(`${origin}/_cat/indices?format=json&h=index`, { headers }).catch(() => undefined);
  if (!listed?.ok) {
    return;
  }
  const body: unknown = await listed.json().catch(() => []);
  if (!Array.isArray(body)) {
    return;
  }
  for (const entry of body) {
    const name = entry && typeof entry === "object" ? (entry as { index?: unknown }).index : undefined;
    if (typeof name !== "string" || !/^(?:exp_[0-9a-f]{8}|z[0-9a-f]{8})$/.test(name)) {
      continue;
    }
    await fetch(`${origin}/${name}`, { method: "DELETE", headers }).catch(() => undefined);
  }
}

async function waitForDocuments(read: () => Promise<Record<string, unknown>[]>): Promise<Record<string, unknown>[]> {
  let previous = "";
  let last: Record<string, unknown>[] = [];
  const deadline = Date.now() + 8_000;
  while (Date.now() < deadline) {
    last = await read();
    const signature = JSON.stringify(last);
    if (last.length > 0 && signature === previous) {
      return last;
    }
    previous = signature;
    await delay(400);
  }
  return last;
}

async function stableRows(read: () => Promise<Record<string, unknown>[]>): Promise<Record<string, unknown>[]> {
  let previous = "";
  let last: Record<string, unknown>[] = [];
  const deadline = Date.now() + 8_000;
  do {
    last = await read();
    const signature = JSON.stringify(last);
    if (signature === previous) {
      return last;
    }
    previous = signature;
    await delay(400);
  } while (Date.now() < deadline);
  return last;
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}
