import type {
  DedupeRule as CoreDedupeRule,
  JoinType as CoreJoinType,
  KeyCoercion as CoreKeyCoercion,
  MergeColumn as CoreMergeColumn,
  MergeFilter as CoreMergeFilter,
  MergeJoinKey as CoreMergeJoinKey,
  MergeOutputColumn as CoreMergeOutputColumn,
  MergeSourceRef as CoreMergeSourceRef,
  MergeSpec as CoreMergeSpec,
  ValueCoercion as CoreValueCoercion,
} from "@dash/core";
import type {
  DedupeRule,
  JoinType,
  KeyCoercion,
  MergeColumn,
  MergeFilter,
  MergeJoinKey,
  MergeOutputColumn,
  MergeSourceRef,
  MergeSpec,
  ValueCoercion,
} from "./spec.ts";

type Equal<A, B> =
  (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false;

type Assert<T extends true> = T;

type _join = Assert<Equal<CoreJoinType, JoinType>>;
type _keyCoercion = Assert<Equal<CoreKeyCoercion, KeyCoercion>>;
type _dedupe = Assert<Equal<CoreDedupeRule, DedupeRule>>;
type _coerce = Assert<Equal<CoreValueCoercion, ValueCoercion>>;
type _source = Assert<Equal<CoreMergeSourceRef, MergeSourceRef>>;
type _key = Assert<Equal<CoreMergeJoinKey, MergeJoinKey>>;
type _column = Assert<Equal<CoreMergeColumn, MergeColumn>>;
type _filter = Assert<Equal<CoreMergeFilter, MergeFilter>>;
type _output = Assert<Equal<CoreMergeOutputColumn, MergeOutputColumn>>;
type _spec = Assert<Equal<CoreMergeSpec, MergeSpec>>;
