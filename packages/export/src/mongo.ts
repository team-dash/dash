import { randomBytes } from "node:crypto";
import { resolveDocumentDbTarget } from "@dash/adapter-documentdb";
import { resolveMongoTarget } from "@dash/adapter-mongodb";
import type { DataSourceKind, DocumentDbConnectionConfig, ExportResult, MongoConnectionConfig } from "@dash/core";
import { MongoClient, type Collection, type MongoClientOptions } from "mongodb";
import {
  asExportError,
  ExportConflictError,
  ExportConfirmationError,
  ExportFailedError,
  ExportSchemaError,
  isExportError,
  throwIfAborted,
} from "./errors.ts";
import type { DatasetExporter, ExportOptions, ExportRequest } from "./job.ts";
import { targetLabel } from "./names.ts";
import { batchSizes, columnMismatch, prepareDataset, type PreparedColumn, type PreparedDataset } from "./values.ts";

const INSERT_BATCH = 500;
const DATABASE_NAME = /^[A-Za-z0-9_-]{1,64}$/;

interface MongoOpen {
  uri: string;
  database: string;
  options: MongoClientOptions;
  secrets: string[];
}

export function openMongoExporter(config: MongoConnectionConfig): DatasetExporter {
  const target = resolveMongoTarget(config);
  return openDocument("mongodb", {
    uri: target.uri,
    database: target.database,
    options: target.options,
    secrets: secretsOf(config),
  });
}

export function openDocumentDbExporter(config: DocumentDbConnectionConfig): DatasetExporter {
  const target = resolveDocumentDbTarget(config);
  return openDocument("documentdb", {
    uri: target.uri,
    database: target.database,
    options: target.options,
    secrets: secretsOf(config),
  });
}

function openDocument(kind: DataSourceKind, open: MongoOpen): DatasetExporter {
  const client = new MongoClient(open.uri, open.options);
  return {
    kind,
    exportDataset: (request, options) =>
      exportDocuments(kind, client, open.database, request, options ?? {}, open.secrets),
    close: () => client.close(),
  };
}

async function exportDocuments(
  kind: DataSourceKind,
  client: MongoClient,
  defaultDatabase: string,
  request: ExportRequest,
  options: ExportOptions,
  secrets: string[],
): Promise<ExportResult> {
  const prepared = prepareDataset(request.dataset);
  const databaseName = request.target.namespace ?? defaultDatabase;
  if (!DATABASE_NAME.test(databaseName)) {
    throw new ExportSchemaError("The database name is invalid.");
  }
  const name = request.target.name;
  const label = targetLabel({ name, ...(request.target.namespace ? { namespace: databaseName } : {}) });
  const report = (phase: "inspect" | "prepare" | "write" | "done", rowsWritten: number, message: string) => {
    options.onProgress?.({ phase, rowsWritten, rowsTotal: prepared.rows.length, message });
  };
  throwIfAborted(options.signal);
  report("inspect", 0, "Dash checks the destination.");
  const db = client.db(databaseName);
  let exists = false;
  try {
    await client.connect();
    exists = (await db.listCollections({ name }, { nameOnly: true }).toArray()).length > 0;
  } catch (cause) {
    throw asExportError(cause, secrets);
  }
  if (request.mode === "create" && exists) {
    throw new ExportConflictError("The collection already exists. Choose append or replace.");
  }
  if (request.mode === "replace" && exists && !request.confirmReplace) {
    throw new ExportConfirmationError();
  }

  if (request.mode === "append" && exists) {
    const mismatch = await collectionMismatch(db.collection(name), prepared);
    if (mismatch) {
      throw new ExportSchemaError(mismatch);
    }
  }

  const replacing = request.mode === "replace" && exists;
  report("prepare", 0, replacing ? "Dash replaces the collection." : "Dash writes the collection.");
  try {
    if (replacing) {
      const temp = `z${randomBytes(4).toString("hex")}`;
      let batches = 0;
      try {
        batches = await writeCollection(db.collection(temp), prepared, options);
      } catch (cause) {
        await db.collection(temp).drop().catch(() => undefined);
        throw cause;
      }
      try {
        await db.collection(name).drop();
        await db.collection(temp).rename(name);
      } catch (cause) {
        const detail = cause instanceof Error ? cause.message : "The rename failed.";
        throw new ExportFailedError(
          asExportError(new Error(`Dash saved the new rows in ${temp}. ${detail}`), secrets).message,
        );
      }
      report("done", prepared.rows.length, `Dash wrote ${prepared.rows.length} rows.`);
      return done(kind, label, request.mode, prepared.rows.length, batches, true, true);
    }
    const batches = await writeCollection(db.collection(name), prepared, options);
    report("done", prepared.rows.length, `Dash wrote ${prepared.rows.length} rows.`);
    return done(kind, label, request.mode, prepared.rows.length, batches, !exists, false);
  } catch (cause) {
    if (isExportError(cause)) {
      throw cause;
    }
    throw asExportError(cause, secrets);
  }
}

/** Document stores keep no column types. Append checks the field names. */
async function collectionMismatch(collection: Collection, prepared: PreparedDataset): Promise<string | null> {
  const sample = await collection.findOne({}, { projection: { _id: 0 } });
  if (!sample) {
    return null;
  }
  const names = Object.keys(sample);
  const actual = names.map((name) => {
    const expected = prepared.columns.find((column) => column.name === name);
    return {
      name,
      type: expected?.type ?? null,
      nullable: expected?.nullable ?? true,
    };
  });
  return columnMismatch(prepared.columns, actual);
}

async function writeCollection(
  collection: Collection,
  prepared: PreparedDataset,
  options: ExportOptions,
): Promise<number> {
  if (prepared.rows.length === 0) {
    const found = await collection.db
      .listCollections({ name: collection.collectionName }, { nameOnly: true })
      .toArray();
    if (found.length === 0) {
      await collection.db.createCollection(collection.collectionName);
    }
    return 0;
  }
  const sizes = batchSizes(prepared.rows.length, Math.max(prepared.columns.length, 1), {
    maxParameters: 1_000_000,
    maxRows: options.batchRows && options.batchRows > 0 ? Math.min(options.batchRows, INSERT_BATCH) : INSERT_BATCH,
  });
  let offset = 0;
  for (const size of sizes) {
    throwIfAborted(options.signal);
    const slice = prepared.rows.slice(offset, offset + size);
    await collection.insertMany(slice.map((row) => documentOf(prepared.columns, row)), { ordered: true });
    offset += size;
    options.onProgress?.({
      phase: "write",
      rowsWritten: offset,
      rowsTotal: prepared.rows.length,
      message: `Dash wrote ${offset} of ${prepared.rows.length} rows.`,
    });
  }
  return sizes.length;
}

function documentOf(columns: readonly PreparedColumn[], row: unknown[]): Record<string, unknown> {
  const document: Record<string, unknown> = {};
  columns.forEach((column, index) => {
    const value = row[index];
    if (value === null || value === undefined) {
      document[column.name] = null;
      return;
    }
    if (column.type === "timestamp") {
      document[column.name] = new Date(String(value));
      return;
    }
    document[column.name] = value;
  });
  return document;
}

function secretsOf(config: { password?: string; connectionString?: string }): string[] {
  return [config.password, config.connectionString].filter(
    (value): value is string => typeof value === "string" && value.length >= 4,
  );
}

function done(
  provider: DataSourceKind,
  target: string,
  mode: ExportRequest["mode"],
  rowsWritten: number,
  batches: number,
  created: boolean,
  replaced: boolean,
): ExportResult {
  return { provider, mode, target, rowsWritten, batches, created, replaced };
}
