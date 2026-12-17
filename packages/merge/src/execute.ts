import type { AdapterQuery, DataAdapter, MergeQuality } from "@dash/core";
import { MergeExecutionError } from "./errors.ts";
import { createQualityCollector, rowHasEmptyKey, type QualityCollector } from "./quality.ts";
import {
  type MergeSchemaPair,
  type MergeSpec,
  type MergeSpecInput,
  type PreparedMerge,
  prepareMerge,
} from "./spec.ts";
import { coerceMergeValue, mergeJoinKey } from "./values.ts";

/** Rows in one adapter page. The adapter max limit is 10000. */
export const DEFAULT_MERGE_BATCH_SIZE = 1_000;

/** Largest page the adapter contract accepts. */
export const MAX_MERGE_BATCH_SIZE = 10_000;

/** Default cap for each source and for the output. */
export const DEFAULT_MAX_MERGE_ROWS = 100_000;

export interface MergeAdapters {
  a: DataAdapter;
  b: DataAdapter;
}

export interface MergeExecuteOptions {
  /** Rows in one `query` call. The default is 1000. The max is 10000. */
  batchSize?: number;
  /** Most rows to read from one source. The default is 100000. */
  maxSourceRows?: number;
  /** Most rows to emit. The default is 100000. */
  maxOutputRows?: number;
}

export interface MergeResult {
  schema: MergeSpec["outputSchema"];
  rows: Record<string, unknown>[];
  rowCount: number;
  /** True when the row count reached the output cap for this run. */
  truncated: boolean;
  /** The output cap for this run. */
  outputLimit: number;
  quality: MergeQuality;
}

export interface MergeStream {
  schema: MergeSpec["outputSchema"];
  /** Discard rows already read when this stream throws. */
  rows: AsyncIterable<Record<string, unknown>>;
}

interface ResolvedOptions {
  batchSize: number;
  maxSourceRows: number;
  maxOutputRows: number;
}

interface RightIndex {
  groups: Map<string, Record<string, unknown>[]>;
  nullRows: Record<string, unknown>[];
}

function positiveInteger(value: number, label: string, max?: number): void {
  const inRange = Number.isInteger(value) && value >= 1 && (max === undefined || value <= max);
  if (inRange) return;
  if (max === undefined) {
    throw new MergeExecutionError(`${label} must be a positive integer.`);
  }
  throw new MergeExecutionError(`${label} must be an integer from 1 to ${max}.`);
}

function resolveOptions(options: MergeExecuteOptions | undefined): ResolvedOptions {
  const batchSize = options?.batchSize ?? DEFAULT_MERGE_BATCH_SIZE;
  const maxSourceRows = options?.maxSourceRows ?? DEFAULT_MAX_MERGE_ROWS;
  const maxOutputRows = options?.maxOutputRows ?? DEFAULT_MAX_MERGE_ROWS;
  positiveInteger(batchSize, "batchSize", MAX_MERGE_BATCH_SIZE);
  positiveInteger(maxSourceRows, "maxSourceRows");
  positiveInteger(maxOutputRows, "maxOutputRows");
  return { batchSize, maxSourceRows, maxOutputRows };
}

function unique(values: readonly string[]): string[] {
  return [...new Set(values)];
}

function sourceQuery(spec: MergeSpec, side: "a" | "b"): Omit<AdapterQuery, "limit" | "offset"> {
  const source = side === "a" ? spec.sourceA : spec.sourceB;
  const keyColumns = spec.keys.map((key) => (side === "a" ? key.left : key.right));
  const mapped = spec.columns.filter((column) => column.source === side).map((column) => column.column);
  const filtered = spec.filters.filter((filter) => filter.source === side).map((filter) => filter.column);
  return {
    resource: source.resource,
    columns: unique([...keyColumns, ...mapped, ...filtered]),
    filters: spec.filters
      .filter((filter) => filter.source === side)
      .map((filter) => ({ column: filter.column, op: filter.op, value: filter.value })),
    orderBy: keyColumns.map((column) => ({ column, direction: "asc" as const })),
  };
}

