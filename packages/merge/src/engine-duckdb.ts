import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MergeExecutionError } from "./errors.ts";
import type { EngineColumn, EngineJoinRequest, EngineTable, EngineUnionRequest, MergeEngine } from "./engine.ts";
import { projectJoinRow, projectUnionItems, scanJoin } from "./engine-memory.ts";
import type { ResolvedMergeOptions } from "./source-read.ts";

interface DuckAppender {
  appendBigInt(value: bigint): void;
  appendDouble(value: number): void;
  appendBoolean(value: boolean): void;
  appendVarchar(value: string): void;
  appendNull(): void;
  appendTimestampMilliseconds(value: { millis: bigint }): void;
  endRow(): void;
  closeSync(): void;
}

interface DuckReader {
  getRowsJson(): unknown[][];
  closeSync(): void;
}

interface DuckConnection {
  run(sql: string): Promise<unknown>;
  runAndReadAll(sql: string): Promise<DuckReader>;
  createAppender(table: string): Promise<DuckAppender>;
  closeSync(): void;
}

interface DuckModule {
  DuckDBInstance: {
    create(path?: string, options?: Record<string, string>): Promise<{ connect(): Promise<DuckConnection>; closeSync(): void }>;
  };
  timestampMillisValue(millis: bigint): { millis: bigint };
}

type SqlType = "DOUBLE" | "BOOLEAN" | "TIMESTAMP" | "VARCHAR";

function quoteIdent(name: string): string {
  return `"${name.replaceAll('"', '""')}"`;
}

function cellText(value: unknown): string {
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "bigint" || typeof value === "boolean") return String(value);
  if (value instanceof Date) return value.toISOString();
  try {
    return JSON.stringify(value) ?? "";
  } catch {
    return "";
  }
}

function sqlTypeFor(column: EngineColumn, rows: readonly Record<string, unknown>[]): SqlType {
  if (column.family === "boolean") return "BOOLEAN";
  if (column.family === "date") return "TIMESTAMP";
  if (column.family === "number") {
    const textual = rows.some((row) => {
      const value = Object.hasOwn(row, column.name) ? row[column.name] : undefined;
      return typeof value === "string" || typeof value === "bigint";
    });
    return textual ? "VARCHAR" : "DOUBLE";
  }
  return "VARCHAR";
}

function appendCell(
  appender: DuckAppender,
  value: unknown,
  sqlType: SqlType,
  timestamp: DuckModule["timestampMillisValue"],
): void {
  if (value === null || value === undefined) {
    appender.appendNull();
    return;
  }
  if (sqlType === "DOUBLE" && typeof value === "number" && Number.isFinite(value)) {
    appender.appendDouble(value);
    return;
  }
  if (sqlType === "BOOLEAN" && typeof value === "boolean") {
    appender.appendBoolean(value);
    return;
  }
  if (sqlType === "TIMESTAMP") {
    const date = value instanceof Date ? value : typeof value === "string" || typeof value === "number" ? new Date(value) : null;
    if (date && !Number.isNaN(date.getTime())) {
      appender.appendTimestampMilliseconds(timestamp(BigInt(date.getTime())));
      return;
    }
    appender.appendNull();
    return;
  }
  appender.appendVarchar(cellText(value));
}

async function loadTable(
  connection: DuckConnection,
  name: string,
  table: EngineTable,
  keys: readonly (string | null)[],
  seqs: readonly number[] | undefined,
  timestamp: DuckModule["timestampMillisValue"],
): Promise<void> {
  const seen = new Set<string>();
  const typed = table.columns
    .filter((column) => {
      if (seen.has(column.name)) return false;
      seen.add(column.name);
      return true;
    })
    .map((column) => ({ column, sql: sqlTypeFor(column, table.rows) }));
  const defs = [
    `"$row" BIGINT NOT NULL`,
    ...(seqs ? [`"$seq" BIGINT NOT NULL`] : []),
    `"$key" VARCHAR`,
    ...typed.map((item) => `${quoteIdent(item.column.name)} ${item.sql}`),
  ];
  await connection.run(`CREATE TEMP TABLE ${name} (${defs.join(", ")})`);
  if (table.rows.length === 0) return;
  const appender = await connection.createAppender(name);
  try {
    table.rows.forEach((row, index) => {
      appender.appendBigInt(BigInt(index));
      if (seqs) appender.appendBigInt(BigInt(seqs[index] ?? index));
      const key = keys[index];
      if (key === null || key === undefined) appender.appendNull();
      else appender.appendVarchar(key);
      for (const item of typed) {
        const raw = Object.hasOwn(row, item.column.name) ? row[item.column.name] : null;
        appendCell(appender, raw === undefined ? null : raw, item.sql, timestamp);
      }
      appender.endRow();
    });
  } finally {
    appender.closeSync();
  }
}

