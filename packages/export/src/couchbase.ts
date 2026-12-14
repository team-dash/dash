import { randomBytes } from "node:crypto";
import { couchbaseErrorMessage, couchbaseTarget, scrubSecrets } from "@dash/adapter-couchbase";
import { assertIdentifier, type CouchbaseConnectionConfig, type ExportResult, type ExportTarget } from "@dash/core";
import { QueryScanConsistency, connect, type Bucket, type Cluster } from "couchbase";
import {
  ExportConflictError,
  ExportConfirmationError,
  ExportFailedError,
  ExportSchemaError,
  asExportError,
  isExportError,
  scrubMessage,
  throwIfAborted,
} from "./errors.ts";
import type { DatasetExporter, ExportOptions, ExportRequest } from "./job.ts";
import { targetLabel } from "./names.ts";
import { fieldNameMismatch } from "./search-index.ts";
import { batchSizes, prepareDataset, type PreparedColumn, type PreparedDataset } from "./values.ts";

const DEFAULT_BATCH_ROWS = 200;
const PREPARE_WAIT_MS = 20_000;

/** Couchbase calls for one export. Tests can pass a fake. */
export interface CouchbaseExportOps {
  exists(scope: string, name: string): Promise<boolean>;
  create(scope: string, name: string): Promise<void>;
  drop(scope: string, name: string): Promise<void>;
  /** Field names from one document. Null when the collection has no document. */
  sample(scope: string, name: string): Promise<string[] | null>;
  write(scope: string, name: string, documents: readonly Record<string, unknown>[]): Promise<void>;
  count(scope: string, name: string): Promise<number>;
  /** Wait until a query can read at least `minimumRows` documents. */
  sync(scope: string, name: string, minimumRows: number): Promise<void>;
}

/**
 * The collection name is the target name.
 * An omitted schema uses the scope from the connection.
 */
export function assertCouchbaseExportTarget(
  target: ExportTarget,
  scope: string,
): { scope: string; name: string } {
  const name = identifier(target.name, "collection");
  const scopeName = identifier(target.namespace ?? scope, "scope");
  if (name.length > 251) {
    throw new ExportSchemaError("The collection name is too long.");
  }
  if (scopeName.length > 251) {
    throw new ExportSchemaError("The scope name is too long.");
  }
  return { scope: scopeName, name };
}

export function couchbaseKeyspace(bucket: string, scope: string, name: string): string {
  return `${quoteIdent(bucket)}.${quoteIdent(scope)}.${quoteIdent(name)}`;
}

/**
 * One document. Null stays in the document.
 * Couchbase can test a field for null. A decimal stays text.
 */
export function couchbaseDocument(
  columns: readonly PreparedColumn[],
  row: readonly unknown[],
): Record<string, unknown> {
  const document: Record<string, unknown> = {};
  columns.forEach((column, index) => {
    const value = row[index];
    document[column.name] = value === undefined ? null : value;
  });
  return document;
}

/** Open a Couchbase exporter. The cluster connects on the first write. */
export function openCouchbaseExporter(config: CouchbaseConnectionConfig): DatasetExporter {
  const target = couchbaseTarget(config);
  const secrets = [config.password, config.connectionString, target.password].filter(
    (value): value is string => typeof value === "string" && value.length >= 4,
  );
  let cluster: Cluster | undefined;
  return {
    kind: "couchbase",
    async exportDataset(request, options) {
      try {
        cluster ??= await connect(target.connectionString, {
          username: target.user,
          password: target.password,
          timeouts: {
            connectTimeout: PREPARE_WAIT_MS,
            kvTimeout: 15_000,
            queryTimeout: PREPARE_WAIT_MS,
            managementTimeout: PREPARE_WAIT_MS,
          },
        });
      } catch (cause) {
        throw couchbaseFailure(cause, secrets);
      }
      return exportCouchbase(couchbaseOps(cluster, target.bucket, secrets), target.scope, request, options ?? {}, secrets);
    },
    async close() {
      const current = cluster;
      cluster = undefined;
      if (current) {
        await current.close();
      }
    },
  };
}