/**
 * Read one source in pages. Adapters expose `limit` and `offset`, not a cursor.
 * An empty page ends the read. A full cap with more rows throws.
 */
async function* readPages(
  adapter: DataAdapter,
  query: Omit<AdapterQuery, "limit" | "offset">,
  options: ResolvedOptions,
  label: "A" | "B",
): AsyncGenerator<Record<string, unknown>[]> {
  let offset = 0;
  let seen = 0;
  while (seen < options.maxSourceRows) {
    const limit = Math.min(options.batchSize, options.maxSourceRows - seen);
    const page = await adapter.query({ ...query, limit, offset });
    if (page.rows.length === 0) return;
    seen += page.rows.length;
    if (seen > options.maxSourceRows) {
      throw new MergeExecutionError(`Source ${label} has more than ${options.maxSourceRows} rows.`);
    }
    yield page.rows;
    offset += page.rows.length;
    if (!page.truncated) return;
  }
  throw new MergeExecutionError(`Source ${label} has more than ${options.maxSourceRows} rows.`);
}

async function readAll(
  adapter: DataAdapter,
  query: Omit<AdapterQuery, "limit" | "offset">,
  options: ResolvedOptions,
  label: "A" | "B",
): Promise<Record<string, unknown>[]> {
  const rows: Record<string, unknown>[] = [];
  for await (const page of readPages(adapter, query, options, label)) {
    rows.push(...page);
  }
  return rows;
}

function indexRight(
  rows: readonly Record<string, unknown>[],
  prepared: PreparedMerge,
  collector: QualityCollector,
): RightIndex {
  const groups = new Map<string, Record<string, unknown>[]>();
  const nullRows: Record<string, unknown>[] = [];
  const columns = prepared.keys.map((key) => key.right);
  const families = prepared.keys.map((key) => key.rightFamily);
  for (const row of rows) {
    const key = mergeJoinKey(row, columns, prepared.spec.keyCoercion, families, "Source B");
    collector.observeRight(key, rowHasEmptyKey(row, columns));
    if (key === null) {
      nullRows.push(row);
      continue;
    }
    const group = groups.get(key);
    if (group) group.push(row);
    else groups.set(key, [row]);
  }
  return { groups, nullRows };
}

function selectGroup(rows: readonly Record<string, unknown>[], dedupe: MergeSpec["dedupe"]): Record<string, unknown>[] {
  if (dedupe === "all" || rows.length === 0) return [...rows];
  if (dedupe === "first") return [rows[0]!];
  return [rows[rows.length - 1]!];
}

function project(spec: MergeSpec, left: Record<string, unknown> | null, right: Record<string, unknown> | null): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const column of spec.columns) {
    const sourceRow = column.source === "a" ? left : right;
    const raw =
      sourceRow && Object.hasOwn(sourceRow, column.column) ? sourceRow[column.column] : null;
    const value = raw === undefined ? null : raw;
    out[column.output] = column.coerce
      ? coerceMergeValue(value, column.coerce, `Output column \`${column.output}\``)
      : value;
  }
  return out;
}

