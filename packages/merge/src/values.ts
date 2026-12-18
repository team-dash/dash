import type { KeyNormalize } from "@dash/core";
import { MergeExecutionError } from "./errors.ts";
import type { KeyCoercion, MergeTypeFamily, ValueCoercion } from "./spec.ts";

const NUMBER_TEXT = /^-?(?:0|[1-9]\d*)(?:\.\d+)?$/;
const MAX_SAFE = BigInt(Number.MAX_SAFE_INTEGER);

function assertScalar(value: unknown, label: string): void {
  if (Array.isArray(value) || (value !== null && typeof value === "object" && !(value instanceof Date))) {
    throw new MergeExecutionError(`${label} is not a scalar.`);
  }
}

function canonicalNumber(value: number | bigint, label: string): string {
  if (typeof value === "bigint") return value.toString();
  if (!Number.isFinite(value)) {
    throw new MergeExecutionError(`${label} is not a finite number.`);
  }
  return String(value);
}

/**
 * One decimal spelling for a number key.
 * `10.50` and `10.5` match. The text does not pass through a binary float.
 */
function canonicalDecimalText(text: string): string | null {
  const match = /^(-?)(0|[1-9]\d*)(?:\.(\d+))?$/.exec(text.trim());
  if (!match) return null;
  const negative = match[1] === "-";
  const whole = match[2] ?? "0";
  const fraction = (match[3] ?? "").replace(/0+$/, "");
  if (whole === "0" && fraction === "") return "0";
  const body = fraction.length === 0 ? whole : `${whole}.${fraction}`;
  return negative ? `-${body}` : body;
}

function strictNumberKey(value: unknown, label: string): string {
  if (typeof value === "bigint") return value.toString();
  if (typeof value === "number") {
    if (!Number.isFinite(value)) {
      throw new MergeExecutionError(`${label} is not a finite number.`);
    }
    return canonicalDecimalText(String(value)) ?? String(value);
  }
  if (typeof value === "string") {
    const text = canonicalDecimalText(value);
    if (text !== null) return text;
  }
  throw new MergeExecutionError(
    `${label} has type ${runtimeFamily(value)}. The schema type is number. Set keyCoercion to string or number.`,
  );
}

function canonicalDate(value: unknown, label: string): string {
  assertScalar(value, label);
  const date = value instanceof Date ? value : typeof value === "string" || typeof value === "number" ? new Date(value) : null;
  if (!date || Number.isNaN(date.getTime())) {
    throw new MergeExecutionError(`${label} is not a date.`);
  }
  return date.toISOString();
}

function runtimeFamily(value: unknown): MergeTypeFamily {
  if (value instanceof Date) return "date";
  if (typeof value === "number" || typeof value === "bigint") return "number";
  if (typeof value === "string") return "string";
  if (typeof value === "boolean") return "boolean";
  return "unknown";
}

/** Parse a key or a cell as a finite number. */
export function parseMergeNumber(value: unknown, label: string): number {
  assertScalar(value, label);
  if (typeof value === "number") {
    if (!Number.isFinite(value)) {
      throw new MergeExecutionError(`${label} is not a finite number.`);
    }
    return value;
  }
  if (typeof value === "bigint") {
    if (value > MAX_SAFE || value < -MAX_SAFE) {
      throw new MergeExecutionError(`${label} is too large for a number.`);
    }
    return Number(value);
  }
  if (typeof value === "string" && NUMBER_TEXT.test(value.trim())) {
    const parsed = Number(value.trim());
    if (Number.isFinite(parsed)) return parsed;
  }
  if (value instanceof Date) {
    const time = value.getTime();
    if (!Number.isNaN(time)) return time;
  }
  throw new MergeExecutionError(`${label} is not a number.`);
}

function parseBoolean(value: unknown, label: string): boolean {
  assertScalar(value, label);
  if (typeof value === "boolean") return value;
  if (value === 0 || value === 1) return value === 1;
  if (typeof value === "string") {
    const text = value.trim().toLowerCase();
    if (text === "true") return true;
    if (text === "false") return false;
  }
  throw new MergeExecutionError(`${label} is not a boolean.`);
}

