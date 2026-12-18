import type {
  AdapterFilter,
  AdapterQuery,
  AdapterSchema,
  DataAdapter,
  MergeOutputColumn,
  MergeQuality,
  MergeStepReport,
} from "@dash/core";
import { engineColumns, openEngineSession, type EngineJoinRequest, type EngineUnionRequest } from "./engine.ts";
import { MergeExecutionError } from "./errors.ts";
import {
  prepareMergePlan,
  type MergePlanInput,
  type MergeSchemaMap,
  type PreparedJoinStep,
  type PreparedUnionStep,
} from "./plan.ts";
import { DEFAULT_FAN_OUT_RATIO } from "./quality.ts";
import { readMergeSource, resolveMergeOptions, type MergeExecuteOptions } from "./source-read.ts";

/** Adapters for a version 2 plan. The key is the source alias. */
export interface MergePlanAdapters {
  sources: Readonly<Record<string, DataAdapter>>;
}

interface FrameColumn {
  name: string;
  type: string;
  nullable: boolean;
}

interface Frame {
  name: string;
  columns: FrameColumn[];
  rows: Record<string, unknown>[];
}

function unique(values: readonly string[]): string[] {
  return [...new Set(values)];
}

function nullableFromRows(schema: FrameColumn[], rows: readonly Record<string, unknown>[]): FrameColumn[] {
  return schema.map((column) =>
    column.nullable || !rows.some((row) => row[column.name] === null) ? { ...column } : { ...column, nullable: true },
  );
}

function likePattern(pattern: string, flags: string): RegExp {
  const body = pattern.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replaceAll("%", ".*").replaceAll("_", ".");
  return new RegExp(`^${body}$`, flags);
}

function compareValues(left: unknown, right: unknown): number {
  if (left === right) return 0;
  if (left === null || left === undefined) return 1;
  if (right === null || right === undefined) return -1;
  if (typeof left === "number" && typeof right === "number") return left - right;
  const leftText = String(left);
  const rightText = String(right);
  if (leftText < rightText) return -1;
  if (leftText > rightText) return 1;
  return 0;
}

