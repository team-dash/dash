import type { AdapterQuery, DataAdapter } from "@dash/core";
import { MergeExecutionError } from "./errors.ts";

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
}

export interface ResolvedMergeOptions {
  batchSize: number;
  maxSourceRows: number;
  maxOutputRows: number;
}

function positiveInteger(value: number, label: string, max?: number): void {
  const inRange = Number.isInteger(value) && value >= 1 && (max === undefined || value <= max);
  if (inRange) return;
  if (max === undefined) {
    throw new MergeExecutionError(`${label} must be a positive integer.`);
  }
  throw new MergeExecutionError(`${label} must be an integer from 1 to ${max}.`);
}

/** Fill the batch size and the row caps. */
export function resolveMergeOptions(options: MergeExecuteOptions | undefined): ResolvedMergeOptions {
  const batchSize = options?.batchSize ?? DEFAULT_MERGE_BATCH_SIZE;
  const maxSourceRows = options?.maxSourceRows ?? DEFAULT_MAX_MERGE_ROWS;
  const maxOutputRows = options?.maxOutputRows ?? DEFAULT_MAX_MERGE_ROWS;
  positiveInteger(batchSize, "batchSize", MAX_MERGE_BATCH_SIZE);
  positiveInteger(maxSourceRows, "maxSourceRows");
  positiveInteger(maxOutputRows, "maxOutputRows");
  return { batchSize, maxSourceRows, maxOutputRows };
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
