import type { AdapterQuery, DataAdapter } from "@dash/core";
import { MergeExecutionError } from "./errors.ts";
import type { MergeEngineChoice } from "./spec.ts";

/** Use DuckDB when the input has more rows than this. `auto` uses this limit. */
export const DEFAULT_DUCKDB_ROW_THRESHOLD = 10_000;

/** DuckDB buffer limit for one merge. The process can use more than this. */
export const DEFAULT_DUCKDB_MEMORY_LIMIT = "256MB";

/** Largest spill file set for one merge. */
export const DEFAULT_DUCKDB_MAX_TEMP = "1GB";

const SIZE_TEXT = /^\d+(?:\.\d+)?(?:KB|MB|GB|TB)$/;

/** Rows in one adapter page. The adapter max limit is 10000. */
export const DEFAULT_MERGE_BATCH_SIZE = 1_000;

/** Largest page the adapter contract accepts. */
export const MAX_MERGE_BATCH_SIZE = 10_000;

/** Default cap for each source and for the output. */
export const DEFAULT_MAX_MERGE_ROWS = 100_000;

export interface MergeExecuteOptions {
  /** Rows in one `query` call. The default is 1000. The max is 10000. */
  batchSize?: number;
  /** Most rows to read from one source. The default is 100000. */
  maxSourceRows?: number;
  /** Most rows to emit. The default is 100000. */
  maxOutputRows?: number;
  /** `auto` picks from the row count. `memory` or `duckdb` forces one engine. */
  engine?: MergeEngineChoice;
  /** `auto` uses DuckDB above this row count. The default is 10000. */
  duckdbRowThreshold?: number;
  /** DuckDB memory limit, such as `256MB`. */
  duckdbMemoryLimit?: string;
  /** Directory for DuckDB spill files. Omit it to use a temporary directory. */
  duckdbTempDirectory?: string;
  /** Largest spill set, such as `1GB`. */
  duckdbMaxTempDirectorySize?: string;
}

export interface ResolvedMergeOptions {
  batchSize: number;
  maxSourceRows: number;
  maxOutputRows: number;
  engine?: MergeEngineChoice;
  duckdbRowThreshold: number;
  duckdbMemoryLimit: string;
  duckdbTempDirectory?: string;
  duckdbMaxTempDirectorySize: string;
}

function positiveInteger(value: number, label: string, max?: number): void {
  const inRange = Number.isInteger(value) && value >= 1 && (max === undefined || value <= max);
  if (inRange) return;
  if (max === undefined) {
    throw new MergeExecutionError(`${label} must be a positive integer.`);
  }
  throw new MergeExecutionError(`${label} must be an integer from 1 to ${max}.`);
}

function sizeOption(value: string | undefined, fallback: string, label: string): string {
  const resolved = value ?? fallback;
  if (SIZE_TEXT.test(resolved)) return resolved;
  throw new MergeExecutionError(`${label} must be a size such as 256MB.`);
}

function tempDirectory(value: string | undefined): string | undefined {
  if (value === undefined) return undefined;
  if (value.trim() !== "" && !value.includes("\0") && !value.includes("\n")) return value;
  throw new MergeExecutionError("duckdbTempDirectory must be a directory path.");
}

/** Fill the batch size, the row caps, and the engine settings. */
export function resolveMergeOptions(options: MergeExecuteOptions | undefined): ResolvedMergeOptions {
  const batchSize = options?.batchSize ?? DEFAULT_MERGE_BATCH_SIZE;
  const maxSourceRows = options?.maxSourceRows ?? DEFAULT_MAX_MERGE_ROWS;
  const maxOutputRows = options?.maxOutputRows ?? DEFAULT_MAX_MERGE_ROWS;
  const duckdbRowThreshold = options?.duckdbRowThreshold ?? DEFAULT_DUCKDB_ROW_THRESHOLD;
  positiveInteger(batchSize, "batchSize", MAX_MERGE_BATCH_SIZE);
  positiveInteger(maxSourceRows, "maxSourceRows");
  positiveInteger(maxOutputRows, "maxOutputRows");
  if (!Number.isInteger(duckdbRowThreshold) || duckdbRowThreshold < 0) {
    throw new MergeExecutionError("duckdbRowThreshold must be an integer of 0 or more.");
  }
  const engine = options?.engine;
  if (engine !== undefined && engine !== "auto" && engine !== "memory" && engine !== "duckdb") {
    throw new MergeExecutionError("engine must be auto, memory, or duckdb.");
  }
  const spillDirectory = tempDirectory(options?.duckdbTempDirectory);
  return {
    batchSize,
    maxSourceRows,
    maxOutputRows,
    ...(engine === undefined ? {} : { engine }),
    duckdbRowThreshold,
    duckdbMemoryLimit: sizeOption(options?.duckdbMemoryLimit, DEFAULT_DUCKDB_MEMORY_LIMIT, "duckdbMemoryLimit"),
    ...(spillDirectory === undefined ? {} : { duckdbTempDirectory: spillDirectory }),
    duckdbMaxTempDirectorySize: sizeOption(
      options?.duckdbMaxTempDirectorySize,
      DEFAULT_DUCKDB_MAX_TEMP,
      "duckdbMaxTempDirectorySize",
    ),
  };
}

/**
 * Read one source in pages.
 * An empty page ends the read. A full cap with more rows throws.
 */
export async function readMergeSource(
  adapter: DataAdapter,
  query: Omit<AdapterQuery, "limit" | "offset">,
  options: ResolvedMergeOptions,
  label: string,
): Promise<Record<string, unknown>[]> {
  const rows: Record<string, unknown>[] = [];
  let offset = 0;
  let seen = 0;
  while (seen < options.maxSourceRows) {
    const limit = Math.min(options.batchSize, options.maxSourceRows - seen);
    const page = await adapter.query({ ...query, limit, offset });
    if (page.rows.length === 0) return rows;
    seen += page.rows.length;
    if (seen > options.maxSourceRows) {
      throw new MergeExecutionError(`Source ${label} has more than ${options.maxSourceRows} rows.`);
    }
    rows.push(...page.rows);
    offset += page.rows.length;
    if (!page.truncated) return rows;
  }
  throw new MergeExecutionError(`Source ${label} has more than ${options.maxSourceRows} rows.`);
}
