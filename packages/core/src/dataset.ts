import type { DataSourceKind, FilterOperator } from "./adapter.ts";

/**
 * The row cap matches `DEFAULT_MAX_MERGE_ROWS` in `@dash/merge`.
 * `@dash/core` does not import that package. The merge package already imports `@dash/core`.
 */
export const MAX_MERGED_DATASET_ROWS = 100_000;

/** The most output columns. This matches `MAX_MERGE_COLUMNS`. */
export const MAX_MERGED_DATASET_COLUMNS = 64;

/** The most characters in one string cell. */
export const MAX_MERGED_CELL_TEXT = 1_000;

/** The most characters in a model prompt stored with an import. */
export const MAX_MERGED_PROMPT_TEXT = 8_000;

/** The most join keys. This matches `MAX_MERGE_KEYS`. */
export const MAX_MERGE_KEYS = 8;

/** The most filters. This matches `MAX_MERGE_FILTERS`. */
export const MAX_MERGE_FILTERS = 32;

/** The most sources in one version 2 plan. */
export const MAX_MERGE_SOURCES = 8;

/** The most steps in one version 2 plan. */
export const MAX_MERGE_STEPS = 8;

/** The default provenance column on a union step. */
export const DEFAULT_PROVENANCE_COLUMN = "_source";

/** The default number of rows in one preview page. */
export const DATASET_PAGE_SIZE = 100;

/** The most rows that one preview page returns. */
export const DATASET_PAGE_MAX = 200;

/** The most people in the list of one dataset that has `people` visibility. */
export const MAX_DATASET_PEOPLE = 100;

/**
 * Who can see a dataset.
 * - `workspace`: each person with access to the workspace that owns the dataset.
 * - `organization`: each account in the organization, from each workspace.
 * - `people`: the creator and the people in `userIds`, from each workspace.
 *   The managers of the owner workspace also see the dataset in that workspace.
 */
export const DATASET_VISIBILITIES = ["workspace", "organization", "people"] as const;

export const JOIN_TYPES = ["inner", "left", "full"] as const;
export const KEY_COERCIONS = ["strict", "string", "number"] as const;
export const DEDUPE_RULES = ["all", "first", "last"] as const;
export const VALUE_COERCIONS = ["string", "number", "boolean", "date"] as const;

export type DatasetVisibilityKind = (typeof DATASET_VISIBILITIES)[number];
export type JoinType = (typeof JOIN_TYPES)[number];
export type KeyCoercion = (typeof KEY_COERCIONS)[number];

/**
 * Text changes for a join key.
 * Dash trims first, then uses lower case.
 * Omit the object to keep the key text.
 */
export interface KeyNormalize {
  /** Remove space at the start and the end of each key. */
  trim?: boolean;
  /** Compare the key in lower case. */
  lower?: boolean;
}

export type DedupeRule = (typeof DEDUPE_RULES)[number];
export type ValueCoercion = (typeof VALUE_COERCIONS)[number];

/** One side of a merge. The shape matches `MergeSourceRef` in `@dash/merge`. */
export interface MergeSourceRef {
  dataSourceId: string;
  /** An `AdapterQuery` resource name, such as `public.orders`. */
  resource: string;
}

/** One join key. `left` is a column on source A. `right` is a column on source B. */
export interface MergeJoinKey {
  left: string;
  right: string;
}

/** One output column. The shape matches `MergeColumn` in `@dash/merge`. */
export interface MergeColumn {
  output: string;
  source: "a" | "b";
  column: string;
  coerce?: ValueCoercion;
}

/** One filter. `op` is a `FilterOperator` from `@dash/core`. */
export interface MergeFilter {
  source: "a" | "b";
  column: string;
  op: FilterOperator;
  value: unknown;
}

/** One column of `MergeResult.schema`. */
export interface MergeOutputColumn {
  name: string;
  type: string;
  nullable: boolean;
}

/** The fan-out limit for one merge. Omit it to use 1.5. */
export interface MergeFanOutGuard {
  /** The largest output-rows / left-rows ratio. A larger ratio blocks the save. */
  maxRatio?: number;
}

