import type { DedupeRule, JoinType, MergeFanOutGuard, MergeQuality, MergeSideQuality } from "@dash/core";

/** The default fan-out limit. Output rows / left rows. */
export const DEFAULT_FAN_OUT_RATIO = 1.5;

/** The largest fan-out limit a spec can set. */
export const MAX_FAN_OUT_RATIO = 10_000;

/** The most unmatched keys in one sample. */
const UNMATCHED_KEY_SAMPLE = 5;

interface SideTally {
  rows: number;
  nullKeys: number;
  emptyKeys: number;
  matchedRows: number;
  counts: Map<string, number>;
  unmatchedKeys: string[];
}

export interface QualityCollector {
  observeRight(key: string | null, empty: boolean): void;
  observeLeft(key: string | null, empty: boolean, matched: boolean): void;
  finish(outputRows: number, input: { joinType: JoinType; dedupe: DedupeRule; guard?: MergeFanOutGuard }): MergeQuality;
}

/** True when a join-key cell is blank text. */
export function rowHasEmptyKey(row: Record<string, unknown>, columns: readonly string[]): boolean {
  for (const column of columns) {
    const value = Object.hasOwn(row, column) ? row[column] : undefined;
    if (typeof value === "string" && value.trim() === "") return true;
  }
  return false;
}

function freshSide(): SideTally {
  return {
    rows: 0,
    nullKeys: 0,
    emptyKeys: 0,
    matchedRows: 0,
    counts: new Map(),
    unmatchedKeys: [],
  };
}

function remember(side: SideTally, key: string | null, empty: boolean): void {
  side.rows += 1;
  if (empty) side.emptyKeys += 1;
  if (key === null) {
    side.nullKeys += 1;
    return;
  }
  side.counts.set(key, (side.counts.get(key) ?? 0) + 1);
}

function addUnmatchedKey(side: SideTally, key: string): void {
  if (side.unmatchedKeys.length >= UNMATCHED_KEY_SAMPLE) return;
  if (side.unmatchedKeys.includes(key)) return;
  side.unmatchedKeys.push(key);
}

/** A short label for a canonical join key. */
export function formatJoinKey(key: string): string {
  try {
    const parts = JSON.parse(key) as unknown;
    if (Array.isArray(parts)) {
      const text = parts.map((part) => (typeof part === "string" ? part : String(part))).join(" | ");
      return text.trim() === "" ? "empty" : text;
    }
  } catch {
    // Keep the stored key when it is not a JSON list.
  }
  return key;
}

function matchPercent(matched: number, rows: number): number | null {
  if (rows === 0) return null;
  return Math.round((matched / rows) * 1000) / 10;
}

function ratio(outputRows: number, leftRows: number): number | null {
  if (leftRows === 0) return null;
  return Math.round((outputRows / leftRows) * 1_000_000) / 1_000_000;
}

function formatRatio(value: number): string {
  return String(Math.round(value * 1000) / 1000);
}

function duplicateKeys(counts: Map<string, number>): number {
  let count = 0;
  for (const size of counts.values()) {
    if (size > 1) count += 1;
  }
  return count;
}

function selectedCount(count: number, dedupe: DedupeRule): number {
  if (count === 0) return 0;
  if (dedupe === "all") return count;
  return 1;
}

function maxMatches(left: SideTally, right: SideTally, joinType: JoinType, dedupe: DedupeRule): number {
  let max = 0;
  for (const [key, leftCount] of left.counts) {
    const rightCount = right.counts.get(key) ?? 0;
    const produced =
      rightCount > 0 ? leftCount * selectedCount(rightCount, dedupe) : joinType === "inner" ? 0 : leftCount;
    if (produced > max) max = produced;
  }
  if (joinType === "full") {
    for (const [key, rightCount] of right.counts) {
      if (left.counts.has(key)) continue;
      const produced = selectedCount(rightCount, dedupe);
      if (produced > max) max = produced;
    }
    if (right.nullKeys > 0 && max < 1) max = 1;
  }
  if (joinType !== "inner" && left.nullKeys > 0 && max < 1) max = 1;
  return max;
}

function sideQuality(side: SideTally): MergeSideQuality {
  return {
    rows: side.rows,
    matchedRows: side.matchedRows,
    matchPercent: matchPercent(side.matchedRows, side.rows),
    unmatchedRows: side.rows - side.matchedRows,
    unmatchedKeys: side.unmatchedKeys,
    distinctKeys: side.counts.size,
    duplicateKeys: duplicateKeys(side.counts),
    nullKeys: side.nullKeys,
    emptyKeys: side.emptyKeys,
  };
}

/** Collect match, key, and fan-out facts while the join reads each row. */
export function createQualityCollector(): QualityCollector {
  const left = freshSide();
  const right = freshSide();
  const matchedKeys = new Set<string>();

  return {
    observeRight(key, empty) {
      remember(right, key, empty);
    },
    observeLeft(key, empty, matched) {
      remember(left, key, empty);
      if (key === null) return;
      if (matched) {
        left.matchedRows += 1;
        matchedKeys.add(key);
        return;
      }
      addUnmatchedKey(left, formatJoinKey(key));
    },
    finish(outputRows, input) {
      for (const key of matchedKeys) {
        right.matchedRows += right.counts.get(key) ?? 0;
      }
      for (const key of right.counts.keys()) {
        if (matchedKeys.has(key)) continue;
        addUnmatchedKey(right, formatJoinKey(key));
      }
      const fanOut = ratio(outputRows, left.rows);
      const maxRatio = input.guard?.maxRatio ?? DEFAULT_FAN_OUT_RATIO;
      let manyToMany = false;
      for (const [key, leftCount] of left.counts) {
        const rightCount = right.counts.get(key) ?? 0;
        if (leftCount > 1 && rightCount > 1) manyToMany = true;
      }
      const reasons: string[] = [];
      if (fanOut !== null && fanOut > maxRatio) {
        reasons.push(`The fan-out ratio is ${formatRatio(fanOut)}. The limit is ${formatRatio(maxRatio)}.`);
      }
      if (manyToMany) reasons.push("A key matches many rows on both sides.");
      return {
        left: sideQuality(left),
        right: sideQuality(right),
        fanOut,
        maxMatchesPerKey: maxMatches(left, right, input.joinType, input.dedupe),
        outputRows,
        leftRows: left.rows,
        guard: {
          blocked: reasons.length > 0,
          maxRatio,
          fanOut,
          manyToMany,
          reasons,
        },
      };
    },
  };
}