function indexOrNull(value: unknown): number | null {
  if (value === null || value === undefined) return null;
  const parsed = typeof value === "number" ? value : Number(value);
  if (!Number.isInteger(parsed) || parsed < 0) return null;
  return parsed;
}

async function readPairs(connection: DuckConnection, sql: string): Promise<unknown[][]> {
  const reader = await connection.runAndReadAll(sql);
  try {
    return reader.getRowsJson();
  } finally {
    reader.closeSync();
  }
}

function limit(maxOutputRows: number): number {
  return maxOutputRows + 1;
}

async function runJoin(connection: DuckConnection, request: EngineJoinRequest, timestamp: DuckModule["timestampMillisValue"], names: string[]): Promise<Record<string, unknown>[]> {
  const scan = scanJoin(request);
  const leftName = `d${names.length + 1}`;
  const rightName = `d${names.length + 2}`;
  names.push(leftName, rightName);
  await loadTable(connection, leftName, request.left, scan.leftKeys, undefined, timestamp);
  await loadTable(connection, rightName, request.right, scan.rightKeys, undefined, timestamp);
  const kept = `${rightName}k`;
  names.push(kept);
  if (request.dedupe === "all") {
    await connection.run(`CREATE TEMP TABLE ${kept} AS SELECT * FROM ${rightName}`);
  } else {
    const order = request.dedupe === "last" ? "DESC" : "ASC";
    await connection.run(
      `CREATE TEMP TABLE ${kept} AS SELECT * EXCLUDE ("$pick") FROM (` +
        `SELECT *, CASE WHEN "$key" IS NULL THEN 1 ELSE row_number() OVER (PARTITION BY "$key" ORDER BY "$row" ${order}) END AS "$pick" ` +
        `FROM ${rightName}) picked WHERE "$key" IS NULL OR "$pick" = 1`,
    );
  }
  const whereInner = request.joinType === "inner" ? `WHERE r."$row" IS NOT NULL` : "";
  const full =
    request.joinType === "full"
      ? ` UNION ALL SELECT CAST(CASE WHEN r."$key" IS NULL THEN 2 ELSE 1 END AS INTEGER), CAST(NULL AS BIGINT), r."$row" FROM ${kept} r ` +
        `WHERE r."$key" IS NULL OR NOT EXISTS (SELECT 1 FROM ${leftName} l WHERE l."$key" IS NOT NULL AND l."$key" = r."$key")`
      : "";
  const pairs = await readPairs(
    connection,
    `SELECT "$part", "$left", "$right" FROM (` +
      `SELECT CAST(0 AS INTEGER) AS "$part", l."$row" AS "$left", r."$row" AS "$right" FROM ${leftName} l ` +
      `LEFT JOIN ${kept} r ON l."$key" IS NOT NULL AND l."$key" = r."$key" ${whereInner}${full}` +
      `) pairs ORDER BY "$part", "$left" NULLS LAST, "$right" NULLS LAST LIMIT ${limit(request.maxOutputRows)}`,
  );
  if (pairs.length > request.maxOutputRows) {
    throw new MergeExecutionError(`The merge returned more than ${request.maxOutputRows} rows.`);
  }
  const rows = pairs.map((pair) => {
    const leftIndex = indexOrNull(pair[1]);
    const rightIndex = indexOrNull(pair[2]);
    const left = leftIndex === null ? null : request.left.rows[leftIndex] ?? null;
    const right = rightIndex === null ? null : request.right.rows[rightIndex] ?? null;
    return projectJoinRow(request, left, right);
  });
  return rows;
}

