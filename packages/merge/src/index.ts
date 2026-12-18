export { formatMergeError, mergeToolError, MergeExecutionError, MergeSpecError } from "./errors.ts";
export type { MergeIssue, MergeSpecErrorCode, MergeToolError } from "./errors.ts";

export {
  DEFAULT_MAX_MERGE_ROWS,
  DEFAULT_MERGE_BATCH_SIZE,
  MAX_MERGE_BATCH_SIZE,
  executeMerge,
  streamMerge,
} from "./execute.ts";
export { DEFAULT_FAN_OUT_RATIO, MAX_FAN_OUT_RATIO } from "./quality.ts";
export type { MergeAdapters, MergeExecuteOptions, MergePlanAdapters, MergeResult, MergeStream } from "./execute.ts";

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
