import type { DataSourceKind, ExportValueType } from "@dash/core";
import { assertIdentifier } from "@dash/core";
import type { PreparedColumn } from "./values.ts";

export interface SqlStatement {
  text: string;
  values: unknown[];
}

export interface SqlDialect {
  readonly kind: DataSourceKind;
  readonly maxParameters: number;
  /** True when a JSON value is stored in a text column and marked with a comment. */
  readonly markJson: boolean;
  /** False when the engine starts a transaction on the first change. */
  readonly explicitTransaction: boolean;
  /** `upper` stores an unquoted name in uppercase. Oracle does this. */
  readonly foldNames: "none" | "upper";
  quote(name: string): string;
  placeholder(index: number): string;
  storageType(type: ExportValueType): string;
  exists(namespace: string | undefined, table: string): SqlStatement;
  columns(namespace: string | undefined, table: string): SqlStatement;
  rename(fromQualified: string, toQualified: string, toTable: string): string;
  /** Bind a timestamp. MySQL datetime does not accept a trailing Z. */
  timestamp(iso: string): string;
  /** One insert for the batch. The default builds a multi-row VALUES list. */
  insert?(
    qualified: string,
    columns: readonly PreparedColumn[],
    rows: readonly (readonly unknown[])[],
  ): SqlStatement;
  /** Drop one table. The default is DROP TABLE IF EXISTS. */
  drop?(qualified: string): string;
}

export function qualify(dialect: SqlDialect, namespace: string | undefined, table: string): string {
  const name = dialect.quote(assertIdentifier(table, "table"));
  if (!namespace) {
    return name;
  }
  return `${dialect.quote(assertIdentifier(namespace, "schema"))}.${name}`;
}

export function createTableSql(dialect: SqlDialect, qualified: string, columns: readonly PreparedColumn[]): string {
  const fields = columns.map((column) => {
    const sqlType = dialect.storageType(column.type);
    const nullSql = column.nullable ? "" : " NOT NULL";
    const comment =
      dialect.kind === "mysql" || dialect.kind === "mariadb"
        ? column.type === "json"
          ? " COMMENT 'dash:json'"
          : ""
        : "";
    return `${dialect.quote(column.name)} ${sqlType}${nullSql}${comment}`;
  });
  return `CREATE TABLE ${qualified} (${fields.join(", ")})`;
}

export function commentSql(dialect: SqlDialect, qualified: string, column: string): string {
  return `COMMENT ON COLUMN ${qualified}.${dialect.quote(column)} IS 'dash:json'`;
}

function quotePg(name: string): string {
  assertIdentifier(name, "name");
  return `"${name}"`;
}

function quoteMysql(name: string): string {
  assertIdentifier(name, "name");
  return `\`${name}\``;
}

const postgresTypes: Record<ExportValueType, string> = {
  string: "text",
  integer: "bigint",
  decimal: "numeric",
  boolean: "boolean",
  date: "date",
  timestamp: "timestamptz",
  json: "jsonb",
};

const mysqlTypes: Record<ExportValueType, string> = {
  string: "text",
  integer: "bigint",
  decimal: "decimal(38, 9)",
  boolean: "boolean",
  date: "date",
  timestamp: "datetime(6)",
  json: "json",
};

const redshiftTypes: Record<ExportValueType, string> = {
  string: "varchar(65535)",
  integer: "bigint",
  decimal: "decimal(38, 9)",
  boolean: "boolean",
  date: "date",
  timestamp: "timestamptz",
  json: "varchar(65535)",
};

function pgExists(namespace: string | undefined, table: string): SqlStatement {
  return {
    text: `SELECT 1 AS present FROM information_schema.tables WHERE table_schema = COALESCE($1, current_schema()) AND table_name = $2 LIMIT 1`,
    values: [namespace ?? null, table],
  };
}

function pgColumns(namespace: string | undefined, table: string): SqlStatement {
  return {
    text: `SELECT c.column_name, c.data_type, c.data_type AS column_type, c.is_nullable, pg_catalog.col_description((quote_ident(c.table_schema) || '.' || quote_ident(c.table_name))::regclass, c.ordinal_position) AS column_comment FROM information_schema.columns c WHERE c.table_schema = COALESCE($1, current_schema()) AND c.table_name = $2 ORDER BY c.ordinal_position`,
    values: [namespace ?? null, table],
  };
}

/** Cockroach adds a hidden rowid column. Append must ignore it. */
function cockroachColumns(namespace: string | undefined, table: string): SqlStatement {
  return {
    text: `SELECT c.column_name, COALESCE(c.crdb_sql_type, c.data_type) AS data_type, COALESCE(c.crdb_sql_type, c.data_type) AS column_type, c.is_nullable, pg_catalog.col_description((quote_ident(c.table_schema) || '.' || quote_ident(c.table_name))::regclass, c.ordinal_position) AS column_comment FROM information_schema.columns c WHERE c.table_schema = COALESCE($1, current_schema()) AND c.table_name = $2 AND c.is_hidden = 'NO' ORDER BY c.ordinal_position`,
    values: [namespace ?? null, table],
  };
}

function mysqlExists(namespace: string | undefined, table: string): SqlStatement {
  return {
    text: `SELECT 1 AS present FROM information_schema.tables WHERE table_schema = COALESCE(?, DATABASE()) AND table_name = ? LIMIT 1`,
    values: [namespace ?? null, table],
  };
}

function mysqlColumns(namespace: string | undefined, table: string): SqlStatement {
  return {
    text: `SELECT column_name, data_type, column_type, is_nullable, column_comment FROM information_schema.columns WHERE table_schema = COALESCE(?, DATABASE()) AND table_name = ? ORDER BY ordinal_position`,
    values: [namespace ?? null, table],
  };
}

function pgDialect(
  kind: DataSourceKind,
  types: Record<ExportValueType, string>,
  markJson: boolean,
  columns: SqlDialect["columns"] = pgColumns,
): SqlDialect {
  return {
    kind,
    maxParameters: 60_000,
    markJson,
    explicitTransaction: true,
    foldNames: "none",
    quote: quotePg,
    placeholder: (index) => `$${index}`,
    storageType: (type) => types[type],
    exists: pgExists,
    columns,
    rename: (fromQualified, _toQualified, toTable) =>
      `ALTER TABLE ${fromQualified} RENAME TO ${quotePg(toTable)}`,
    timestamp: (iso) => iso,
  };
}

function mysqlFamily(kind: "mysql" | "mariadb"): SqlDialect {
  return {
    kind,
    maxParameters: 60_000,
    markJson: false,
    explicitTransaction: true,
    foldNames: "none",
    quote: quoteMysql,
    placeholder: () => "?",
    storageType: (type) => mysqlTypes[type],
    exists: mysqlExists,
    columns: mysqlColumns,
    rename: (fromQualified, toQualified) => `RENAME TABLE ${fromQualified} TO ${toQualified}`,
    timestamp: (iso) => iso.slice(0, 23).replace("T", " "),
  };
}

export const postgresDialect = pgDialect("postgres", postgresTypes, false);
export const cockroachDialect = pgDialect("cockroachdb", postgresTypes, false, cockroachColumns);
export const redshiftDialect = pgDialect("redshift", redshiftTypes, true);
export const mysqlDialect = mysqlFamily("mysql");
export const mariadbDialect = mysqlFamily("mariadb");
