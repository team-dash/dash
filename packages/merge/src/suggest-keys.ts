import type { AdapterColumn } from "@dash/core";
import { columnTypeFamily } from "./schema-match.ts";
import type { KeyCoercion, MergeTypeFamily } from "./spec.ts";
import { mergeJoinKey } from "./values.ts";

/** The most suggestions in one reply. */
export const MAX_KEY_SUGGESTIONS = 8;

/** One ranked join key. `rank` 1 is the best key. `score` is from 0 to 1. */
export interface KeySuggestion {
  left: string;
  right: string;
  score: number;
  rank: number;
  keyCoercion: KeyCoercion;
  nameScore: number;
  typeScore: number;
  /** Distinct keys divided by non-null keys. 0 when the sample has no keys. */
  uniqueness: number;
  /** Shared keys divided by the smaller set. 0 when a sample has no keys. */
  overlap: number;
  reasons: string[];
}

export interface SuggestJoinKeysInput {
  leftColumns: readonly AdapterColumn[];
  rightColumns: readonly AdapterColumn[];
  leftRows?: readonly Record<string, unknown>[];
  rightRows?: readonly Record<string, unknown>[];
  /** The most suggestions to return. The default and the maximum are 8. */
  limit?: number;
}

const NAME_SUFFIX = /(?:id|key|code|uuid|pk|fk)$/;

interface TypeFit {
  score: number;
  coercion: KeyCoercion;
}

/** Map two type families to a coercion the join can use. */
function typeFit(left: MergeTypeFamily, right: MergeTypeFamily): TypeFit | null {
  if (left === right && left !== "unknown") return { score: 1, coercion: "strict" };
  if (left === "unknown" || right === "unknown") return { score: 0.5, coercion: "strict" };
  const pair = new Set([left, right]);
  if (pair.has("number") && pair.has("string")) return { score: 0.72, coercion: "number" };
  if (pair.has("date") && pair.has("string")) return { score: 0.4, coercion: "string" };
  return null;
}

function nameKey(name: string): string {
  return name.toLowerCase().replace(/[^a-z0-9]+/g, "");
}

function stem(name: string): string {
  const key = nameKey(name);
  const stripped = key.replace(NAME_SUFFIX, "");
  return stripped.length >= 2 ? stripped : key;
}

function levenshtein(left: string, right: string): number {
  const rows = left.length + 1;
  const cols = right.length + 1;
  const grid: number[] = Array.from({ length: rows * cols }, () => 0);
  for (let row = 0; row < rows; row += 1) grid[row * cols] = row;
  for (let col = 0; col < cols; col += 1) grid[col] = col;
  for (let row = 1; row < rows; row += 1) {
    for (let col = 1; col < cols; col += 1) {
      const cost = left[row - 1] === right[col - 1] ? 0 : 1;
      const insert = grid[row * cols + (col - 1)]! + 1;
      const remove = grid[(row - 1) * cols + col]! + 1;
      const replace = grid[(row - 1) * cols + (col - 1)]! + cost;
      grid[row * cols + col] = Math.min(insert, remove, replace);
    }
  }
  return grid[rows * cols - 1] ?? 0;
}

/** 1 when the names match. A low score means the names differ. */
export function joinKeyNameScore(left: string, right: string): number {
  const a = nameKey(left);
  const b = nameKey(right);
  if (a.length === 0 || b.length === 0) return 0;
  if (a === b) return 1;
  const leftStem = stem(left);
  const rightStem = stem(right);
  if (leftStem.length >= 2 && leftStem === rightStem) return 0.9;
  const ratio = 1 - levenshtein(a, b) / Math.max(a.length, b.length);
  return ratio >= 0.8 ? ratio : ratio * 0.4;
}

function uniqueColumns(columns: readonly AdapterColumn[]): AdapterColumn[] {
  const counts = new Map<string, number>();
  for (const column of columns) counts.set(column.name, (counts.get(column.name) ?? 0) + 1);
  const seen = new Set<string>();
  const unique: AdapterColumn[] = [];
  for (const column of columns) {
    if (seen.has(column.name) || (counts.get(column.name) ?? 0) !== 1) continue;
    seen.add(column.name);
    unique.push(column);
  }
  return unique;
}