/** Create, append, or replace one collection. Replace writes the new collection first. */
export async function exportCouchbase(
  ops: CouchbaseExportOps,
  scope: string,
  request: ExportRequest,
  options: ExportOptions,
  secrets: readonly string[],
): Promise<ExportResult> {
  const prepared = prepareDataset(request.dataset);
  const place = assertCouchbaseExportTarget(request.target, scope);
  const report = (phase: "inspect" | "prepare" | "write" | "done", rowsWritten: number, message: string) => {
    options.onProgress?.({
      phase,
      rowsWritten,
      rowsTotal: prepared.rows.length,
      message,
    });
  };
  throwIfAborted(options.signal);
  report("inspect", 0, "Dash checks the destination.");
  let exists = false;
  try {
    exists = await ops.exists(place.scope, place.name);
  } catch (cause) {
    throw couchbaseFailure(cause, secrets);
  }
  if (request.mode === "create" && exists) {
    throw new ExportConflictError("The collection already exists. Choose append or replace.");
  }
  if (request.mode === "replace" && exists && !request.confirmReplace) {
    throw new ExportConfirmationError();
  }
  if (request.mode === "append" && exists) {
    const names = await ops.sample(place.scope, place.name).catch((cause: unknown) => {
      throw couchbaseFailure(cause, secrets);
    });
    if (names) {
      const mismatch = fieldNameMismatch(prepared.columns, names);
      if (mismatch) {
        throw new ExportSchemaError(mismatch);
      }
    }
  }

  const replacing = request.mode === "replace" && exists;
  report(
    "prepare",
    0,
    replacing
      ? "Dash replaces the collection."
      : exists
        ? "Dash appends the documents."
        : "Dash creates the collection.",
  );
  try {
    if (replacing) {
      return await replaceCollection(ops, place, prepared, request, options, report, secrets);
    }
    const before = exists ? await ops.count(place.scope, place.name) : 0;
    if (!exists) {
      await ops.create(place.scope, place.name);
    }
    const batches = await writeCollection(ops, place.scope, place.name, prepared, options, report);
    await ops.sync(place.scope, place.name, before + prepared.rows.length);
    report("done", prepared.rows.length, `Dash wrote ${prepared.rows.length} rows.`);
    return done(targetLabel(request.target), request.mode, prepared.rows.length, batches, !exists, false);
  } catch (cause) {
    if (isExportError(cause)) {
      throw cause;
    }
    throw couchbaseFailure(cause, secrets);
  }
}

async function replaceCollection(
  ops: CouchbaseExportOps,
  place: { scope: string; name: string },
  prepared: PreparedDataset,
  request: ExportRequest,
  options: ExportOptions,
  report: (phase: "inspect" | "prepare" | "write" | "done", rowsWritten: number, message: string) => void,
  secrets: readonly string[],
): Promise<ExportResult> {
  const temp = `z${randomBytes(4).toString("hex")}`;
  await ops.create(place.scope, temp);
  let batches = 0;
  try {
    batches = await writeCollection(ops, place.scope, temp, prepared, options, report);
  } catch (cause) {
    await ops.drop(place.scope, temp).catch(() => undefined);
    throw cause;
  }
  let dropped = false;
  try {
    throwIfAborted(options.signal);
    await ops.drop(place.scope, place.name);
    dropped = true;
    await ops.create(place.scope, place.name);
    await writeCollection(ops, place.scope, place.name, prepared, options, () => undefined);
    await ops.sync(place.scope, place.name, prepared.rows.length);
    await ops.drop(place.scope, temp);
  } catch (cause) {
    if (!dropped) {
      await ops.drop(place.scope, temp).catch(() => undefined);
      if (isExportError(cause)) {
        throw cause;
      }
      throw couchbaseFailure(cause, secrets);
    }
    const message = cause instanceof Error ? cause.message : "The copy failed.";
    throw new ExportFailedError(
      `Dash saved the new rows in ${temp}. The collection ${place.name} was not restored. ${message}`,
    );
  }
  report("done", prepared.rows.length, `Dash wrote ${prepared.rows.length} rows.`);
  return done(targetLabel(request.target), request.mode, prepared.rows.length, batches, true, true);
}

async function writeCollection(
  ops: CouchbaseExportOps,
  scope: string,
  name: string,
  prepared: PreparedDataset,
  options: ExportOptions,
  report: (phase: "inspect" | "prepare" | "write" | "done", rowsWritten: number, message: string) => void,
): Promise<number> {
  const sizes = batchSizes(prepared.rows.length, 1, {
    maxParameters: 100_000,
    maxRows: normalizeBatchRows(options.batchRows),
  });
  let written = 0;
  for (const size of sizes) {
    throwIfAborted(options.signal);
    const slice = prepared.rows.slice(written, written + size);
    const documents = slice.map((row) => couchbaseDocument(prepared.columns, row));
    await ops.write(scope, name, documents);
    written += size;
    report("write", written, `Dash wrote ${written} of ${prepared.rows.length} rows.`);
  }
  return sizes.length;
}

