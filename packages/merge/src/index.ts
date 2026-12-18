export { formatMergeError, mergeToolError, MergeExecutionError, MergeSpecError } from "./errors.ts";
export type { MergeIssue, MergeSpecErrorCode, MergeToolError } from "./errors.ts";

export {
  DEFAULT_MAX_MERGE_ROWS,
  DEFAULT_MERGE_BATCH_SIZE,
  MAX_MERGE_BATCH_SIZE,
  executeMerge,
  streamMerge,
} from "./execute.ts";
export { ENGINE_FIELD_TEXT, GUARD_FIELD_TEXT, KEY_COERCION_TEXT, KEY_NORMALIZE_TEXT } from "./agent-text.ts";
export { suggestJoinKeys } from "./suggest-keys.ts";
export type { KeySuggestion, SuggestJoinKeysInput } from "./suggest-keys.ts";
export { locateMergeResource } from "./schema-match.ts";
export { DEFAULT_DUCKDB_MAX_TEMP, DEFAULT_DUCKDB_MEMORY_LIMIT, DEFAULT_DUCKDB_ROW_THRESHOLD } from "./engine.ts";
export { DEFAULT_FAN_OUT_RATIO, MAX_FAN_OUT_RATIO } from "./quality.ts";
export type { MergeAdapters, MergeExecuteOptions, MergePlanAdapters, MergeResult, MergeStream } from "./execute.ts";

export {
  DEDUPE_RULES,
  JOIN_TYPES,
  KEY_COERCIONS,
  MERGE_ENGINE_CHOICES,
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
  KeyNormalize,
  MergeEngineChoice,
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
export type {
  MergeJoinStep,
  MergePlan,
  MergePlanColumn,
  MergePlanFilter,
  MergePlanInput,
  MergePlanSource,
  MergeSchemaMap,
  MergeStep,
  MergeUnionMapping,
  MergeUnionStep,
} from "./plan.ts";
export { isPlanInput, validateMergePlan } from "./plan.ts";
