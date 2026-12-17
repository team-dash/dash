import {
  MAX_MERGED_DATASET_COLUMNS,
  MAX_MERGED_DATASET_ROWS,
  type ExportValueType,
  type MergeOutputColumn,
} from "@dash/core";
import { assertIdentifier } from "@dash/core";
import type { MergeResult } from "@dash/merge";
import { ExportSchemaError } from "./errors.ts";

const MAX_TEXT = 1_000_000;

const TYPE_ALIASES: Record<string, ExportValueType> = {
  string: "string",
  text: "string",
  varchar: "string",
  char: "string",
  character: "string",
  "character varying": "string",
  integer: "integer",
  int: "integer",
  int2: "integer",
  int4: "integer",
  int8: "integer",
  int64: "integer",
  bigint: "integer",
  smallint: "integer",
  tinyint: "integer",
  decimal: "decimal",
  numeric: "decimal",
  float: "decimal",
  float4: "decimal",
  float8: "decimal",
  float64: "decimal",
  double: "decimal",
  "double precision": "decimal",
  real: "decimal",
  /** Merge output uses `number` for every numeric family. */
  number: "decimal",
  boolean: "boolean",
  bool: "boolean",
  date: "date",
  timestamp: "timestamp",
  timestamptz: "timestamp",
  datetime: "timestamp",
  "timestamp with time zone": "timestamp",
  "timestamp without time zone": "timestamp",
  json: "json",
  jsonb: "json",
};

export interface PreparedColumn {
  name: string;
  type: ExportValueType;
  nullable: boolean;
}

export interface PreparedDataset {
  columns: PreparedColumn[];
  /** Cell values in column order. One entry per row. */
  rows: unknown[][];
}

export interface DestinationColumn {
  name: string;
  type: ExportValueType | null;
  nullable: boolean;
}

/** Map a source type name to a canonical export type. */
function exportType(name: string): ExportValueType | undefined {
  if (!Object.hasOwn(TYPE_ALIASES, name)) {
    return undefined;
  }
  return TYPE_ALIASES[name];
}

export function canonicalType(type: string): ExportValueType {
  const normalized = type.trim().toLowerCase().replace(/\s+/g, " ");
  const direct = exportType(normalized);
  if (direct) {
    return direct;
  }
  const bare = normalized.replace(/\([^)]*\)$/, "").trim();
  const aliased = exportType(bare);
  if (aliased) {
    return aliased;
  }
  throw new ExportSchemaError(`Dash cannot map the column type ${type}.`);
}

/**
 * Map a destination type name. A `dash:json` comment marks a text column that stores JSON.
 * `tinyint(1)` is a boolean on MySQL and MariaDB.
 * Oracle `NUMBER` scale 0 is an integer. `CLOB` is text unless the comment marks JSON.
 */
export function readDestinationType(
  dataType: string,
  columnType: string,
  comment: string | null,
): ExportValueType | null {
  const note = comment?.trim() ?? null;
  if (note === "dash:json") {
    return "json";
  }
  const data = dataType.trim().toLowerCase();
  const full = columnType.trim().toLowerCase();
  if (data === "tinyint" && full.startsWith("tinyint(1)")) {
    return "boolean";
  }
  if (data === "number" || data.startsWith("number(")) {
    if (/^number\(\d+,\s*0\)$/.test(full) || /^number\(\d+,\s*0\)$/.test(data)) {
      return "integer";
    }
    return "decimal";
  }
  if (data === "varchar2" || data === "clob" || data === "nclob" || data === "char" || data === "nchar") {
    return "string";
  }
  if (data.startsWith("timestamp")) {
    return "timestamp";
  }
  try {
    return canonicalType(data);
  } catch {
    return null;
  }
}

export function columnMismatch(
  expected: readonly PreparedColumn[],
  actual: readonly DestinationColumn[],
  options?: { stringAcceptsJson?: boolean },
): string | null {
  if (actual.length !== expected.length) {
    return "The destination does not have the same columns as the dataset.";
  }
  const byName = new Map(actual.map((column) => [column.name, column]));
  for (const column of expected) {
    const found = byName.get(column.name);
    if (!found) {
      return `The destination has no column ${column.name}.`;
    }
    const compatible =
      found.type === column.type ||
      (options?.stringAcceptsJson === true && column.type === "json" && found.type === "string");
    if (!compatible) {
      return `Column ${column.name} is ${column.type} in the dataset and ${found.type ?? "unknown"} in the destination.`;
    }
    if (column.nullable && !found.nullable) {
      return `Column ${column.name} accepts null, but the destination does not.`;
    }
  }
  return null;
}

/** Split rows so one insert stays inside the parameter limit. */
export function batchSizes(
  rowCount: number,
  width: number,
  limits: { maxParameters: number; maxRows: number },
): number[] {
  if (rowCount <= 0) {
    return [];
  }
  const byParams = Math.max(1, Math.floor(limits.maxParameters / Math.max(width, 1)));
  const size = Math.max(1, Math.min(limits.maxRows, byParams));
  const sizes: number[] = [];
  let left = rowCount;
  while (left > 0) {
    const take = Math.min(size, left);
    sizes.push(take);
    left -= take;
  }
  return sizes;
}

