import type { MergeQuality, MergeUnionReport } from "@dash/core";
import type { EngineJoinRequest, EngineJoinResult, EngineUnionRequest, MergeEngine } from "./engine.ts";
import { createQualityCollector, rowHasEmptyKey } from "./quality.ts";
import { mergeJoinKey, reconcileMergeValue } from "./values.ts";
import { MergeExecutionError } from "./errors.ts";
import type { MergeTypeFamily } from "./spec.ts";
import type { PreparedUnionColumn } from "./plan.ts";

export interface JoinScan {
  groups: Map<string, Record<string, unknown>[]>;
  nullRows: Record<string, unknown>[];
  leftKeys: (string | null)[];
  rightKeys: (string | null)[];
  finish(outputRows: number): MergeQuality;
}

export interface UnionItem {
  seq: number;
  key: string;
  row: Record<string, unknown>;
}

function selectGroup(rows: readonly Record<string, unknown>[], dedupe: EngineJoinRequest["dedupe"]): Record<string, unknown>[] {
  if (dedupe === "all" || rows.length === 0) return [...rows];
  if (dedupe === "first") return [rows[0]!];
  return [rows[rows.length - 1]!];
}

/** Scan both sides once. The key order matches the in-memory join. */
export function scanJoin(request: EngineJoinRequest): JoinScan {
  const collector = createQualityCollector();
  const groups = new Map<string, Record<string, unknown>[]>();
  const nullRows: Record<string, unknown>[] = [];
  const rightKeys: (string | null)[] = [];
  for (const row of request.right.rows) {
    const key = mergeJoinKey(
      row,
      request.rightKeys,
      request.keyCoercion,
      request.rightFamilies,
      request.rightLabel,
      request.keyNormalize,
    );
    rightKeys.push(key);
    collector.observeRight(key, rowHasEmptyKey(row, request.rightKeys));
    if (key === null) {
      nullRows.push(row);
      continue;
    }
    const group = groups.get(key);
    if (group) group.push(row);
    else groups.set(key, [row]);
  }
  const leftKeys: (string | null)[] = [];
  for (const row of request.left.rows) {
    const key = mergeJoinKey(
      row,
      request.leftKeys,
      request.keyCoercion,
      request.leftFamilies,
      request.leftLabel,
      request.keyNormalize,
    );
    leftKeys.push(key);
    collector.observeLeft(key, rowHasEmptyKey(row, request.leftKeys), key !== null && groups.has(key));
  }
  return {
    groups,
    nullRows,
    leftKeys,
    rightKeys,
    finish(outputRows: number) {
      return collector.finish(outputRows, request);
    },
  };
}

export function projectJoinRow(
  request: EngineJoinRequest,
  left: Record<string, unknown> | null,
  right: Record<string, unknown> | null,
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const column of request.columns) {
    const sourceRow = column.side === "left" ? left : right;
    const raw = sourceRow && Object.hasOwn(sourceRow, column.column) ? sourceRow[column.column] : null;
    const value = raw === undefined ? null : raw;
    out[column.output] = column.coerce
      ? reconcileMergeValue(value, "unknown", column.coerce, `Output column \`${column.output}\``)
      : value;
  }
  return out;
}

function agreedFamily(column: PreparedUnionColumn): MergeTypeFamily {
  if (column.coerce) return column.coerce;
  if (column.type === "string" || column.type === "number" || column.type === "boolean" || column.type === "date") {
    return column.type;
  }
  return "unknown";
}

function projectUnionRow(
  request: EngineUnionRequest,
  input: string,
  row: Record<string, unknown>,
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  if (request.provenance !== false) out[request.provenance] = input;
  for (const column of request.columns) {
    const binding = column.from.find((item) => item.input === input);
    const raw = binding?.column && Object.hasOwn(row, binding.column) ? row[binding.column] : null;
    const value = raw === undefined ? null : raw;
    out[column.name] = reconcileMergeValue(value, agreedFamily(column), column.coerce, `Output column \`${column.name}\``);
  }
  return out;
}

