import type {
  AdapterFilter,
  AdapterQuery,
  AdapterSchema,
  DataAdapter,
  MergeOutputColumn,
  MergeQuality,
  MergeStepReport,
} from "@dash/core";
import { DEFAULT_FAN_OUT_RATIO } from "./quality.ts";
import { MergeExecutionError } from "./errors.ts";
import {
  prepareMergePlan,
  type MergePlanInput,
  type MergeSchemaMap,
  type PreparedJoinStep,
  type PreparedStep,
  type PreparedUnionColumn,
  type PreparedUnionStep,
} from "./plan.ts";
import { createQualityCollector, rowHasEmptyKey } from "./quality.ts";
import { readMergeSource, resolveMergeOptions, type MergeExecuteOptions } from "./source-read.ts";
import { mergeJoinKey, reconcileMergeValue } from "./values.ts";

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

function selectGroup(rows: readonly Record<string, unknown>[], dedupe: "all" | "first" | "last"): Record<string, unknown>[] {
  if (dedupe === "all" || rows.length === 0) return [...rows];
  if (dedupe === "first") return [rows[0]!];
  return [rows[rows.length - 1]!];
}

function projectJoin(
  step: PreparedJoinStep,
  left: Record<string, unknown> | null,
  right: Record<string, unknown> | null,
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const column of step.step.columns) {
    const sourceRow = column.from === step.step.left ? left : right;
    const raw = sourceRow && Object.hasOwn(sourceRow, column.column) ? sourceRow[column.column] : null;
    const value = raw === undefined ? null : raw;
    out[column.output] = column.coerce
      ? reconcileMergeValue(value, "unknown", column.coerce, `Output column \`${column.output}\``)
      : value;
  }
  return out;
}

function runJoin(step: PreparedJoinStep, left: Frame, right: Frame, maxOutputRows: number): { frame: Frame; quality: MergeQuality } {
  const collector = createQualityCollector();
  const groups = new Map<string, Record<string, unknown>[]>();
  const nullRows: Record<string, unknown>[] = [];
  const rightColumns = step.keys.map((key) => key.right);
  const rightFamilies = step.keys.map((key) => key.rightFamily);
  for (const row of right.rows) {
    const key = mergeJoinKey(row, rightColumns, step.step.keyCoercion, rightFamilies, step.step.right);
    collector.observeRight(key, rowHasEmptyKey(row, rightColumns));
    if (key === null) {
      nullRows.push(row);
      continue;
    }
    const group = groups.get(key);
    if (group) group.push(row);
    else groups.set(key, [row]);
  }

  const leftColumns = step.keys.map((key) => key.left);
  const leftFamilies = step.keys.map((key) => key.leftFamily);
  const matched = new Set<string>();
  const rows: Record<string, unknown>[] = [];

  function emit(row: Record<string, unknown>): void {
    if (rows.length + 1 > maxOutputRows) {
      throw new MergeExecutionError(`The merge returned more than ${maxOutputRows} rows.`);
    }
    rows.push(row);
  }

  for (const row of left.rows) {
    const key = mergeJoinKey(row, leftColumns, step.step.keyCoercion, leftFamilies, step.step.left);
    const matchedKey = key !== null && groups.has(key);
    collector.observeLeft(key, rowHasEmptyKey(row, leftColumns), matchedKey);
    if (!matchedKey) {
      if (step.step.joinType !== "inner") emit(projectJoin(step, row, null));
      continue;
    }
    matched.add(key);
    for (const rightRow of selectGroup(groups.get(key)!, step.step.dedupe)) {
      emit(projectJoin(step, row, rightRow));
    }
  }

  if (step.step.joinType === "full") {
    for (const [key, group] of groups) {
      if (matched.has(key)) continue;
      for (const rightRow of selectGroup(group, step.step.dedupe)) {
        emit(projectJoin(step, null, rightRow));
      }
    }
    for (const rightRow of nullRows) emit(projectJoin(step, null, rightRow));
  }

  const quality = collector.finish(rows.length, step.step);
  return {
    frame: { name: step.name, columns: step.schema.map((column) => ({ ...column })), rows },
    quality,
  };
}