export function prepareDataset(input: {
  columns: MergeOutputColumn[];
  rows: Record<string, unknown>[];
}): PreparedDataset {
  if (input.columns.length === 0) {
    throw new ExportSchemaError("The dataset has no columns.");
  }
  if (input.columns.length > MAX_MERGED_DATASET_COLUMNS) {
    throw new ExportSchemaError("The dataset has too many columns.");
  }
  if (input.rows.length > MAX_MERGED_DATASET_ROWS) {
    throw new ExportSchemaError("The dataset has too many rows.");
  }
  const seen = new Set<string>();
  const columns: PreparedColumn[] = input.columns.map((column) => {
    const name = assertIdentifier(column.name, "column");
    if (seen.has(name)) {
      throw new ExportSchemaError(`Column ${name} is duplicated.`);
    }
    seen.add(name);
    const type = canonicalType(column.type);
    return {
      name,
      type: type === "date" && columnHasTime(name, input.rows) ? "timestamp" : type,
      nullable: column.nullable,
    };
  });
  const rows = input.rows.map((row, rowIndex) =>
    columns.map((column) => coerceValue(column, row[column.name], rowIndex)),
  );
  return { columns, rows };
}

/**
 * A merge `date` column can hold a calendar date or a UTC timestamp.
 * A time component needs a timestamp column.
 */
function columnHasTime(name: string, rows: readonly Record<string, unknown>[]): boolean {
  for (const row of rows) {
    const raw = row[name];
    if (raw === null || raw === undefined) {
      continue;
    }
    if (raw instanceof Date) {
      return !raw.toISOString().endsWith("T00:00:00.000Z");
    }
    if (typeof raw === "string" && /^\d{4}-\d{2}-\d{2}$/.test(raw)) {
      continue;
    }
    if (typeof raw === "string" && !Number.isNaN(Date.parse(raw))) {
      return true;
    }
  }
  return false;
}

/**
 * Build an export dataset from `executeMerge`.
 * Pass the schema and the rows. Collect a stream before you call this.
 */
export function datasetFromMerge(
  name: string,
  result: Pick<MergeResult, "schema" | "rows">,
): { name: string; columns: MergeOutputColumn[]; rows: Record<string, unknown>[] } {
  return {
    name,
    columns: result.schema.map((column) => ({
      name: column.name,
      type: column.type,
      nullable: column.nullable,
    })),
    rows: result.rows,
  };
}

export function coerceValue(column: PreparedColumn, raw: unknown, rowIndex: number): unknown {
  if (raw === null || raw === undefined) {
    if (!column.nullable) {
      throw new ExportSchemaError(`Column ${column.name} in row ${rowIndex + 1} cannot be null.`);
    }
    return null;
  }
  switch (column.type) {
    case "string":
      return asText(column.name, raw);
    case "integer":
      return asInteger(column.name, raw);
    case "decimal":
      return asDecimal(column.name, raw);
    case "boolean":
      return asBoolean(column.name, raw);
    case "date":
      return asDate(column.name, raw);
    case "timestamp":
      return asTimestamp(column.name, raw);
    case "json":
      return asJson(column.name, raw);
  }
}

function asText(column: string, raw: unknown): string {
  if (typeof raw === "string" || typeof raw === "number" || typeof raw === "boolean") {
    const text = String(raw);
    if (text.length > MAX_TEXT) {
      throw new ExportSchemaError(`Column ${column} is too long.`);
    }
    return text;
  }
  throw new ExportSchemaError(`Column ${column} is not text.`);
}

function asInteger(column: string, raw: unknown): number | string {
  if (typeof raw === "number" && Number.isInteger(raw)) {
    return raw;
  }
  if (typeof raw === "string" && /^-?\d+$/.test(raw)) {
    const value = Number(raw);
    return Number.isSafeInteger(value) ? value : raw;
  }
  throw new ExportSchemaError(`Column ${column} is not an integer.`);
}

function asDecimal(column: string, raw: unknown): number | string {
  if (typeof raw === "number" && Number.isFinite(raw)) {
    return raw;
  }
  if (typeof raw === "string" && /^-?(?:\d+\.\d+|\d+)$/.test(raw)) {
    return raw;
  }
  throw new ExportSchemaError(`Column ${column} is not a decimal.`);
}

function asBoolean(column: string, raw: unknown): boolean {
  if (typeof raw === "boolean") {
    return raw;
  }
  if (raw === 0 || raw === 1) {
    return raw === 1;
  }
  if (raw === "true" || raw === "false") {
    return raw === "true";
  }
  throw new ExportSchemaError(`Column ${column} is not a boolean.`);
}

function asDate(column: string, raw: unknown): string {
  if (raw instanceof Date && !Number.isNaN(raw.getTime())) {
    return raw.toISOString().slice(0, 10);
  }
  if (typeof raw === "string" && /^\d{4}-\d{2}-\d{2}$/.test(raw)) {
    return raw;
  }
  throw new ExportSchemaError(`Column ${column} is not a date.`);
}

function asTimestamp(column: string, raw: unknown): string {
  if (raw instanceof Date && !Number.isNaN(raw.getTime())) {
    return raw.toISOString();
  }
  if (typeof raw === "string" && !Number.isNaN(Date.parse(raw))) {
    return new Date(raw).toISOString();
  }
  throw new ExportSchemaError(`Column ${column} is not a timestamp.`);
}

function asJson(column: string, raw: unknown): unknown {
  if (typeof raw === "string") {
    if (raw.length > MAX_TEXT) {
      throw new ExportSchemaError(`Column ${column} is too long.`);
    }
    try {
      return JSON.parse(raw) as unknown;
    } catch {
      return raw;
    }
  }
  const encoded = JSON.stringify(raw);
  if (encoded === undefined || encoded.length > MAX_TEXT) {
    throw new ExportSchemaError(`Column ${column} is not JSON.`);
  }
  return raw;
}