function keySet(
  rows: readonly Record<string, unknown>[],
  column: string,
  coercion: KeyCoercion,
  family: MergeTypeFamily,
): { keys: Set<string>; unique: number } {
  const values: string[] = [];
  for (const row of rows) {
    try {
      const key = mergeJoinKey(row, [column], coercion, [family], "sample");
      if (key !== null) values.push(key);
    } catch {
      // A value that is not a key does not count.
    }
  }
  const keys = new Set(values);
  return { keys, unique: values.length === 0 ? 0 : keys.size / values.length };
}

function overlapRatio(left: ReadonlySet<string>, right: ReadonlySet<string>): number {
  if (left.size === 0 || right.size === 0) return 0;
  let shared = 0;
  for (const key of left) {
    if (right.has(key)) shared += 1;
  }
  return shared / Math.min(left.size, right.size);
}

function round3(value: number): number {
  return Math.round(value * 1000) / 1000;
}

/**
 * Rank likely join keys for two resources.
 * The score uses the column names, the type families, and the sampled values.
 * Dash does not read a new source here. The caller passes the schema and the sample.
 */
export function suggestJoinKeys(input: SuggestJoinKeysInput): KeySuggestion[] {
  const limit = Math.min(Math.max(input.limit ?? MAX_KEY_SUGGESTIONS, 1), MAX_KEY_SUGGESTIONS);
  const leftRows = input.leftRows ?? [];
  const rightRows = input.rightRows ?? [];
  const sampled = leftRows.length > 0 && rightRows.length > 0;
  const ranked: KeySuggestion[] = [];

  for (const left of uniqueColumns(input.leftColumns)) {
    const leftFamily = columnTypeFamily(left.type);
    for (const right of uniqueColumns(input.rightColumns)) {
      const rightFamily = columnTypeFamily(right.type);
      const types = typeFit(leftFamily, rightFamily);
      if (!types) continue;
      const nameScore = joinKeyNameScore(left.name, right.name);
      const leftKeys = sampled ? keySet(leftRows, left.name, types.coercion, leftFamily) : { keys: new Set<string>(), unique: 0 };
      const rightKeys = sampled ? keySet(rightRows, right.name, types.coercion, rightFamily) : { keys: new Set<string>(), unique: 0 };
      const overlap = sampled ? overlapRatio(leftKeys.keys, rightKeys.keys) : 0;
      if (nameScore < 0.72 && overlap < 0.5) continue;
      const uniqueness = sampled ? (leftKeys.unique + rightKeys.unique) / 2 : 0;
      const score = sampled
        ? 0.34 * nameScore + 0.28 * types.score + 0.18 * uniqueness + 0.2 * overlap
        : 0.62 * nameScore + 0.38 * types.score;
      const reasons: string[] = [];
      if (nameScore === 1) reasons.push("same name");
      else if (nameScore >= 0.72) reasons.push("similar name");
      if (types.coercion === "strict" && leftFamily === rightFamily && leftFamily !== "unknown") reasons.push("same type");
      else reasons.push("compatible types");
      if (sampled && uniqueness >= 0.9) reasons.push("unique values");
      if (sampled && overlap >= 0.5) reasons.push("shared values");
      ranked.push({
        left: left.name,
        right: right.name,
        score: round3(score),
        rank: 0,
        keyCoercion: types.coercion,
        nameScore: round3(nameScore),
        typeScore: round3(types.score),
        uniqueness: round3(uniqueness),
        overlap: round3(overlap),
        reasons,
      });
    }
  }

  ranked.sort((a, b) => b.score - a.score || a.left.localeCompare(b.left) || a.right.localeCompare(b.right));
  return ranked.slice(0, limit).map((item, index) => ({ ...item, rank: index + 1 }));
}
