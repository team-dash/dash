import { randomBytes } from "node:crypto";
import { createNeo4jDriver, resolveNeo4jTarget } from "@dash/adapter-neo4j";
import {
  assertIdentifier,
  type ExportResult,
  type ExportTarget,
  type Neo4jConnectionConfig,
} from "@dash/core";
import neo4j, { type Driver, type Session } from "neo4j-driver";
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
import {
  batchSizes,
  columnMismatch,
  prepareDataset,
  type PreparedColumn,
  type PreparedDataset,
} from "./values.ts";

const DEFAULT_BATCH_ROWS = 500;
const MAX_BATCH_ROWS = 2_000;

/** The target name is the label. A schema prefix is not a Neo4j database. */
export function assertNeo4jExportTarget(target: ExportTarget): string {
  if (target.namespace) {
    throw new ExportSchemaError("Neo4j export uses one label. Remove the schema from the target name.");
  }
  return assertIdentifier(target.name, "label");
}

export function quoteNeo4jLabel(name: string): string {
  const safe = assertIdentifier(name, "label");
  return `\`${safe}\``;
}

/** Create one node for each row. Property values stay in `$rows`. */
export function createNodesCypher(label: string): string {
  return `UNWIND $rows AS row CREATE (n:${quoteNeo4jLabel(label)}) SET n = row`;
}

export function labelExistsCypher(label: string): string {
  return `MATCH (n:${quoteNeo4jLabel(label)}) RETURN 1 AS present LIMIT 1`;
}

export function labelKeysCypher(label: string): string {
  return `MATCH (n:${quoteNeo4jLabel(label)}) UNWIND keys(n) AS name RETURN DISTINCT name AS name`;
}

export function deleteLabelCypher(label: string): string {
  return `MATCH (n:${quoteNeo4jLabel(label)}) DETACH DELETE n`;
}

export function relabelCypher(from: string, to: string): string {
  return `MATCH (n:${quoteNeo4jLabel(from)}) SET n:${quoteNeo4jLabel(to)} REMOVE n:${quoteNeo4jLabel(from)}`;
}

/**
 * One property map. Null is omitted because Neo4j does not store null.
 * A decimal, a date, a timestamp, and JSON are text. A safe integer is an integer.
 */
export function neo4jProperties(
  columns: readonly PreparedColumn[],
  row: readonly unknown[],
): Record<string, unknown> {
  const properties: Record<string, unknown> = {};
  columns.forEach((column, index) => {
    const value = row[index];
    if (value === null || value === undefined) {
      return;
    }
    properties[column.name] = propertyValue(column, value);
  });
  return properties;
}

function propertyValue(column: PreparedColumn, value: unknown): unknown {
  if (column.type === "integer" && typeof value === "number") {
    return neo4j.int(value);
  }
  if (column.type === "json") {
    return JSON.stringify(value);
  }
  if (column.type === "decimal") {
    return String(value);
  }
  return value;
}

export function openNeo4jExporter(config: Neo4jConnectionConfig): DatasetExporter {
  const target = resolveNeo4jTarget(config);
  const driver = createNeo4jDriver(target);
  const secrets = [config.password, config.connectionString, target.password].filter(
    (value): value is string => typeof value === "string" && value.length >= 4,
  );
  return {
    kind: "neo4j",
    exportDataset: (request, options) =>
      exportNodes(driver, target.database, request, options ?? {}, secrets),
    close: () => driver.close(),
  };
}

