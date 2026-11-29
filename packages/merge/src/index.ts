export { formatMergeError, MergeExecutionError, MergeSpecError } from "./errors.ts";
export type { MergeIssue, MergeSpecErrorCode } from "./errors.ts";

export {
  DEFAULT_MAX_MERGE_ROWS,
  DEFAULT_MERGE_BATCH_SIZE,
  MAX_MERGE_BATCH_SIZE,
  executeMerge,
  streamMerge,
} from "./execute.ts";
export type { MergeAdapters, MergeExecuteOptions, MergeResult, MergeStream } from "./execute.ts";

export {
  DEDUPE_RULES,
  JOIN_TYPES,
  KEY_COERCIONS,
  MAX_MERGE_COLUMNS,
  MAX_MERGE_FILTERS,
  MAX_MERGE_KEYS,
  MERGE_SPEC_JSON_SCHEMA,
  VALUE_COERCIONS,
  columnTypeFamily,
  mergeSpecSchema,
  validateMergeSpec,
} from "./spec.ts";
export type {
  DedupeRule,
  JoinType,
  KeyCoercion,
  MergeColumn,
  MergeFilter,
  MergeJoinKey,
  MergeOutputColumn,
  MergeSchemaPair,
  MergeSourceRef,
  MergeSpec,
  MergeSpecInput,
  MergeTypeFamily,
  ValueCoercion,
} from "./spec.ts";

export {
  DEFAULT_MERGE_SAMPLE_ROWS,
  MAX_MERGE_SAMPLE_ROWS,
  MERGE_TOOL_ROW_LIMIT,
  previewMergeSources,
  runMergeSpec,
} from "./tools.ts";
export type {
  MergePreviewInput,
  MergePreviewReader,
  MergePreviewResult,
  MergePreviewSource,
  MergeToolFailure,
  MergeToolResult,
  MergeToolSuccess,
} from "./tools.ts";