function couchbaseOps(cluster: Cluster, bucketName: string, secrets: readonly string[]): CouchbaseExportOps {
  const bucket = cluster.bucket(bucketName);
  return {
    exists: (scope, name) => collectionExists(bucket, scope, name),
    create: async (scope, name) => {
      await bucket.collections().createCollection(name, scope);
      await ensurePrimaryIndex(cluster, couchbaseKeyspace(bucketName, scope, name), secrets);
    },
    drop: async (scope, name) => {
      try {
        await bucket.collections().dropCollection(name, scope);
      } catch (cause) {
        const message = couchbaseErrorMessage(cause).toLowerCase();
        if (message.includes("not found") || message.includes("does not exist")) {
          return;
        }
        throw cause;
      }
    },
    async sample(scope, name) {
      const result = await cluster.query<Record<string, unknown>>(
        `SELECT d.* FROM ${couchbaseKeyspace(bucketName, scope, name)} AS d LIMIT 1`,
        { timeout: 15_000, readOnly: true, scanConsistency: QueryScanConsistency.RequestPlus },
      );
      const row = result.rows[0];
      if (!row || typeof row !== "object" || Array.isArray(row)) {
        return null;
      }
      return Object.keys(row);
    },
    async write(scope, name, documents) {
      const collection = bucket.scope(scope).collection(name);
      for (const document of documents) {
        await collection.upsert(`r${randomBytes(8).toString("hex")}`, document);
      }
    },
    count: (scope, name) => documentCount(cluster, couchbaseKeyspace(bucketName, scope, name)),
    async sync(scope, name, minimumRows) {
      const keyspace = couchbaseKeyspace(bucketName, scope, name);
      const deadline = Date.now() + PREPARE_WAIT_MS;
      let last = -1;
      while (Date.now() < deadline) {
        try {
          last = await documentCount(cluster, keyspace);
          if (last >= minimumRows && (await fieldSelectWorks(cluster, keyspace, minimumRows))) {
            return;
          }
        } catch {
          // The primary index is not ready yet.
        }
        await delay(300);
      }
      throw new ExportFailedError(`Couchbase indexed ${last} rows. Dash expected at least ${minimumRows}.`);
    },
  };
}

async function fieldSelectWorks(cluster: Cluster, keyspace: string, minimumRows: number): Promise<boolean> {
  if (minimumRows === 0) {
    return true;
  }
  const result = await cluster.query(`SELECT RAW d.id FROM ${keyspace} AS d LIMIT 1`, {
    timeout: 15_000,
    readOnly: true,
    scanConsistency: QueryScanConsistency.RequestPlus,
  });
  return result.rows.length > 0;
}

async function documentCount(cluster: Cluster, keyspace: string): Promise<number> {
  const result = await cluster.query<number>(`SELECT RAW COUNT(*) FROM ${keyspace} AS d`, {
    timeout: 15_000,
    readOnly: true,
    scanConsistency: QueryScanConsistency.RequestPlus,
  });
  const value = result.rows[0];
  return typeof value === "number" ? value : Number(value);
}

async function collectionExists(bucket: Bucket, scope: string, name: string): Promise<boolean> {
  const scopes = await bucket.collections().getAllScopes();
  const found = scopes.find((entry) => entry.name === scope);
  if (!found) {
    return false;
  }
  return found.collections.some((entry) => entry.name === name);
}

async function ensurePrimaryIndex(cluster: Cluster, keyspace: string, secrets: readonly string[]): Promise<void> {
  const deadline = Date.now() + PREPARE_WAIT_MS;
  let last = "Couchbase did not prepare the collection.";
  while (Date.now() < deadline) {
    try {
      await cluster.query(`CREATE PRIMARY INDEX IF NOT EXISTS ON ${keyspace}`, {
        timeout: 15_000,
        readOnly: false,
      });
      await cluster.query(`SELECT RAW 1 FROM ${keyspace} AS d LIMIT 1`, {
        timeout: 15_000,
        readOnly: true,
      });
      return;
    } catch (cause) {
      last = couchbaseErrorMessage(cause);
      await delay(300);
    }
  }
  throw new ExportFailedError(scrubMessage(scrubSecrets(last, secrets), secrets));
}

function identifier(name: string, label: string): string {
  try {
    return assertIdentifier(name, label);
  } catch (cause) {
    const message = cause instanceof Error ? cause.message : "The name is invalid.";
    throw new ExportSchemaError(message);
  }
}

function quoteIdent(name: string): string {
  return `\`${identifier(name, "identifier")}\``;
}

function couchbaseFailure(cause: unknown, secrets: readonly string[]): Error {
  if (isExportError(cause)) {
    return cause;
  }
  const message = scrubSecrets(couchbaseErrorMessage(cause), secrets);
  return asExportError(new Error(message), secrets);
}

function normalizeBatchRows(value: number | undefined): number {
  if (value === undefined || !Number.isInteger(value) || value < 1) {
    return DEFAULT_BATCH_ROWS;
  }
  return Math.min(value, DEFAULT_BATCH_ROWS);
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

function done(
  target: string,
  mode: ExportRequest["mode"],
  rowsWritten: number,
  batches: number,
  created: boolean,
  replaced: boolean,
): ExportResult {
  return { provider: "couchbase", mode, target, rowsWritten, batches, created, replaced };
}