function matchFilter(row: Record<string, unknown>, filter: AdapterFilter): boolean {
  const value = Object.hasOwn(row, filter.column) ? row[filter.column] : null;
  if (filter.op === "eq") return value === filter.value;
  if (filter.op === "neq") return value !== filter.value;
  if (filter.op === "in") return Array.isArray(filter.value) && filter.value.some((item) => item === value);
  if (filter.op === "like") {
    return typeof value === "string" && typeof filter.value === "string" && likePattern(filter.value, "").test(value);
  }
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

function applyFilters(rows: readonly Record<string, unknown>[], filters: readonly AdapterFilter[]): Record<string, unknown>[] {
  if (filters.length === 0) return [...rows];
  return rows.filter((row) => filters.every((filter) => matchFilter(row, filter)));
}

function joinRequestFromStep(step: PreparedJoinStep, left: Frame, right: Frame, maxOutputRows: number): EngineJoinRequest {
  return {
    joinType: step.step.joinType,
    dedupe: step.step.dedupe,
    keyCoercion: step.step.keyCoercion,
    ...(step.step.keyNormalize ? { keyNormalize: step.step.keyNormalize } : {}),
    ...(step.step.guard ? { guard: step.step.guard } : {}),
    leftLabel: step.step.left,
    rightLabel: step.step.right,
    leftKeys: step.keys.map((key) => key.left),
    rightKeys: step.keys.map((key) => key.right),
    leftFamilies: step.keys.map((key) => key.leftFamily),
    rightFamilies: step.keys.map((key) => key.rightFamily),
    columns: step.step.columns.map((column) => ({
      output: column.output,
      side: column.from === step.step.left ? ("left" as const) : ("right" as const),
      column: column.column,
      ...(column.coerce ? { coerce: column.coerce } : {}),
    })),
    left: { columns: engineColumns(left.columns), rows: left.rows },
    right: { columns: engineColumns(right.columns), rows: right.rows },
    maxOutputRows,
  };
}

function unionRequestFromStep(step: PreparedUnionStep, inputs: readonly Frame[], maxOutputRows: number): EngineUnionRequest {
  return {
    columns: step.columns,
    provenance: step.step.provenance,
    dedupe: step.step.dedupe,
    inputs: inputs.map((frame) => ({
      name: frame.name,
      table: { columns: engineColumns(frame.columns), rows: frame.rows },
    })),
    maxOutputRows,
  };
}

function filtersFor(step: PreparedJoinStep, name: string): AdapterFilter[] {
  return step.step.filters
    .filter((filter) => filter.from === name)
    .map((filter) => ({ column: filter.column, op: filter.op, value: filter.value }));
}

async function loadSource(
  alias: string,
  adapter: DataAdapter,
  schema: AdapterSchema,
  query: Omit<AdapterQuery, "limit" | "offset">,
  options: ReturnType<typeof resolveMergeOptions>,
): Promise<Frame> {
  const resourceName = query.resource;
  const rows = await readMergeSource(adapter, query, options, alias);
  const resource =
    schema.resources.find((item) => (item.namespace ? `${item.namespace}.${item.name}` : item.name) === resourceName) ??
    schema.resources.find((item) => item.name === resourceName);
  const columns = (resource?.columns ?? []).map((column) => ({
    name: column.name,
    type: column.type,
    nullable: column.nullable,
  }));
  return { name: alias, columns, rows };
}

function neutralQuality(outputRows: number, blocked: { blocked: boolean; reasons: string[]; manyToMany: boolean }): MergeQuality {
  const side = {
    rows: 0,
    matchedRows: 0,
    matchPercent: null,
    unmatchedRows: 0,
    unmatchedKeys: [] as string[],
    distinctKeys: 0,
    duplicateKeys: 0,
    nullKeys: 0,
    emptyKeys: 0,
  };
  return {
    left: side,
    right: { ...side },
    fanOut: null,
    maxMatchesPerKey: 0,
    outputRows,
    leftRows: 0,
    guard: {
      blocked: blocked.blocked,
      maxRatio: DEFAULT_FAN_OUT_RATIO,
      fanOut: null,
      manyToMany: blocked.manyToMany,
      reasons: blocked.reasons,
    },
  };
}

function aggregateQuality(reports: MergeStepReport[], outputRows: number): MergeQuality {
  const joins = reports.filter((report) => report.join);
  const reasons: string[] = [];
  let manyToMany = false;
  let blocked = false;
  for (const report of joins) {
    const guard = report.join!.guard;
    if (guard.manyToMany) manyToMany = true;
    if (!guard.blocked) continue;
    blocked = true;
    for (const reason of guard.reasons) {
      reasons.push(joins.length > 1 ? `${report.name}: ${reason}` : reason);
    }
  }
  const last = joins[joins.length - 1]?.join;
  if (!last) return { ...neutralQuality(outputRows, { blocked, reasons, manyToMany }), steps: reports };
  return {
    ...last,
    outputRows,
    guard: {
      blocked,
      maxRatio: last.guard.maxRatio,
      fanOut: last.fanOut,
      manyToMany,
      reasons,
    },
    steps: reports,
  };
}

/**
 * Run a version 2 plan.
 * Each join step collects quality and applies the fan-out guard.
 * The result guard is blocked when any join step is blocked.
 */
export interface MergePlanResult {
  schema: MergeOutputColumn[];
  rows: Record<string, unknown>[];
  rowCount: number;
  truncated: boolean;
  outputLimit: number;
  quality: MergeQuality;
  engine: "memory" | "duckdb";
  engineFallback: boolean;
}

export async function executeMergePlan(
  input: MergePlanInput,
  adapters: MergePlanAdapters,
  options?: MergeExecuteOptions,
): Promise<MergePlanResult> {
  const resolved = resolveMergeOptions(options);
  const schemaMap: Record<string, AdapterSchema> = {};
  const seenIds = new Set<string>();
  for (const source of input.sources) {
    if (seenIds.has(source.alias)) continue;
    seenIds.add(source.alias);
    const adapter = adapters.sources[source.alias];
    if (!adapter) {
      throw new MergeExecutionError(`Dash has no adapter for source ${source.alias}.`);
    }
    schemaMap[source.alias] = await adapter.introspectSchema();
  }
  const prepared = prepareMergePlan(input, schemaMap);
  const frames = new Map<string, Frame>();
  const reports: MergeStepReport[] = [];
  const session = await openEngineSession(resolved, prepared.spec.engine);

  async function frameFor(name: string, step: PreparedJoinStep | undefined, role: "left" | "right" | "union"): Promise<Frame> {
    const stored = frames.get(name);
    if (stored) {
      if (!step || role === "union") return stored;
      return { ...stored, rows: applyFilters(stored.rows, filtersFor(step, name)) };
    }
    const source = prepared.spec.sources.find((item) => item.alias === name);
    const adapter = adapters.sources[name];
    const schema = schemaMap[name];
    if (!source || !adapter || !schema) {
      throw new MergeExecutionError(`Dash has no adapter for source ${name}.`);
    }
    if (!step || role === "union") {
      const columns = prepared.resources[name]?.columns.map((column) => column.name) ?? [];
      return loadSource(name, adapter, schema, { resource: source.resource, columns }, resolved);
    }
    const keys = role === "left" ? step.keys.map((key) => key.left) : step.keys.map((key) => key.right);
    const mapped = step.step.columns.filter((column) => column.from === name).map((column) => column.column);
    const filters = filtersFor(step, name);
    const query = {
      resource: source.resource,
      columns: unique([...keys, ...mapped, ...filters.map((filter) => filter.column)]),
      filters,
      orderBy: keys.map((column) => ({ column, direction: "asc" as const })),
    };
    return loadSource(name, adapter, schema, query, resolved);
  }

  try {
    for (const step of prepared.steps) {
      if (step.op === "join") {
        const left = await frameFor(step.step.left, step, "left");
        const right = await frameFor(step.step.right, step, "right");
        const engine = await session.engineFor(left.rows.length + right.rows.length);
        const joined = await engine.join(joinRequestFromStep(step, left, right, resolved.maxOutputRows));
        frames.set(step.name, { name: step.name, columns: step.schema.map((column) => ({ ...column })), rows: joined.rows });
        reports.push({ name: step.name, op: "join", join: joined.quality });
        continue;
      }
      const inputs: Frame[] = [];
      for (const inputName of step.step.inputs) {
        inputs.push(await frameFor(inputName, undefined, "union"));
      }
      const rowCount = inputs.reduce((sum, frame) => sum + frame.rows.length, 0);
      const engine = await session.engineFor(rowCount);
      const stacked = await engine.union(unionRequestFromStep(step, inputs, resolved.maxOutputRows));
      frames.set(step.name, {
        name: step.name,
        columns: step.schema.map((column) => ({ ...column })),
        rows: stacked.rows,
      });
      reports.push({ name: step.name, op: "union", union: stacked.union });
    }
  } finally {
    await session.close();
  }

  const last = prepared.steps[prepared.steps.length - 1];
  const finalFrame = last ? frames.get(last.name) : undefined;
  if (!finalFrame) throw new MergeExecutionError("The plan has no steps.");
  const schema = nullableFromRows(finalFrame.columns, finalFrame.rows);
  const quality = aggregateQuality(reports, finalFrame.rows.length);
  const report = session.report();
  return {
    schema,
    rows: finalFrame.rows,
    rowCount: finalFrame.rows.length,
    truncated: finalFrame.rows.length >= resolved.maxOutputRows,
    outputLimit: resolved.maxOutputRows,
    quality,
    engine: report.engine,
    engineFallback: report.engineFallback,
  };
}