async function exportNodes(
  driver: Driver,
  database: string,
  request: ExportRequest,
  options: ExportOptions,
  secrets: readonly string[],
): Promise<ExportResult> {
  const prepared = prepareDataset(request.dataset);
  const label = assertNeo4jExportTarget(request.target);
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
  const session = driver.session({ database });
  try {
    let exists = false;
    try {
      const found = await session.run(labelExistsCypher(label));
      exists = found.records.length > 0;
    } catch (cause) {
      throw asExportError(cause, secrets);
    }
    if (request.mode === "create" && exists) {
      throw new ExportConflictError("The label already exists. Choose append or replace.");
    }
    if (request.mode === "replace" && exists && !request.confirmReplace) {
      throw new ExportConfirmationError();
    }
    if (request.mode === "append" && exists) {
      const mismatch = await labelMismatch(session, label, prepared, secrets);
      if (mismatch) {
        throw new ExportSchemaError(mismatch);
      }
    }

    const replacing = request.mode === "replace" && exists;
    const appending = request.mode === "append" && exists;
    report(
      "prepare",
      0,
      appending ? "Dash appends the nodes." : replacing ? "Dash replaces the nodes." : "Dash creates the nodes.",
    );
    if (replacing) {
      const temp = `z${randomBytes(4).toString("hex")}`;
      let batches = 0;
      try {
        batches = await writeLabel(session, temp, prepared, options, report);
      } catch (cause) {
        await session.run(deleteLabelCypher(temp)).catch(() => undefined);
        if (isExportError(cause)) {
          throw cause;
        }
        throw asExportError(cause, secrets);
      }
      try {
        await session.executeWrite(async (tx) => {
          await tx.run(deleteLabelCypher(label));
          await tx.run(relabelCypher(temp, label));
        });
      } catch (cause) {
        await session.run(deleteLabelCypher(temp)).catch(() => undefined);
        if (isExportError(cause)) {
          throw cause;
        }
        throw new ExportFailedError(
          `Dash saved the new rows in ${temp}. The label ${label} was not changed. ${asExportError(cause, secrets).message}`,
        );
      }
      report("done", prepared.rows.length, `Dash wrote ${prepared.rows.length} rows.`);
      return done(targetLabel(request.target), request.mode, prepared.rows.length, batches, true, true);
    }

    try {
      const batches = await writeLabel(session, label, prepared, options, report);
      report("done", prepared.rows.length, `Dash wrote ${prepared.rows.length} rows.`);
      return done(targetLabel(request.target), request.mode, prepared.rows.length, batches, !appending, false);
    } catch (cause) {
      if (isExportError(cause)) {
        throw cause;
      }
      throw asExportError(cause, secrets);
    }
  } finally {
    await session.close();
  }
}

async function labelMismatch(
  session: Session,
  label: string,
  prepared: PreparedDataset,
  secrets: readonly string[],
): Promise<string | null> {
  try {
    const result = await session.run(labelKeysCypher(label));
    const names = result.records.map((record) => String(record.get("name")));
    const actual = names.map((name) => {
      const expected = prepared.columns.find((column) => column.name === name);
      return {
        name,
        type: expected?.type ?? null,
        nullable: expected?.nullable ?? true,
      };
    });
    return columnMismatch(prepared.columns, actual);
  } catch (cause) {
    throw asExportError(cause, secrets);
  }
}

async function writeLabel(
  session: Session,
  label: string,
  prepared: PreparedDataset,
  options: ExportOptions,
  report: (phase: "inspect" | "prepare" | "write" | "done", rowsWritten: number, message: string) => void,
): Promise<number> {
  const sizes = batchSizes(prepared.rows.length, 1, {
    maxParameters: 100_000,
    maxRows: normalizeBatchRows(options.batchRows),
  });
  if (sizes.length === 0) {
    return 0;
  }
  const cypher = createNodesCypher(label);
  await session.executeWrite(async (tx) => {
    let written = 0;
    for (const size of sizes) {
      throwIfAborted(options.signal);
      const slice = prepared.rows.slice(written, written + size);
      const rows = slice.map((row) => neo4jProperties(prepared.columns, row));
      await tx.run(cypher, { rows });
      written += size;
      report("write", written, `Dash wrote ${written} of ${prepared.rows.length} rows.`);
    }
  });
  return sizes.length;
}

function normalizeBatchRows(value: number | undefined): number {
  if (value === undefined || !Number.isInteger(value) || value < 1) {
    return DEFAULT_BATCH_ROWS;
  }
  return Math.min(value, MAX_BATCH_ROWS);
}

function done(
  target: string,
  mode: ExportRequest["mode"],
  rowsWritten: number,
  batches: number,
  created: boolean,
  replaced: boolean,
): ExportResult {
  return { provider: "neo4j", mode, target, rowsWritten, batches, created, replaced };
}
