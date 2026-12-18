import type { AdapterColumn, AdapterQuery, AdapterSchema, DataAdapter, MergeQuality } from "@dash/core";
import { MergeExecutionError } from "./errors.ts";
import { engineColumns, openEngineSession, type EngineJoinRequest, type MergeEngineReport } from "./engine.ts";
import { executeMergePlan, type MergePlanAdapters } from "./pipeline.ts";
import { isPlanInput, type MergePlanInput } from "./plan.ts";
import { readMergeSource, resolveMergeOptions, type MergeExecuteOptions, type ResolvedMergeOptions } from "./source-read.ts";
import {
  type MergeSchemaPair,
  type MergeSpec,
  type MergeSpecInput,
  type PreparedMerge,
  prepareMerge,
} from "./spec.ts";

export {
  DEFAULT_MAX_MERGE_ROWS,
  DEFAULT_MERGE_BATCH_SIZE,
  MAX_MERGE_BATCH_SIZE,
  type MergeExecuteOptions,
} from "./source-read.ts";

export interface MergeAdapters {
  a: DataAdapter;
  b: DataAdapter;
}

export type { MergePlanAdapters };

export interface MergeResult {
  schema: MergeSpec["outputSchema"];
  rows: Record<string, unknown>[];
  rowCount: number;
  /** True when the row count reached the output cap for this run. */
  truncated: boolean;
  /** The output cap for this run. */
  outputLimit: number;
  quality: MergeQuality;
  /** The engine that produced the rows. */
  engine: "memory" | "duckdb";
  /** True when DuckDB did not load and Dash used the in-memory engine. */
  engineFallback: boolean;
}

export interface MergeStream {
  schema: MergeSpec["outputSchema"];
  /** Discard rows already read when this stream throws. */
  rows: AsyncIterable<Record<string, unknown>>;
  engine: "memory" | "duckdb";
  engineFallback: boolean;
}

