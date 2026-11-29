import { QueryValidationError, type AdapterQueryResult, type AdapterSchema, type DataAdapter } from "@dash/core";
import { formatMergeError, MergeExecutionError, MergeSpecError, type MergeIssue, type MergeSpecErrorCode } from "./errors.ts";
import { executeMerge, type MergeExecuteOptions } from "./execute.ts";
import {
  MERGE_SPEC_JSON_SCHEMA,
  explainMergeResource,
  type MergeOutputColumn,
  type MergeSourceRef,
  type MergeSpecInput,
  validateMergeSpec,
} from "./spec.ts";

/** Sample rows in one inspect call. */
export const DEFAULT_MERGE_SAMPLE_ROWS = 5;

/** The most sample rows one inspect call returns. */
export const MAX_MERGE_SAMPLE_ROWS = 20;

/** Rows `merge_data` returns to the model. A larger merge must use a filter. */
export const MERGE_TOOL_ROW_LIMIT = 1_000;

export interface MergePreviewSource {
  dataSourceId: string;
  resource: string;
  schema: AdapterSchema;
  sample: AdapterQueryResult;
}

export interface MergeToolSuccess {
  ok: true;
  schema: MergeOutputColumn[];
  rows: Record<string, unknown>[];
  rowCount: number;
}

export interface MergeToolFailure {
  ok: false;
  code: MergeSpecErrorCode | "failed";
  message: string;
  issues: MergeIssue[];
}

export type MergeToolResult = MergeToolSuccess | MergeToolFailure;

export interface MergePreviewSuccess {
  ok: true;
  sourceA: MergePreviewSource;
  sourceB: MergePreviewSource;
  /** JSON Schema for the object `merge_data` accepts. */
  mergeSpecSchema: unknown;
}

export type MergePreviewResult = MergePreviewSuccess | MergeToolFailure;

export interface MergePreviewInput {
  sourceA: MergeSourceRef;
  sourceB: MergeSourceRef;
  sampleSize?: number;
}

export interface MergePreviewReader {
  schema(dataSourceId: string): Promise<AdapterSchema>;
  sample(dataSourceId: string, resource: string, limit: number): Promise<AdapterQueryResult>;
}

function failure(code: MergeToolFailure["code"], message: string, issues: MergeIssue[] = []): MergeToolFailure {
  return { ok: false, code, message, issues };
}

function specFailure(error: MergeSpecError): MergeToolFailure {
  return failure(error.code, formatMergeError(error), [...error.issues]);
}

/** Hide driver text. A connection string must not reach the model. */
function readFailure(error: unknown, label: string): MergeToolFailure {
  if (error instanceof MergeSpecError) return specFailure(error);
  if (error instanceof QueryValidationError) {
    return failure("invalid", error.message, [{ path: "", message: error.message }]);
  }
  if (error instanceof Error && error.message === "Data source not found") {
    const message = `${label} was not found. Call list_data_sources and use one of those ids.`;
    return failure("failed", message, [{ path: "dataSourceId", message }]);
  }
  return failure("failed", `${label} could not be read. Check the data source id and the resource name.`);
}

function sampleLimit(value: number | undefined): number | MergeToolFailure {
  if (value === undefined) return DEFAULT_MERGE_SAMPLE_ROWS;
  if (!Number.isInteger(value) || value < 1 || value > MAX_MERGE_SAMPLE_ROWS) {
    const message = `sampleSize must be an integer from 1 to ${MAX_MERGE_SAMPLE_ROWS}.`;
    return failure("invalid", message, [{ path: "sampleSize", message }]);
  }
  return value;
}

/**
 * Read both schemas and a few rows. The model uses this before it writes a spec.
 * The result includes the JSON Schema for `merge_data`.
 */
export async function previewMergeSources(input: MergePreviewInput, reader: MergePreviewReader): Promise<MergePreviewResult> {
  const limit = sampleLimit(input.sampleSize);
  if (typeof limit !== "number") return limit;
  const sampleRows: number = limit;

  async function one(
    source: MergeSourceRef,
    side: "a" | "b",
    label: string,
  ): Promise<MergePreviewSource | MergeToolFailure> {
    let schema: AdapterSchema;
    try {
      schema = await reader.schema(source.dataSourceId);
    } catch (error) {
      return readFailure(error, label);
    }
    const problem = explainMergeResource(schema, source.resource, side);
    if (problem) {
      const path = side === "a" ? "sourceA.resource" : "sourceB.resource";
      return failure(problem.code, problem.message, [{ path, message: problem.message }]);
    }
    let sample: AdapterQueryResult;
    try {
      sample = await reader.sample(source.dataSourceId, source.resource, sampleRows);
    } catch (error) {
      return readFailure(error, label);
    }
    return { dataSourceId: source.dataSourceId, resource: source.resource, schema, sample };
  }

  const sourceA = await one(input.sourceA, "a", "Source A");
  if ("ok" in sourceA) return sourceA;
  const sourceB = await one(input.sourceB, "b", "Source B");
  if ("ok" in sourceB) return sourceB;
  return {
    ok: true,
    sourceA,
    sourceB,
    mergeSpecSchema: MERGE_SPEC_JSON_SCHEMA,
  };
}

/**
 * Check a model spec and run it. A bad spec returns issues and does not throw.
 * The model can fix the spec and call the tool again.
 */
export async function runMergeSpec(
  input: unknown,
  open: (dataSourceId: string) => Promise<DataAdapter>,
  options?: MergeExecuteOptions,
): Promise<MergeToolResult> {
  let sourceIds: { a: string; b: string };
  try {
    // Check the shape first. Keep the model object so the engine can derive the output schema.
    const spec = validateMergeSpec(input);
    sourceIds = { a: spec.sourceA.dataSourceId, b: spec.sourceB.dataSourceId };
  } catch (error) {
    if (error instanceof MergeSpecError) return specFailure(error);
    throw error;
  }

  let adapters: { a: DataAdapter; b: DataAdapter };
  try {
    const [a, b] = await Promise.all([open(sourceIds.a), open(sourceIds.b)]);
    adapters = { a, b };
  } catch (error) {
    return readFailure(error, "A data source");
  }

  try {
    const result = await executeMerge(input as MergeSpecInput, adapters, options);
    return { ok: true, schema: result.schema, rows: result.rows, rowCount: result.rowCount };
  } catch (error) {
    if (error instanceof MergeSpecError) return specFailure(error);
    if (error instanceof MergeExecutionError) {
      return failure("failed", formatMergeError(error));
    }
    return failure("failed", "The merge could not run. Check the data source ids and the resource names.");
  }
}
