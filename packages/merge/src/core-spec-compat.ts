import type {
  DedupeRule as CoreDedupeRule,
  JoinType as CoreJoinType,
  KeyCoercion as CoreKeyCoercion,
  KeyNormalize as CoreKeyNormalize,
  MergeColumn as CoreMergeColumn,
  MergeFilter as CoreMergeFilter,
  MergeJoinKey as CoreMergeJoinKey,
  MergeOutputColumn as CoreMergeOutputColumn,
  MergeSourceRef as CoreMergeSourceRef,
  MergePlan as CoreMergePlan,
  MergePlanColumn as CoreMergePlanColumn,
  MergePlanSource as CoreMergePlanSource,
  MergeSpec as CoreMergeSpec,
  MergeStep as CoreMergeStep,
  MergeUnionStep as CoreMergeUnionStep,
  ValueCoercion as CoreValueCoercion,
} from "@dash/core";
import type {
  DedupeRule,
  JoinType,
  KeyCoercion,
  KeyNormalize,
  MergeColumn,
  MergeFilter,
  MergeJoinKey,
  MergeOutputColumn,
  MergeSourceRef,
  MergeSpec,
  ValueCoercion,
} from "./spec.ts";
import type { MergePlan, MergePlanColumn, MergePlanSource, MergeStep, MergeUnionStep } from "./plan.ts";

type Equal<A, B> =
  (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false;

type Assert<T extends true> = T;

type _join = Assert<Equal<CoreJoinType, JoinType>>;
type _keyCoercion = Assert<Equal<CoreKeyCoercion, KeyCoercion>>;
type _keyNormalize = Assert<Equal<CoreKeyNormalize, KeyNormalize>>;
type _dedupe = Assert<Equal<CoreDedupeRule, DedupeRule>>;
type _coerce = Assert<Equal<CoreValueCoercion, ValueCoercion>>;
type _source = Assert<Equal<CoreMergeSourceRef, MergeSourceRef>>;
type _key = Assert<Equal<CoreMergeJoinKey, MergeJoinKey>>;
type _column = Assert<Equal<CoreMergeColumn, MergeColumn>>;
type _filter = Assert<Equal<CoreMergeFilter, MergeFilter>>;
type _output = Assert<Equal<CoreMergeOutputColumn, MergeOutputColumn>>;
type _spec = Assert<Equal<CoreMergeSpec, MergeSpec>>;
type _plan = Assert<Equal<CoreMergePlan, MergePlan>>;
type _planSource = Assert<Equal<CoreMergePlanSource, MergePlanSource>>;
type _planColumn = Assert<Equal<CoreMergePlanColumn, MergePlanColumn>>;
type _step = Assert<Equal<CoreMergeStep, MergeStep>>;
type _union = Assert<Equal<CoreMergeUnionStep, MergeUnionStep>>;