interface PairRun {
  prepared: PreparedMerge;
  rows: Record<string, unknown>[];
  quality: MergeQuality;
  options: ResolvedMergeOptions;
  report: MergeEngineReport;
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

function resourceColumns(schema: AdapterSchema, resourceName: string): AdapterColumn[] {
  const resource = schema.resources.find((item) => {
    const qualified = item.namespace ? `${item.namespace}.${item.name}` : item.name;
    return qualified === resourceName || item.name === resourceName;
  });
  return resource?.columns ?? [];
}

function tableColumns(schema: AdapterSchema, resourceName: string, names: readonly string[]) {
  const known = new Map(resourceColumns(schema, resourceName).map((column) => [column.name, column]));
  return engineColumns(
    names.map((name) => known.get(name) ?? { name, type: "unknown", nullable: true }),
  );
}

function joinRequest(
  prepared: PreparedMerge,
  leftRows: Record<string, unknown>[],
  rightRows: Record<string, unknown>[],
  schemas: MergeSchemaPair,
  options: ResolvedMergeOptions,
): EngineJoinRequest {
  const spec = prepared.spec;
  const leftQuery = sourceQuery(spec, "a");
  const rightQuery = sourceQuery(spec, "b");
  return {
    joinType: spec.joinType,
    dedupe: spec.dedupe,
    keyCoercion: spec.keyCoercion,
    ...(spec.keyNormalize ? { keyNormalize: spec.keyNormalize } : {}),
    ...(spec.guard ? { guard: spec.guard } : {}),
    leftLabel: "Source A",
    rightLabel: "Source B",
    leftKeys: prepared.keys.map((key) => key.left),
    rightKeys: prepared.keys.map((key) => key.right),
    leftFamilies: prepared.keys.map((key) => key.leftFamily),
    rightFamilies: prepared.keys.map((key) => key.rightFamily),
    columns: spec.columns.map((column) => ({
      output: column.output,
      side: column.source === "a" ? ("left" as const) : ("right" as const),
      column: column.column,
      ...(column.coerce ? { coerce: column.coerce } : {}),
    })),
    left: {
      columns: tableColumns(schemas.a, spec.sourceA.resource, leftQuery.columns ?? []),
      rows: leftRows,
    },
    right: {
      columns: tableColumns(schemas.b, spec.sourceB.resource, rightQuery.columns ?? []),
      rows: rightRows,
    },
    maxOutputRows: options.maxOutputRows,
  };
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

function planAdapters(adapters: MergeAdapters | MergePlanAdapters): MergePlanAdapters {
  if ("sources" in adapters) return adapters;
  throw new MergeExecutionError("A plan needs one adapter for each source.");
}

function pairAdapters(adapters: MergeAdapters | MergePlanAdapters): MergeAdapters {
  if ("a" in adapters && "b" in adapters) return adapters;
  throw new MergeExecutionError("A two-source merge needs source A and source B.");
}

async function runPair(
  input: MergeSpecInput,
  adapters: MergeAdapters,
  options: MergeExecuteOptions | undefined,
): Promise<PairRun> {
  const resolved = resolveMergeOptions(options);
  const [schemaA, schemaB] = await Promise.all([adapters.a.introspectSchema(), adapters.b.introspectSchema()]);
  const schemas: MergeSchemaPair = { a: schemaA, b: schemaB };
  const prepared = prepareMerge(input, schemas);
  const spec = prepared.spec;
  const session = await openEngineSession(resolved, spec.engine);
  try {
    const rightRows = await readMergeSource(adapters.b, sourceQuery(spec, "b"), resolved, "B");
    const leftRows = await readMergeSource(adapters.a, sourceQuery(spec, "a"), resolved, "A");
    const engine = await session.engineFor(leftRows.length + rightRows.length);
    const joined = await engine.join(joinRequest(prepared, leftRows, rightRows, schemas, resolved));
    return { prepared, rows: joined.rows, quality: joined.quality, options: resolved, report: session.report() };
  } finally {
    await session.close();
  }
}

function resultFrom(run: PairRun, schema: MergeSpec["outputSchema"]): MergeResult {
  return {
    schema,
    rows: run.rows,
    rowCount: run.rows.length,
    truncated: run.rows.length >= run.options.maxOutputRows,
    outputLimit: run.options.maxOutputRows,
    quality: run.quality,
    engine: run.report.engine,
    engineFallback: run.report.engineFallback,
  };
}

/**
 * Join the adapters and return every row.
 * Each source is read with the pushed-down query.
 * The schema marks a column nullable when a returned row holds null in it.
 */
export async function executeMerge(
  spec: MergeSpecInput | MergePlanInput,
  adapters: MergeAdapters | MergePlanAdapters,
  options?: MergeExecuteOptions,
): Promise<MergeResult> {
  if (isPlanInput(spec)) return executeMergePlan(spec, planAdapters(adapters), options);
  const run = await runPair(spec, pairAdapters(adapters), options);
  return resultFrom(run, nullableFromRows(run.prepared.spec.outputSchema, run.rows));
}

/**
 * Join the adapters and return the rows as a stream.
 * The schema is ready before the first row. Discard read rows when the stream throws.
 * A two-source stream keeps the schema from the spec. It does not mark extra nulls.
 */
export async function streamMerge(
  spec: MergeSpecInput | MergePlanInput,
  adapters: MergeAdapters | MergePlanAdapters,
  options?: MergeExecuteOptions,
): Promise<MergeStream> {
  if (isPlanInput(spec)) {
    const result = await executeMergePlan(spec, planAdapters(adapters), options);
    return {
      schema: result.schema,
      rows: (async function* () {
        yield* result.rows;
      })(),
      engine: result.engine,
      engineFallback: result.engineFallback,
    };
  }
  const run = await runPair(spec, pairAdapters(adapters), options);
  return {
    schema: run.prepared.spec.outputSchema,
    rows: (async function* () {
      yield* run.rows;
    })(),
    engine: run.report.engine,
    engineFallback: run.report.engineFallback,
  };
}