function unionKey(row: Record<string, unknown>, columns: readonly PreparedUnionColumn[]): string {
  return JSON.stringify(columns.map((column) => row[column.name] ?? null));
}

/** Project every union input. `seq` follows the input order. */
export function projectUnionItems(request: EngineUnionRequest): {
  items: UnionItem[];
  inputRows: { name: string; rows: number }[];
} {
  const items: UnionItem[] = [];
  const inputRows = request.inputs.map((input) => {
    for (const row of input.table.rows) {
      const projected = projectUnionRow(request, input.name, row);
      items.push({ seq: items.length, key: unionKey(projected, request.columns), row: projected });
    }
    return { name: input.name, rows: input.table.rows.length };
  });
  return { items, inputRows };
}

function dedupeUnion(items: readonly UnionItem[], dedupe: EngineUnionRequest["dedupe"]): { rows: Record<string, unknown>[]; dropped: number } {
  if (dedupe === "all") {
    return { rows: items.map((item) => item.row), dropped: 0 };
  }
  const kept = new Map<string, Record<string, unknown>>();
  const order: string[] = [];
  let dropped = 0;
  for (const item of items) {
    if (kept.has(item.key)) {
      dropped += 1;
      if (dedupe === "last") {
        kept.set(item.key, item.row);
        const at = order.indexOf(item.key);
        if (at >= 0) order.splice(at, 1);
        order.push(item.key);
      }
      continue;
    }
    kept.set(item.key, item.row);
    order.push(item.key);
  }
  return { rows: order.map((key) => kept.get(key)!), dropped };
}

export function runMemoryJoin(request: EngineJoinRequest): EngineJoinResult {
  const scan = scanJoin(request);
  const rows: Record<string, unknown>[] = [];
  const matched = new Set<string>();

  function emit(row: Record<string, unknown>): void {
    if (rows.length + 1 > request.maxOutputRows) {
      throw new MergeExecutionError(`The merge returned more than ${request.maxOutputRows} rows.`);
    }
    rows.push(row);
  }

  request.left.rows.forEach((row, index) => {
    const key = scan.leftKeys[index] ?? null;
    const matchedKey = key !== null && scan.groups.has(key);
    if (!matchedKey) {
      if (request.joinType !== "inner") emit(projectJoinRow(request, row, null));
      return;
    }
    matched.add(key);
    for (const right of selectGroup(scan.groups.get(key)!, request.dedupe)) {
      emit(projectJoinRow(request, row, right));
    }
  });

  if (request.joinType === "full") {
    for (const [key, group] of scan.groups) {
      if (matched.has(key)) continue;
      for (const right of selectGroup(group, request.dedupe)) {
        emit(projectJoinRow(request, null, right));
      }
    }
    for (const right of scan.nullRows) emit(projectJoinRow(request, null, right));
  }

  return { rows, quality: scan.finish(rows.length) };
}

export function runMemoryUnion(request: EngineUnionRequest): { rows: Record<string, unknown>[]; union: MergeUnionReport } {
  const projected = projectUnionItems(request);
  const deduped = dedupeUnion(projected.items, request.dedupe);
  if (deduped.rows.length > request.maxOutputRows) {
    throw new MergeExecutionError(`The merge returned more than ${request.maxOutputRows} rows.`);
  }
  return {
    rows: deduped.rows,
    union: {
      inputs: projected.inputRows,
      outputRows: deduped.rows.length,
      droppedRows: deduped.dropped,
    },
  };
}

/** The in-memory hash join. It does not open DuckDB. */
export function createMemoryEngine(): MergeEngine {
  return {
    name: "memory",
    async join(request) {
      return runMemoryJoin(request);
    },
    async union(request) {
      return runMemoryUnion(request);
    },
    async close() {},
  };
}
