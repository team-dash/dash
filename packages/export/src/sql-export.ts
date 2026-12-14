import { randomBytes } from "node:crypto";
import type { ExportMode, ExportProgress, ExportResult, ExportTarget } from "@dash/core";
import { QueryValidationError } from "@dash/core";
import {
  commentSql,
  createTableSql,
  qualify,
  type SqlDialect,
} from "./dialect.ts";
import {
  asExportError,
  ExportConflictError,
  ExportConfirmationError,
  ExportFailedError,
  ExportSchemaError,
  isExportError,
  throwIfAborted,
} from "./errors.ts";
import { targetLabel } from "./names.ts";
import {
  batchSizes,
  columnMismatch,
  prepareDataset,
  readDestinationType,
  type PreparedColumn,
  type PreparedDataset,
} from "./values.ts";

const DEFAULT_BATCH_ROWS = 500;
const MAX_BATCH_ROWS = 2_000;

export interface SqlBatch {
  query(text: string, values?: unknown[]): Promise<{ rows: Record<string, unknown>[] }>;
}

export interface SqlExportRequest {
  dataset: {
    columns: { name: string; type: string; nullable: boolean }[];
    rows: Record<string, unknown>[];
  };
  target: ExportTarget;
  mode: ExportMode;
  confirmReplace: boolean;
}

export interface SqlExportOptions {
  onProgress?: (progress: ExportProgress) => void;
  signal?: AbortSignal;
  batchRows?: number;
}

export async function runSqlExport(
  dialect: SqlDialect,
  sql: SqlBatch,
  request: SqlExportRequest,
  options: SqlExportOptions,
  secrets: readonly string[],
): Promise<ExportResult> {
  const prepared = prepareDataset(request.dataset);
  const label = targetLabel(request.target);
  const report = (phase: ExportProgress["phase"], rowsWritten: number, message: string) => {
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
    const probe = dialect.exists(request.target.namespace, request.target.name);
    const found = await sql.query(probe.text, probe.values);
    exists = found.rows.length > 0;
  } catch (cause) {
    throw asExportError(cause, secrets);
  }

  if (request.mode === "create" && exists) {
    throw new ExportConflictError("The table already exists. Choose append or replace.");
  }
  if (request.mode === "replace" && exists && !request.confirmReplace) {
    throw new ExportConfirmationError();
  }
  if (request.mode === "append" && exists) {
    const actual = await destinationColumns(dialect, sql, request.target, secrets);
    const expected =
      dialect.foldNames === "upper"
        ? prepared.columns.map((column) => ({ ...column, name: column.name.toUpperCase() }))
        : prepared.columns;
    const mismatch = columnMismatch(expected, actual);
    if (mismatch) {
      throw new ExportSchemaError(mismatch);
    }
  }

  const replacing = request.mode === "replace" && exists;
  const appending = request.mode === "append" && exists;
  const temp: ExportTarget | null = replacing
    ? { name: `z${randomBytes(4).toString("hex")}`, ...(request.target.namespace ? { namespace: request.target.namespace } : {}) }
    : null;
  const writeTarget = temp ?? request.target;
  const qualified = qualify(dialect, request.target.namespace, request.target.name);
  const writeQualified = qualify(dialect, writeTarget.namespace, writeTarget.name);

  report(
    "prepare",
    0,
    appending ? "Dash appends the rows." : replacing ? "Dash replaces the table." : "Dash creates the table.",
  );
  let created = false;
  let originalDropped = false;
  try {
    if (!appending) {
      if (
        request.target.namespace &&
        (dialect.kind === "postgres" || dialect.kind === "cockroachdb" || dialect.kind === "redshift")
      ) {
        await sql.query(`CREATE SCHEMA IF NOT EXISTS ${dialect.quote(request.target.namespace)}`);
      }
      await sql.query(createTableSql(dialect, writeQualified, prepared.columns));
      created = true;
      if (dialect.markJson) {
        for (const column of prepared.columns) {
          if (column.type === "json") {
            await sql.query(commentSql(dialect, writeQualified, column.name));
          }
        }
      }
    }
    const batches = await insertPrepared(dialect, sql, writeQualified, prepared, options, report);
    if (temp) {
      await sql.query(dropTable(dialect, qualified));
      originalDropped = true;
      await sql.query(dialect.rename(writeQualified, qualified, request.target.name));
    }
    report("done", prepared.rows.length, `Dash wrote ${prepared.rows.length} rows.`);
    return {
      provider: dialect.kind,
      mode: request.mode,
      target: label,
      rowsWritten: prepared.rows.length,
      batches,
      created: !appending,
      replaced: Boolean(temp),
    };
  } catch (cause) {
    if (created && !originalDropped) {
      await sql.query(dropTable(dialect, writeQualified)).catch(() => undefined);
    }
    if (originalDropped) {
      throw new ExportFailedError(
        `Dash saved the new rows in ${writeTarget.name}. The table ${request.target.name} was removed, and the rename failed.`,
      );
    }
    if (isExportError(cause) || cause instanceof QueryValidationError) {
      throw cause;
    }
    throw asExportError(cause, secrets);
  }
}

