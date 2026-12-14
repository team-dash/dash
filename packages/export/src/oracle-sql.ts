import { assertIdentifier, type ExportValueType } from "@dash/core";
import type { SqlDialect, SqlStatement } from "./dialect.ts";
import { ExportSchemaError } from "./errors.ts";
import type { PreparedColumn } from "./values.ts";

/** Format for TIMESTAMP WITH TIME ZONE. The value is a bind, so the colons are not bind names. */
export const ORACLE_TIMESTAMP_FORMAT = 'YYYY-MM-DD"T"HH24:MI:SS.FF3"Z"';

/** A string longer than this uses a CLOB bind. A shorter string is VARCHAR2. */
const VARCHAR_BIND_MAX = 32_000;

/** Mark a long string so the driver sends a CLOB bind. */
export function asOracleClob(text: string): string | { clob: string } {
  return text.length > VARCHAR_BIND_MAX ? { clob: text } : text;
}

export function isOracleClob(value: unknown): value is { clob: string } {
  if (typeof value !== "object" || value === null || !("clob" in value)) {
    return false;
  }
  return typeof value.clob === "string" && Object.keys(value).length === 1;
}

const oracleTypes: Record<ExportValueType, string> = {
  string: "CLOB",
  integer: "NUMBER(38, 0)",
  decimal: "NUMBER",
  boolean: "BOOLEAN",
  date: "DATE",
  timestamp: "TIMESTAMP WITH TIME ZONE",
  json: "CLOB",
};

function quoteOracle(name: string): string {
  assertIdentifier(name, "name");
  return `"${name.toUpperCase()}"`;
}

function folded(value: string | undefined): string | null {
  return value ? value.toUpperCase() : null;
}

function oracleExists(namespace: string | undefined, table: string): SqlStatement {
  return {
    text: `SELECT 1 AS present FROM all_tables WHERE owner = COALESCE(:p0, SYS_CONTEXT('USERENV', 'CURRENT_SCHEMA')) AND table_name = :p1 FETCH FIRST 1 ROW ONLY`,
    values: [folded(namespace), folded(table)],
  };
}

function oracleColumns(namespace: string | undefined, table: string): SqlStatement {
  return {
    text: `SELECT c.column_name, CASE WHEN c.data_type = 'NUMBER' AND c.data_scale = 0 THEN 'number(' || c.data_precision || ',0)' WHEN c.data_type = 'NUMBER' THEN 'number' ELSE LOWER(c.data_type) END AS data_type, CASE WHEN c.data_type = 'NUMBER' AND c.data_scale = 0 THEN 'number(' || c.data_precision || ',0)' WHEN c.data_type = 'NUMBER' THEN 'number' ELSE LOWER(c.data_type) END AS column_type, CASE WHEN c.nullable = 'Y' THEN 'YES' ELSE 'NO' END AS is_nullable, (SELECT m.comments FROM all_col_comments m WHERE m.owner = c.owner AND m.table_name = c.table_name AND m.column_name = c.column_name) AS column_comment FROM all_tab_columns c WHERE c.owner = COALESCE(:p0, SYS_CONTEXT('USERENV', 'CURRENT_SCHEMA')) AND c.table_name = :p1 ORDER BY c.column_id`,
    values: [folded(namespace), folded(table)],
  };
}

function bind(values: unknown[], value: unknown): string {
  const name = `:p${values.length}`;
  values.push(value);
  return name;
}

function nullSql(type: PreparedColumn["type"]): string {
  switch (type) {
    case "string":
    case "json":
      // Oracle rejects CAST(NULL AS CLOB). A varchar null converts to CLOB.
      return "CAST(NULL AS VARCHAR2(4000))";
    case "integer":
    case "decimal":
      return "CAST(NULL AS NUMBER)";
    case "boolean":
      return "CAST(NULL AS BOOLEAN)";
    case "date":
      return "CAST(NULL AS DATE)";
    case "timestamp":
      return "CAST(NULL AS TIMESTAMP WITH TIME ZONE)";
  }
}

function cellSql(column: PreparedColumn, value: unknown, values: unknown[]): string {
  if (value === null || value === undefined) {
    return nullSql(column.type);
  }
  if (column.type === "string" && value === "") {
    throw new ExportSchemaError(
      `Column ${column.name} is an empty string. Oracle stores that value as null.`,
    );
  }
  if (column.type === "date") {
    return `TO_DATE(${bind(values, value)}, 'YYYY-MM-DD')`;
  }
  if (column.type === "timestamp") {
    return `TO_TIMESTAMP_TZ(${bind(values, value)}, ${bind(values, ORACLE_TIMESTAMP_FORMAT)})`;
  }
  if (column.type === "json") {
    return `TO_CLOB(${bind(values, asOracleClob(JSON.stringify(value)))})`;
  }
  if (column.type === "string") {
    return `TO_CLOB(${bind(values, asOracleClob(String(value)))})`;
  }
  if (column.type === "integer" || column.type === "decimal") {
    return `CAST(${bind(values, column.type === "decimal" ? String(value) : value)} AS NUMBER)`;
  }
  return bind(values, value);
}

/** One INSERT for the batch. Oracle has no multi-row VALUES list. */
export function oracleInsert(
  qualified: string,
  columns: readonly PreparedColumn[],
  rows: readonly (readonly unknown[])[],
): SqlStatement {
  const values: unknown[] = [];
  const names = columns.map((column) => quoteOracle(column.name)).join(", ");
  const selects = rows.map((row) => {
    const fields = columns.map((column, index) => cellSql(column, row[index], values));
    return `SELECT ${fields.join(", ")} FROM dual`;
  });
  return {
    text: `INSERT INTO ${qualified} (${names}) ${selects.join(" UNION ALL ")}`,
    values,
  };
}

export const oracleDialect: SqlDialect = {
  kind: "oracle",
  maxParameters: 60_000,
  markJson: true,
  explicitTransaction: false,
  foldNames: "upper",
  quote: quoteOracle,
  placeholder: (index) => `:p${index - 1}`,
  storageType: (type) => oracleTypes[type],
  exists: oracleExists,
  columns: oracleColumns,
  rename: (fromQualified, _toQualified, toTable) =>
    `ALTER TABLE ${fromQualified} RENAME TO ${quoteOracle(toTable)}`,
  timestamp: (iso) => iso,
  insert: oracleInsert,
  drop: (qualified) => `DROP TABLE IF EXISTS ${qualified} PURGE`,
};