/** Text form for a cell coercion or a string join key. */
export function mergeString(value: unknown, label: string): string {
  assertScalar(value, label);
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "bigint") return canonicalNumber(value, label);
  if (typeof value === "boolean") return value ? "true" : "false";
  if (value instanceof Date) return canonicalDate(value, label);
  throw new MergeExecutionError(`${label} is not a scalar.`);
}

/**
 * Map key for one row. A null or missing part returns null.
 * A null key does not match another null key.
 */
/**
 * Apply trim, then lower case.
 * A missing object keeps the key text.
 */
export function normalizeKeyText(text: string, normalize: KeyNormalize | undefined): string {
  if (!normalize) return text;
  const trimmed = normalize.trim ? text.trim() : text;
  return normalize.lower ? trimmed.toLowerCase() : trimmed;
}

export function mergeJoinKey(
  row: Record<string, unknown>,
  columns: readonly string[],
  coercion: KeyCoercion,
  families: readonly MergeTypeFamily[],
  sourceLabel: string,
  normalize?: KeyNormalize,
): string | null {
  const parts: string[] = [];
  for (let index = 0; index < columns.length; index += 1) {
    const column = columns[index]!;
    const label = `${sourceLabel} join key \`${column}\``;
    const value = Object.hasOwn(row, column) ? row[column] : undefined;
    if (value === null || value === undefined) return null;
    parts.push(normalizeKeyText(keyPart(value, coercion, families[index] ?? "unknown", label), normalize));
  }
  return JSON.stringify(parts);
}

function strictCanonical(value: unknown, runtime: MergeTypeFamily, label: string): string {
  if (runtime === "number" && (typeof value === "number" || typeof value === "bigint")) {
    return canonicalNumber(value, label);
  }
  if (runtime === "string" && typeof value === "string") return value;
  if (runtime === "boolean" && typeof value === "boolean") return value ? "true" : "false";
  if (runtime === "date") return canonicalDate(value, label);
  throw new MergeExecutionError(`${label} is not a scalar.`);
}

function keyPart(value: unknown, coercion: KeyCoercion, family: MergeTypeFamily, label: string): string {
  assertScalar(value, label);
  if (coercion === "string") return mergeString(value, label);
  if (coercion === "number") return String(parseMergeNumber(value, label));
  // A date column may arrive as a Date or as text. Compare one UTC form.
  if (family === "date") return canonicalDate(value, label);
  // A number column may arrive as a number or as decimal text from the driver.
  if (family === "number") return strictNumberKey(value, label);
  const runtime = runtimeFamily(value);
  if (family !== "unknown" && runtime !== family) {
    throw new MergeExecutionError(
      `${label} has type ${runtime}. The schema type is ${family}. Set keyCoercion to string or number.`,
    );
  }
  const canonical = strictCanonical(value, runtime, label);
  // Unknown families keep the runtime type, so text "1" does not match number 1.
  return family === "unknown" ? `${runtime}:${canonical}` : canonical;
}

/**
 * Cast a union cell to the agreed type.
 * Null stays null. A value that already has the agreed type stays as it is.
 */
export function reconcileMergeValue(
  value: unknown,
  family: MergeTypeFamily,
  coerce: ValueCoercion | undefined,
  label: string,
): unknown {
  if (value === null || value === undefined) return null;
  if (coerce) return coerceMergeValue(value, coerce, label);
  if (family === "unknown" || runtimeFamily(value) === family) return value;
  return coerceMergeValue(value, family, label);
}

/** Apply a column coercion. Null stays null. */
export function coerceMergeValue(value: unknown, coerce: ValueCoercion, label: string): unknown {
  if (value === null || value === undefined) return null;
  if (coerce === "string") return mergeString(value, label);
  if (coerce === "number") return parseMergeNumber(value, label);
  if (coerce === "boolean") return parseBoolean(value, label);
  return canonicalDate(value, label);
}