/** Key and match counts for one side of a merge. */
export interface MergeSideQuality {
  rows: number;
  matchedRows: number;
  /** The percent of rows that have a match. Null when this side has no rows. */
  matchPercent: number | null;
  unmatchedRows: number;
  /** Unmatched keys. A null key is not in this list. The list is short. */
  unmatchedKeys: string[];
  distinctKeys: number;
  /** Keys that occur on more than one row. */
  duplicateKeys: number;
  nullKeys: number;
  /** Rows whose key text is blank. */
  emptyKeys: number;
}

/** The fan-out check for one merge. `blocked` is true when the save must wait. */
export interface MergeGuardResult {
  blocked: boolean;
  maxRatio: number;
  fanOut: number | null;
  manyToMany: boolean;
  reasons: string[];
}

/** Row counts for one union step. */
export interface MergeUnionReport {
  inputs: { name: string; rows: number }[];
  outputRows: number;
  droppedRows: number;
}

/**
 * Quality for one step of a version 2 plan.
 * A join step sets `join`. A union step sets `union`.
 */
export interface MergeStepReport {
  name: string;
  op: "join" | "union";
  /** Present for a join step. This object omits `steps`. */
  join?: MergeQuality;
  /** Present for a union step. */
  union?: MergeUnionReport;
}

/** Match, key, and fan-out facts for one merge. */
export interface MergeQuality {
  left: MergeSideQuality;
  right: MergeSideQuality;
  /** Output rows divided by left rows. Null when the left side has no rows. */
  fanOut: number | null;
  maxMatchesPerKey: number;
  outputRows: number;
  leftRows: number;
  guard: MergeGuardResult;
  /** One report for each step. A two-source spec omits this. */
  steps?: MergeStepReport[];
}

/** The same object as `MergedColumn`. */
export type MergedColumn = MergeOutputColumn;

/**
 * The spec a model writes.
 * The fields match `MergeSpec` in `@dash/merge`.
 */
export interface MergeSpec {
  sourceA: MergeSourceRef;
  sourceB: MergeSourceRef;
  joinType: JoinType;
  keys: MergeJoinKey[];
  columns: MergeColumn[];
  filters: MergeFilter[];
  dedupe: DedupeRule;
  keyCoercion: KeyCoercion;
  /** Text changes for the join keys. Omit it to keep the key text. */
  keyNormalize?: KeyNormalize;
  outputSchema: MergeOutputColumn[];
  /** The fan-out limit. Omit it to use the default limit. */
  guard?: MergeFanOutGuard;
  /** `auto` picks the engine from the row count. Omit it to use auto. */
  engine?: "auto" | "memory" | "duckdb";
}

/** One named source in a version 2 plan. */
export interface MergePlanSource {
  alias: string;
  dataSourceId: string;
  /** An `AdapterQuery` resource name, such as `public.orders`. */
  resource: string;
}

/** One output column of a join step. `from` is a source alias or an earlier step name. */
export interface MergePlanColumn {
  output: string;
  from: string;
  column: string;
  coerce?: ValueCoercion;
}

/** One filter on a join step. `from` is a source alias or an earlier step name. */
export interface MergePlanFilter {
  from: string;
  column: string;
  op: FilterOperator;
  value: unknown;
}

/** One input column in a union mapping. */
export interface MergeUnionBinding {
  input: string;
  column: string;
}

/** One output column of a union step. Omit an input to store null for that input. */
export interface MergeUnionMapping {
  output: string;
  from: MergeUnionBinding[];
  coerce?: ValueCoercion;
}

/** One join in a version 2 plan. Later steps use `as` to name this result. */
export interface MergeJoinStep {
  op: "join";
  /** Name later steps use. The last step can omit it. */
  as?: string;
  left: string;
  right: string;
  joinType: JoinType;
  keys: MergeJoinKey[];
  columns: MergePlanColumn[];
  filters: MergePlanFilter[];
  dedupe: DedupeRule;
  keyCoercion: KeyCoercion;
  /** Text changes for the join keys. Omit it to keep the key text. */
  keyNormalize?: KeyNormalize;
  /** The fan-out limit for this step. Omit it to use the default limit. */
  guard?: MergeFanOutGuard;
}