async function runUnion(
  connection: DuckConnection,
  request: EngineUnionRequest,
  timestamp: DuckModule["timestampMillisValue"],
  names: string[],
): Promise<{ rows: Record<string, unknown>[]; droppedRows: number }> {
  const projected = projectUnionItems(request);
  let cursor = 0;
  const tables: string[] = [];
  for (const input of request.inputs) {
    const slice = projected.items.slice(cursor, cursor + input.table.rows.length);
    cursor += input.table.rows.length;
    const name = `d${names.length + 1}`;
    names.push(name);
    tables.push(name);
    await loadTable(
      connection,
      name,
      input.table,
      slice.map((item) => item.key),
      slice.map((item) => item.seq),
      timestamp,
    );
  }
  const stack = `d${names.length + 1}s`;
  names.push(stack);
  const stacked = tables.map((name) => `SELECT "$seq", "$key" FROM ${name}`).join(" UNION ALL ");
  await connection.run(`CREATE TEMP TABLE ${stack} AS ${stacked}`);
  const window =
    request.dedupe === "all"
      ? `SELECT "$seq" FROM ${stack} ORDER BY "$seq" LIMIT ${limit(request.maxOutputRows)}`
      : `SELECT "$seq" FROM (SELECT "$seq", row_number() OVER (PARTITION BY "$key" ORDER BY "$seq" ${request.dedupe === "last" ? "DESC" : "ASC"}) AS "$pick" FROM ${stack}) picked WHERE "$pick" = 1 ORDER BY "$seq" LIMIT ${limit(request.maxOutputRows)}`;
  const selected = await readPairs(connection, window);
  if (selected.length > request.maxOutputRows) {
    throw new MergeExecutionError(`The merge returned more than ${request.maxOutputRows} rows.`);
  }
  const rows = selected.map((pair) => {
    const seq = indexOrNull(pair[0]);
    return seq === null ? {} : projected.items[seq]?.row ?? {};
  });
  return { rows, droppedRows: request.dedupe === "all" ? 0 : projected.items.length - rows.length };
}

async function dropTables(connection: DuckConnection, names: string[]): Promise<void> {
  for (const name of names) {
    await connection.run(`DROP TABLE IF EXISTS ${name}`);
  }
  names.length = 0;
}

/**
 * Open an in-process DuckDB database.
 * Return undefined when the native module cannot load.
 * The caller then uses the in-memory engine.
 */
export async function createDuckDbEngine(options: ResolvedMergeOptions): Promise<MergeEngine | undefined> {
  let directory: string | undefined;
  const removeDirectory = options.duckdbTempDirectory === undefined;
  try {
    const duck = (await import("@duckdb/node-api")) as DuckModule;
    directory = options.duckdbTempDirectory ?? (await mkdtemp(join(tmpdir(), "dash-merge-")));
    if (options.duckdbTempDirectory) await mkdir(options.duckdbTempDirectory, { recursive: true });
    const instance = await duck.DuckDBInstance.create(":memory:", {
      threads: "1",
      memory_limit: options.duckdbMemoryLimit,
      temp_directory: directory,
      max_temp_directory_size: options.duckdbMaxTempDirectorySize,
      enable_external_access: "false",
      autoinstall_known_extensions: "false",
      autoload_known_extensions: "false",
    });
    const connection = await instance.connect();
    const names: string[] = [];
    return {
      name: "duckdb",
      async join(request) {
        try {
          const scan = scanJoin(request);
          const rows = await runJoin(connection, request, duck.timestampMillisValue, names);
          return { rows, quality: scan.finish(rows.length) };
        } finally {
          await dropTables(connection, names);
        }
      },
      async union(request) {
        try {
          const projected = projectUnionItems(request);
          const stacked = await runUnion(connection, request, duck.timestampMillisValue, names);
          return {
            rows: stacked.rows,
            union: {
              inputs: projected.inputRows,
              outputRows: stacked.rows.length,
              droppedRows: stacked.droppedRows,
            },
          };
        } finally {
          await dropTables(connection, names);
        }
      },
      async close() {
        try {
          connection.closeSync();
        } catch {
          // The connection can already be closed.
        }
        try {
          instance.closeSync();
        } catch {
          // The instance can already be closed.
        }
        if (removeDirectory && directory) {
          await rm(directory, { recursive: true, force: true });
        }
      },
    };
  } catch {
    if (removeDirectory && directory) {
      await rm(directory, { recursive: true, force: true });
    }
    return undefined;
  }
}