async function destinationColumns(
  dialect: SqlDialect,
  sql: SqlBatch,
  target: ExportTarget,
  secrets: readonly string[],
) {
  try {
    const query = dialect.columns(target.namespace, target.name);
    const result = await sql.query(query.text, query.values);
    return result.rows.map((row) => {
      const comment = cell(row, "column_comment");
      return {
        name: String(cell(row, "column_name") ?? ""),
        type: readDestinationType(
          String(cell(row, "data_type") ?? ""),
          String(cell(row, "column_type") ?? cell(row, "data_type") ?? ""),
          comment == null ? null : String(comment),
        ),
        nullable: String(cell(row, "is_nullable") ?? "").toUpperCase() === "YES",
      };
    });
  } catch (cause) {
    throw asExportError(cause, secrets);
  }
}

async function insertPrepared(
  dialect: SqlDialect,
  sql: SqlBatch,
  qualified: string,
  prepared: PreparedDataset,
  options: SqlExportOptions,
  report: (phase: ExportProgress["phase"], rowsWritten: number, message: string) => void,
): Promise<number> {
  const width = prepared.columns.length;
  const maxRows = normalizeBatchRows(options.batchRows);
  const sizes = batchSizes(prepared.rows.length, width, {
    maxParameters: dialect.maxParameters,
    maxRows,
  });
  if (sizes.length === 0) {
    return 0;
  }
  if (dialect.explicitTransaction) {
    await sql.query("BEGIN");
  }
  let written = 0;
  let offset = 0;
  try {
    for (const size of sizes) {
      throwIfAborted(options.signal);
      const slice = prepared.rows.slice(offset, offset + size);
      const statement = dialect.insert
        ? dialect.insert(qualified, prepared.columns, slice)
        : {
            text: insertSql(dialect, qualified, prepared.columns, slice),
            values: bindRows(dialect, prepared.columns, slice),
          };
      await sql.query(statement.text, statement.values);
      offset += size;
      written += size;
      report("write", written, `Dash wrote ${written} of ${prepared.rows.length} rows.`);
    }
    await sql.query("COMMIT");
    return sizes.length;
  } catch (cause) {
    await sql.query("ROLLBACK").catch(() => undefined);
    throw cause;
  }
}

function dropTable(dialect: SqlDialect, qualified: string): string {
  return dialect.drop ? dialect.drop(qualified) : `DROP TABLE IF EXISTS ${qualified}`;
}

function insertSql(
  dialect: SqlDialect,
  qualified: string,
  columns: readonly PreparedColumn[],
  rows: unknown[][],
): string {
  const names = columns.map((column) => dialect.quote(column.name)).join(", ");
  let index = 1;
  const tuples = rows.map((row) => {
    const slots = row.map(() => dialect.placeholder(index++));
    return `(${slots.join(", ")})`;
  });
  return `INSERT INTO ${qualified} (${names}) VALUES ${tuples.join(", ")}`;
}

function bindRows(dialect: SqlDialect, columns: readonly PreparedColumn[], rows: unknown[][]): unknown[] {
  const values: unknown[] = [];
  for (const row of rows) {
    row.forEach((value, columnIndex) => {
      const column = columns[columnIndex];
      if (!column || value === null) {
        values.push(null);
        return;
      }
      if (column.type === "json") {
        values.push(JSON.stringify(value));
        return;
      }
      if (column.type === "timestamp") {
        values.push(dialect.timestamp(String(value)));
        return;
      }
      if (column.type === "decimal") {
        values.push(String(value));
        return;
      }
      values.push(value);
    });
  }
  return values;
}

function normalizeBatchRows(value: number | undefined): number {
  if (value === undefined || !Number.isInteger(value) || value < 1) {
    return DEFAULT_BATCH_ROWS;
  }
  return Math.min(value, MAX_BATCH_ROWS);
}

function cell(row: Record<string, unknown>, name: string): unknown {
  if (name in row) {
    return row[name];
  }
  const upper = name.toUpperCase();
  if (upper in row) {
    return row[upper];
  }
  return undefined;
}
