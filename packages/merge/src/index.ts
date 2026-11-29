export { MergeExecutionError, MergeSpecError } from "./errors.ts";
export type { MergeIssue, MergeSpecErrorCode } from "./errors.ts";

export {
  DEFAULT_MAX_MERGE_ROWS,
  DEFAULT_MERGE_BATCH_SIZE,
  MAX_MERGE_BATCH_SIZE,
  executeMerge,
  streamMerge,
} from "./execute.ts";
export type { MergeAdapters, MergeExecuteOptions, MergeResult, MergeStream } from "./execute.ts";

export { MERGE_DRAFT_JSON_SCHEMA, generateMergeSpec } from "./generate.ts";
export type { GenerateMergeSpecInput, LlmClient, LlmRequest, LlmResponse } from "./generate.ts";

export {
  DEDUPE_RULES,
  JOIN_TYPES,
  KEY_COERCIONS,
  MAX_MERGE_COLUMNS,
  MAX_MERGE_FILTERS,
  MAX_MERGE_KEYS,
  MAX_MERGE_PROMPT_CHARS,
  VALUE_COERCIONS,
  columnTypeFamily,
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