function agreedFamily(column: PreparedUnionColumn): "string" | "number" | "boolean" | "date" | "unknown" {
  if (column.coerce) return column.coerce;
  if (column.type === "string" || column.type === "number" || column.type === "boolean" || column.type === "date") {
    return column.type;
  }
  return "unknown";
}

function projectUnion(
  columns: readonly PreparedUnionColumn[],
  provenance: string | false,
  input: string,
  row: Record<string, unknown>,
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  if (provenance !== false) out[provenance] = input;
  for (const column of columns) {
    const binding = column.from.find((item) => item.input === input);
    const raw = binding?.column && Object.hasOwn(row, binding.column) ? row[binding.column] : null;
    const value = raw === undefined ? null : raw;
    out[column.name] = reconcileMergeValue(value, agreedFamily(column), column.coerce, `Output column \`${column.name}\``);
  }
  return out;
}

function rowKey(row: Record<string, unknown>, columns: readonly PreparedUnionColumn[]): string {
  return JSON.stringify(columns.map((column) => row[column.name] ?? null));
}

function runUnion(step: PreparedUnionStep, inputs: readonly Frame[], maxOutputRows: number): { frame: Frame; union: MergeStepReport["union"] } {
  const stacked: { input: string; row: Record<string, unknown> }[] = [];
  const inputRows = inputs.map((frame) => {
    for (const row of frame.rows) stacked.push({ input: frame.name, row });
    return { name: frame.name, rows: frame.rows.length };
  });
  const kept = new Map<string, Record<string, unknown>>();
  const order: string[] = [];
  let dropped = 0;
  for (const item of stacked) {
    const projected = projectUnion(step.columns, step.step.provenance, item.input, item.row);
    if (step.step.dedupe === "all") {
      order.push(String(order.length));
      kept.set(String(kept.size), projected);
      continue;
    }
    const key = rowKey(projected, step.columns);
    if (kept.has(key)) {
      dropped += 1;
      if (step.step.dedupe === "last") {
        kept.set(key, projected);
        const at = order.indexOf(key);
        if (at >= 0) order.splice(at, 1);
        order.push(key);
      }
      continue;
    }
    kept.set(key, projected);
    order.push(key);
  }
  if (kept.size > maxOutputRows) {
    throw new MergeExecutionError(`The merge returned more than ${maxOutputRows} rows.`);
  }
  const rows = order.map((key) => kept.get(key)!);
  return {
    frame: { name: step.name, columns: step.schema.map((column) => ({ ...column })), rows },
    union: { inputs: inputRows, outputRows: rows.length, droppedRows: dropped },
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

  for (const step of prepared.steps) {
    if (step.op === "join") {
      const left = await frameFor(step.step.left, step, "left");
      const right = await frameFor(step.step.right, step, "right");
      const joined = runJoin(step, left, right, resolved.maxOutputRows);
      frames.set(step.name, joined.frame);
      reports.push({ name: step.name, op: "join", join: joined.quality });
      continue;
    }
    const inputs: Frame[] = [];
    for (const inputName of step.step.inputs) {
      inputs.push(await frameFor(inputName, undefined, "union"));
    }
    const stacked = runUnion(step, inputs, resolved.maxOutputRows);
    frames.set(step.name, stacked.frame);
    reports.push({ name: step.name, op: "union", union: stacked.union });
  }

  const last = prepared.steps[prepared.steps.length - 1];
  const finalFrame = last ? frames.get(last.name) : undefined;
  if (!finalFrame) throw new MergeExecutionError("The plan has no steps.");
  const schema = nullableFromRows(finalFrame.columns, finalFrame.rows);
  const quality = aggregateQuality(reports, finalFrame.rows.length);
  return {
    schema,
    rows: finalFrame.rows,
    rowCount: finalFrame.rows.length,
    truncated: finalFrame.rows.length >= resolved.maxOutputRows,
    outputLimit: resolved.maxOutputRows,
    quality,
  };
}
