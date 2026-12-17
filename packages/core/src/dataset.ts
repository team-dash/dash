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
  outputSchema: MergeOutputColumn[];
  /** The fan-out limit. Omit it to use the default limit. */
  guard?: MergeFanOutGuard;
}

/**
 * Rows and a schema from `executeMerge` or `streamMerge`, plus the model prompt and spec when the caller has them.
 * `schema`, `rows`, and `rowCount` match `MergeResult`.
 */
export interface MergedDatasetInput {
  name: string;
  description?: string;
  prompt?: string;
  spec?: MergeSpec;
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
  role: "a" | "b";
  dataSourceId: string;
  name: string;
  kind: DataSourceKind;
  resource: string;
}

/** The facts that say where a merged dataset came from. */
export interface DatasetProvenance {
  prompt: string | null;
  spec: MergeSpec | null;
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