async function* joinRows(
  prepared: PreparedMerge,
  adapters: MergeAdapters,
  options: ResolvedOptions,
  index: RightIndex,
  collector: QualityCollector,
): AsyncGenerator<Record<string, unknown>> {
  const spec = prepared.spec;
  const leftColumns = prepared.keys.map((key) => key.left);
  const leftFamilies = prepared.keys.map((key) => key.leftFamily);
  const matched = new Set<string>();
  let emitted = 0;

  function emit(row: Record<string, unknown>): Record<string, unknown> {
    emitted += 1;
    if (emitted > options.maxOutputRows) {
      throw new MergeExecutionError(`The merge returned more than ${options.maxOutputRows} rows.`);
    }
    return row;
  }

  for await (const page of readPages(adapters.a, sourceQuery(spec, "a"), options, "A")) {
    for (const row of page) {
      const key = mergeJoinKey(row, leftColumns, spec.keyCoercion, leftFamilies, "Source A");
      const matchedKey = key !== null && index.groups.has(key);
      collector.observeLeft(key, rowHasEmptyKey(row, leftColumns), matchedKey);
      if (!matchedKey) {
        if (spec.joinType !== "inner") yield emit(project(spec, row, null));
        continue;
      }
      matched.add(key);
      for (const right of selectGroup(index.groups.get(key)!, spec.dedupe)) {
        yield emit(project(spec, row, right));
      }
    }
  }

  if (spec.joinType !== "full") return;

  for (const [key, group] of index.groups) {
    if (matched.has(key)) continue;
    for (const right of selectGroup(group, spec.dedupe)) {
      yield emit(project(spec, null, right));
    }
  }
  for (const right of index.nullRows) {
    yield emit(project(spec, null, right));
  }
}

async function openMerge(
  input: MergeSpecInput,
  adapters: MergeAdapters,
  options: MergeExecuteOptions | undefined,
): Promise<{ prepared: PreparedMerge; options: ResolvedOptions; index: RightIndex; collector: QualityCollector }> {
  const resolved = resolveOptions(options);
  const [schemaA, schemaB] = await Promise.all([adapters.a.introspectSchema(), adapters.b.introspectSchema()]);
  const schemas: MergeSchemaPair = { a: schemaA, b: schemaB };
  const prepared = prepareMerge(input, schemas);
  const collector = createQualityCollector();
  // The right source is the build side. Adapters do not share one sort order.
  const rightRows = await readAll(adapters.b, sourceQuery(prepared.spec, "b"), resolved, "B");
  return { prepared, options: resolved, index: indexRight(rightRows, prepared, collector), collector };
}

/**
 * Mark a column nullable when a row holds null in it.
 * Some adapters infer the schema from a sample of rows. A column can be null outside that sample.
 */
function nullableFromRows(
  schema: MergeSpec["outputSchema"],
  rows: readonly Record<string, unknown>[],
): MergeSpec["outputSchema"] {
  return schema.map((column) =>
    column.nullable || !rows.some((row) => row[column.name] === null) ? { ...column } : { ...column, nullable: true },
  );
}

/**
 * Join two adapters and return every row.
 * The right source stays in memory. The engine reads the left source in pages.
 * The schema marks a column nullable when a returned row holds null in it.
 */
export async function executeMerge(
  spec: MergeSpecInput,
  adapters: MergeAdapters,
  options?: MergeExecuteOptions,
): Promise<MergeResult> {
  const opened = await openMerge(spec, adapters, options);
  const rows: Record<string, unknown>[] = [];
  for await (const row of joinRows(opened.prepared, adapters, opened.options, opened.index, opened.collector)) {
    rows.push(row);
  }
  return {
    schema: nullableFromRows(opened.prepared.spec.outputSchema, rows),
    rows,
    rowCount: rows.length,
    truncated: rows.length >= opened.options.maxOutputRows,
    outputLimit: opened.options.maxOutputRows,
    quality: opened.collector.finish(rows.length, opened.prepared.spec),
  };
}

/**
 * Join two adapters and stream the rows.
 * The schema is ready before the first row. Discard read rows when the stream throws.
 */
export async function streamMerge(
  spec: MergeSpecInput,
  adapters: MergeAdapters,
  options?: MergeExecuteOptions,
): Promise<MergeStream> {
  const opened = await openMerge(spec, adapters, options);
  return {
    schema: opened.prepared.spec.outputSchema,
    rows: joinRows(opened.prepared, adapters, opened.options, opened.index, opened.collector),
  };
}
