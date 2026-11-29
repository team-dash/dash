import {
  QueryValidationError,
  type AdapterColumn,
  type AdapterFilter,
  type AdapterOrderBy,
  type AdapterQuery,
  type AdapterQueryResult,
  type AdapterResource,
  type AdapterSchema,
  type DataAdapter,
  type DataSourceKind,
  normalizeAdapterQuery,
} from "@dash/core";

export interface MemoryTable {
  resource: AdapterResource;
  rows: Record<string, unknown>[];
}

/** In-memory `DataAdapter` for merge tests. It is not part of the merge contract. */
export interface MemoryAdapter extends DataAdapter {
  queries: AdapterQuery[];
  introspections: number;
}

function resourceKey(resource: AdapterResource): string {
  return resource.namespace ? `${resource.namespace}.${resource.name}` : resource.name;
}

function compareValues(left: unknown, right: unknown): number {
  if (left === right) return 0;
  if (left === null || left === undefined) return 1;
  if (right === null || right === undefined) return -1;
  if (typeof left === "number" && typeof right === "number") return left - right;
  if (typeof left === "bigint" && typeof right === "bigint") {
    if (left < right) return -1;
    if (left > right) return 1;
    return 0;
  }
  const leftText = String(left);
  const rightText = String(right);
  if (leftText < rightText) return -1;
  if (leftText > rightText) return 1;
  return 0;
}

function compareRows(left: Record<string, unknown>, right: Record<string, unknown>, orderBy: readonly AdapterOrderBy[]): number {
  for (const order of orderBy) {
    const result = compareValues(left[order.column], right[order.column]);
    if (result !== 0) return order.direction === "desc" ? -result : result;
  }
  return 0;
}

function likePattern(pattern: string, flags: string): RegExp {
  const body = pattern.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replaceAll("%", ".*").replaceAll("_", ".");
  return new RegExp(`^${body}$`, flags);
}

function matchFilter(row: Record<string, unknown>, filter: AdapterFilter): boolean {
  const value = Object.prototype.hasOwnProperty.call(row, filter.column) ? row[filter.column] : null;
  if (filter.op === "eq") return value === filter.value;
  if (filter.op === "neq") return value !== filter.value;
  if (filter.op === "in") return Array.isArray(filter.value) && filter.value.some((item) => item === value);
  if (filter.op === "like") return typeof value === "string" && typeof filter.value === "string" && likePattern(filter.value, "").test(value);
  if (filter.op === "ilike") {
    return typeof value === "string" && typeof filter.value === "string" && likePattern(filter.value, "i").test(value);
  }
  if (typeof value === "number" && typeof filter.value === "number") {
    if (filter.op === "gt") return value > filter.value;
    if (filter.op === "gte") return value >= filter.value;
    if (filter.op === "lt") return value < filter.value;
    if (filter.op === "lte") return value <= filter.value;
  }
  const compared = compareValues(value, filter.value);
  if (filter.op === "gt") return compared > 0;
  if (filter.op === "gte") return compared >= 0;
  if (filter.op === "lt") return compared < 0;
  if (filter.op === "lte") return compared <= 0;
  return false;
}

function projectRow(row: Record<string, unknown>, columns: readonly string[] | undefined): Record<string, unknown> {
  if (!columns) return { ...row };
  const projected: Record<string, unknown> = {};
  for (const column of columns) {
    projected[column] = Object.prototype.hasOwnProperty.call(row, column) ? row[column] : null;
  }
  return projected;
}

function resultColumns(names: readonly string[]): AdapterColumn[] {
  return names.map((name) => ({ name, type: "unknown", nullable: true }));
}

/**
 * Build a `DataAdapter` over fixture rows.
 * `kind` is the adapter type, such as `postgres` or `mongodb`.
 */
export function memoryAdapter(kind: DataSourceKind, tables: readonly MemoryTable[]): MemoryAdapter {
  const queries: AdapterQuery[] = [];
  let introspections = 0;
  return {
    kind,
    queries,
    get introspections() {
      return introspections;
    },
    async testConnection() {
      return { ok: true, latencyMs: 0, message: "Connected" };
    },
    async introspectSchema(): Promise<AdapterSchema> {
      introspections += 1;
      return { kind, resources: tables.map((table) => table.resource) };
    },
    async query(input: AdapterQuery): Promise<AdapterQueryResult> {
      const query = normalizeAdapterQuery(input);
      queries.push(query);
      const table = tables.find(
        (item) => resourceKey(item.resource) === query.resource || item.resource.name === query.resource,
      );
      if (!table) throw new QueryValidationError(`Unknown resource: ${query.resource}`);
      const filtered = table.rows.filter((row) => (query.filters ?? []).every((filter) => matchFilter(row, filter)));
      const sorted = [...filtered].sort((left, right) => compareRows(left, right, query.orderBy ?? []));
      const start = query.offset ?? 0;
      const limit = query.limit ?? 1_000;
      const page = sorted.slice(start, start + limit).map((row) => projectRow(row, query.columns));
      const names = query.columns ?? Object.keys(page[0] ?? {});
      return {
        columns: resultColumns(names),
        rows: page,
        rowCount: page.length,
        truncated: start + page.length < sorted.length,
      };
    },
    async close() {},
  };
}