/**
 * One union in a version 2 plan.
 * Rows stack in input order. Columns align by name when `mapping` is omitted.
 */
export interface MergeUnionStep {
  op: "union";
  /** Name later steps use. The last step can omit it. */
  as?: string;
  inputs: string[];
  /** Explicit column map. Omit it to align columns by name. */
  mapping?: MergeUnionMapping[];
  /**
   * Column that stores the input name.
   * The default name is `_source`. `false` omits the column.
   */
  provenance: string | false;
  dedupe: DedupeRule;
}

/** One step of a version 2 plan. Steps run in order. */
export type MergeStep = MergeJoinStep | MergeUnionStep;

/**
 * A version 2 merge spec.
 * `sources` names two or more inputs. `steps` joins or stacks them in order.
 */
export interface MergePlan {
  version: 2;
  sources: MergePlanSource[];
  steps: MergeStep[];
  outputSchema: MergeOutputColumn[];
  /** `auto` picks the engine from the row count. Omit it to use auto. */
  engine?: "auto" | "memory" | "duckdb";
}

/** True when the spec is a version 2 plan. A two-source spec returns false. */
export function isMergePlan(spec: MergeSpec | MergePlan): spec is MergePlan {
  return "version" in spec && spec.version === 2;
}

/**
 * Rows and a schema from `executeMerge` or `streamMerge`, plus the model prompt and spec when the caller has them.
 * `schema`, `rows`, and `rowCount` match `MergeResult`.
 */
export interface MergedDatasetInput {
  name: string;
  description?: string;
  prompt?: string;
  spec?: MergeSpec | MergePlan;
  schema: MergeOutputColumn[];
  rows: Record<string, unknown>[];
  /** Must equal `rows.length` when the caller sets it. */
  rowCount?: number;
  /** True when the caller stopped before the last row. */
  truncated?: boolean;
}

/** The import reply a model can read. The link opens this dataset in the Datasets tab. */
export interface DatasetImportSummary {
  id: string;
  name: string;
  rowCount: number;
  schema: MergeOutputColumn[];
  url: string;
}

/** A data source as it was at import time. */
export interface DatasetSourceRef {
  /** `a` or `b` for a two-source spec. An alias for a version 2 plan. */
  role: string;
  dataSourceId: string;
  name: string;
  kind: DataSourceKind;
  resource: string;
}

/** The facts that say where a merged dataset came from. */
export interface DatasetProvenance {
  prompt: string | null;
  spec: MergeSpec | MergePlan | null;
  sources: DatasetSourceRef[];
  createdAt: string;
}

/** The access rule of one dataset. `userIds` is empty unless `kind` is `people`. */
export interface DatasetVisibility {
  kind: DatasetVisibilityKind;
  userIds: string[];
}

/** A stored dataset. The record has no rows. */
export interface DatasetRecord {
  id: string;
  workspaceId: string;
  name: string;
  description: string;
  origin: "merged";
  rowCount: number;
  truncated: boolean;
  schema: MergeOutputColumn[];
  provenance: DatasetProvenance;
  /** Present when the merge run stored quality facts. */
  quality?: MergeQuality;
  createdAt: string;
  createdBy: string;
  visibility: DatasetVisibility;
  /** True when the person who reads this record can change its visibility. */
  canManage: boolean;
  /**
   * True when a source-update event can queue a refresh of this dataset.
   * A missing stored field reads as false.
   */
  autoRefreshOnSourceUpdate: boolean;
}

/** One page of stored rows. */
export interface DatasetPage {
  schema: MergeOutputColumn[];
  rows: Record<string, unknown>[];
  offset: number;
  limit: number;
  rowCount: number;
  truncated: boolean;
}
