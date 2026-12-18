import {
  FILTER_OPERATORS,
  type AdapterColumn,
  type AdapterResource,
  type AdapterSchema,
  type FilterOperator,
  type MergeFanOutGuard,
  QueryValidationError,
  isReservedIdentifier,
  splitResourceName,
} from "@dash/core";
import { z } from "zod";
import { MergeSpecError, type MergeIssue } from "./errors.ts";
import { MAX_FAN_OUT_RATIO } from "./quality.ts";

/** The most join keys in one spec. */
export const MAX_MERGE_KEYS = 8;

/** The most output columns in one spec. */
export const MAX_MERGE_COLUMNS = 64;

/** The most filters in one spec. */
export const MAX_MERGE_FILTERS = 32;

const IDENTIFIER = /^[A-Za-z_][A-Za-z0-9_-]*$/;

export const JOIN_TYPES = ["inner", "left", "full"] as const;
export const KEY_COERCIONS = ["strict", "string", "number"] as const;
export const DEDUPE_RULES = ["all", "first", "last"] as const;
export const VALUE_COERCIONS = ["string", "number", "boolean", "date"] as const;

export type JoinType = (typeof JOIN_TYPES)[number];
export type KeyCoercion = (typeof KEY_COERCIONS)[number];
export type DedupeRule = (typeof DEDUPE_RULES)[number];
export type ValueCoercion = (typeof VALUE_COERCIONS)[number];
export type MergeTypeFamily = ValueCoercion | "unknown";

export interface MergeSourceRef {
  dataSourceId: string;
  /** `AdapterQuery` resource name, such as `public.orders` or `accounts`. */
  resource: string;
}

export interface MergeJoinKey {
  /** Column on source A. */
  left: string;
  /** Column on source B. */
  right: string;
}

export interface MergeColumn {
  /** Name in the merged row. */
  output: string;
  source: "a" | "b";
  /** Column on that source. */
  column: string;
  coerce?: ValueCoercion;
}

export interface MergeFilter {
  source: "a" | "b";
  column: string;
  op: FilterOperator;
  value: unknown;
}

export interface MergeOutputColumn {
  name: string;
  type: string;
  nullable: boolean;
}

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

/** Spec before defaults. `executeMerge` accepts this and fills the rest. */
export interface MergeSpecInput {
  sourceA: MergeSourceRef;
  sourceB: MergeSourceRef;
  joinType: JoinType;
  keys: readonly MergeJoinKey[];
  columns: readonly MergeColumn[];
  filters?: readonly MergeFilter[];
  dedupe?: DedupeRule;
  keyCoercion?: KeyCoercion;
  outputSchema?: readonly MergeOutputColumn[];
  /** The fan-out limit. Omit it to use the default limit. */
  guard?: MergeFanOutGuard;
}

export interface MergeSchemaPair {
  a: AdapterSchema;
  b: AdapterSchema;
}

export interface ResolvedMergeKey {
  left: string;
  right: string;
  leftFamily: MergeTypeFamily;
  rightFamily: MergeTypeFamily;
}

interface DraftIssue extends MergeIssue {
  ambiguous?: boolean;
}

const identifierSchema = z
  .string()
  .regex(IDENTIFIER, "Use a letter or underscore, then letters, digits, _, or -.")
  .refine((name) => !isReservedIdentifier(name), "The name is reserved.");

const jsonScalar = z.union([z.string(), z.number(), z.boolean(), z.null()]);

const sourceSchema = z.strictObject({
  dataSourceId: z
    .string()
    .regex(/^[A-Za-z0-9_-]{1,128}$/, "Use a data source id of letters, digits, _, or -."),
  resource: z.string().min(1, "Name the resource.").max(256, "The resource name is too long."),
});

const keySchema = z.strictObject({
  left: identifierSchema,
  right: identifierSchema,
});

const columnSchema = z.strictObject({
  output: identifierSchema,
  source: z.enum(["a", "b"], "source must be a or b."),
  column: identifierSchema,
  coerce: z.enum(VALUE_COERCIONS, "coerce must be string, number, boolean, or date.").optional(),
});

const filterSchema = z.strictObject({
  source: z.enum(["a", "b"], "source must be a or b."),
  column: identifierSchema,
  op: z.enum(FILTER_OPERATORS, "The filter operator is not supported."),
  value: z.union([jsonScalar, z.array(jsonScalar)]),
});

const outputColumnSchema = z.strictObject({
  name: identifierSchema,
  type: z.string().min(1, "Name the output type.").max(128, "The output type is too long."),
  nullable: z.boolean(),
});

const guardSchema = z.strictObject({
  maxRatio: z
    .number()
    .refine(
      (value) => Number.isFinite(value) && value > 0 && value <= MAX_FAN_OUT_RATIO,
      `The fan-out limit must be a positive number up to ${MAX_FAN_OUT_RATIO}.`,
    )
    .optional(),
});

/** JSON shape for a merge spec. The MCP tools import this schema. */
export const mergeSpecSchema = z.strictObject({
  sourceA: sourceSchema,
  sourceB: sourceSchema,
  joinType: z.enum(JOIN_TYPES, "joinType must be inner, left, or full."),
  keys: z
    .array(keySchema)
    .min(1, "Add at least one join key.")
    .max(MAX_MERGE_KEYS, `Use at most ${MAX_MERGE_KEYS} join keys.`),
  columns: z
    .array(columnSchema)
    .min(1, "Add at least one output column.")
    .max(MAX_MERGE_COLUMNS, `Use at most ${MAX_MERGE_COLUMNS} output columns.`),
  filters: z.array(filterSchema).max(MAX_MERGE_FILTERS, `Use at most ${MAX_MERGE_FILTERS} filters.`).optional(),
  dedupe: z.enum(DEDUPE_RULES, "dedupe must be all, first, or last.").optional(),
  keyCoercion: z.enum(KEY_COERCIONS, "keyCoercion must be strict, string, or number.").optional(),
  outputSchema: z.array(outputColumnSchema).max(MAX_MERGE_COLUMNS).optional(),
  guard: guardSchema.optional(),
});

/** JSON Schema for the spec a model writes. */
export const MERGE_SPEC_JSON_SCHEMA: unknown = mergeSpecSchema.toJSONSchema();

const NUMBER_TYPES = new Set([
  "number",
  "numeric",
  "decimal",
  "int",
  "integer",
  "bigint",
  "smallint",
  "float",
  "double",
  "real",
  "int2",
  "int4",
  "int8",
  "int16",
  "int32",
  "int64",
  "int128",
  "int256",
  "uint8",
  "uint16",
  "uint32",
  "uint64",
  "uint128",
  "uint256",
  "float4",
  "float8",
  "float32",
  "float64",
  "decimal32",
  "decimal64",
  "decimal128",
  "decimal256",
  "money",
]);
const STRING_TYPES = new Set([
  "string",
  "text",
  "varchar",
  "char",
  "character",
  "uuid",
  "objectid",
  "json",
  "jsonb",
  "nvarchar",
  "nchar",
]);
const BOOLEAN_TYPES = new Set(["bool", "boolean"]);

/**
 * Drop ClickHouse `Nullable` and `LowCardinality` wrappers, then drop parameters.
 * Other adapters use the same parameter form, such as `varchar(32)`.
 */
function typeBase(type: string): string {
  let current = type.trim().toLowerCase();
  for (let depth = 0; depth < 4; depth += 1) {
    const wrapped = /^(?:nullable|lowcardinality)\((.*)\)$/.exec(current);
    if (!wrapped?.[1]) break;
    current = wrapped[1].trim();
  }
  return current.replace(/\([^()]*\)$/, "").trim();
}

/** Map an adapter type name to a small family. Unknown types stay `unknown`. */
export function columnTypeFamily(type: string): MergeTypeFamily {
  const base = typeBase(type);
  if (
    base.startsWith("timestamp") ||
    base === "time" ||
    base === "date" ||
    base === "date32" ||
    base === "datetime" ||
    base === "datetime64"
  ) {
    return "date";
  }
  if (base.startsWith("character") || base === "double precision") {
    return base === "double precision" ? "number" : "string";
  }
  if (NUMBER_TYPES.has(base)) return "number";
  if (STRING_TYPES.has(base)) return "string";
  if (BOOLEAN_TYPES.has(base)) return "boolean";
  return "unknown";
}

function resourceKey(resource: AdapterResource): string {
  return resource.namespace ? `${resource.namespace}.${resource.name}` : resource.name;
}

function sourceLabel(side: "a" | "b"): string {
  return side === "a" ? "source A" : "source B";
}

function matchResource(
  schema: AdapterSchema,
  resourceName: string,
  side: "a" | "b",
): { resource: AdapterResource } | { issue: DraftIssue } {
  const path = side === "a" ? "sourceA.resource" : "sourceB.resource";
  const label = sourceLabel(side);
  try {
    splitResourceName(resourceName);
  } catch (error) {
    if (error instanceof QueryValidationError) {
      return { issue: { path, message: error.message } };
    }
    throw error;
  }

  const qualified = schema.resources.filter((resource) => resourceKey(resource) === resourceName);
  if (qualified.length === 1) return { resource: qualified[0]! };
  if (qualified.length > 1) {
    return {
      issue: {
        path,
        message: `Resource \`${resourceName}\` is not unique on ${label}.`,
        ambiguous: true,
      },
    };
  }

  const parts = resourceName.split(".");
  if (parts.length >= 2) {
    const name = parts[parts.length - 1]!;
    const namespace = parts[parts.length - 2]!;
    const pair = schema.resources.filter((resource) => resource.name === name && resource.namespace === namespace);
    if (pair.length === 1) return { resource: pair[0]! };
    if (pair.length > 1) {
      return {
        issue: {
          path,
          message: `Resource \`${resourceName}\` is not unique on ${label}.`,
          ambiguous: true,
        },
      };
    }
  }

  const byName = schema.resources.filter((resource) => resource.name === resourceName);
  if (byName.length === 1) return { resource: byName[0]! };
  if (byName.length > 1) {
    return {
      issue: {
        path,
        message: `Resource \`${resourceName}\` matches more than one resource on ${label}. Use a qualified name.`,
        ambiguous: true,
      },
    };
  }

  const names = schema.resources.map(resourceKey);
  const shown = names.slice(0, 20).join(", ");
  const suffix = names.length > 20 ? " More resources exist." : "";
  const available = shown ? ` The resources are ${shown}.${suffix}` : " This source has no resources.";
  return { issue: { path, message: `Resource \`${resourceName}\` is not in ${label}.${available}` } };
}

function matchColumn(
  resource: AdapterResource,
  columnName: string,
  path: string,
  side: "a" | "b",
): { column: AdapterColumn } | { issue: DraftIssue } {
  const found = resource.columns.filter((column) => column.name === columnName);
  if (found.length === 1) return { column: found[0]! };
  if (found.length === 0) {
    return { issue: { path, message: `Column \`${columnName}\` is not in ${sourceLabel(side)}.` } };
  }
  return {
    issue: {
      path,
      message: `Column \`${columnName}\` is not unique on ${sourceLabel(side)}.`,
      ambiguous: true,
    },
  };
}

function outputType(column: AdapterColumn | undefined, coerce: ValueCoercion | undefined): string {
  if (coerce) return coerce;
  if (!column) return "unknown";
  const family = columnTypeFamily(column.type);
  return family === "unknown" ? column.type.trim() : family;
}

function outputNullable(joinType: JoinType, side: "a" | "b", sourceNullable: boolean): boolean {
  if (joinType === "full") return true;
  if (joinType === "left" && side === "b") return true;
  return sourceNullable;
}

function throwIssues(issues: readonly DraftIssue[]): never {
  const ambiguous = issues.some((issue) => issue.ambiguous);
  throw new MergeSpecError(
    ambiguous ? "ambiguous" : "invalid",
    issues.map((issue) => issue.message).join(" "),
    issues.map((issue) => ({ path: issue.path, message: issue.message })),
  );
}

function zodIssues(error: z.ZodError): DraftIssue[] {
  return error.issues.map((issue) => ({
    path: issue.path.map(String).join("."),
    message: issue.message,
  }));
}

function checkFilters(filters: readonly MergeFilter[], issues: DraftIssue[]): void {
  filters.forEach((filter, index) => {
    const path = `filters.${index}.value`;
    if (filter.op === "in" && !Array.isArray(filter.value)) {
      issues.push({ path, message: "The in operator needs a list of values." });
    }
    if (filter.op !== "in" && Array.isArray(filter.value)) {
      issues.push({ path, message: "Only the in operator accepts a list." });
    }
    if ((filter.op === "like" || filter.op === "ilike") && typeof filter.value !== "string") {
      issues.push({ path, message: "The like and ilike operators need a string." });
    }
  });
}

function checkOutputNames(columns: readonly MergeColumn[], issues: DraftIssue[]): void {
  const seen = new Map<string, string>();
  for (const column of columns) {
    const prior = seen.get(column.output.toLowerCase());
    if (!prior) {
      seen.set(column.output.toLowerCase(), column.output);
      continue;
    }
    if (prior === column.output) {
      issues.push({
        path: "columns",
        message: `Column name collision on \`${column.output}\`. Give each output a different name.`,
      });
    } else {
      issues.push({
        path: "columns",
        message: `Output names \`${prior}\` and \`${column.output}\` differ only by case.`,
        ambiguous: true,
      });
    }
  }
}

function storedGuard(guard: { maxRatio?: number }): MergeFanOutGuard {
  if (guard.maxRatio === undefined) return {};
  return { maxRatio: guard.maxRatio };
}

function checkDuplicateKeys(keys: readonly MergeJoinKey[], issues: DraftIssue[]): void {
  const seen = new Set<string>();
  for (const key of keys) {
    const id = `${key.left}\u0000${key.right}`;
    if (seen.has(id)) {
      issues.push({
        path: "keys",
        message: `Join key \`${key.left}\` / \`${key.right}\` is repeated.`,
      });
    }
    seen.add(id);
  }
}

interface BoundSide {
  resource: AdapterResource | undefined;
}

function bindSide(schema: AdapterSchema, resourceName: string, side: "a" | "b", issues: DraftIssue[]): BoundSide {
  const match = matchResource(schema, resourceName, side);
  if ("issue" in match) {
    issues.push(match.issue);
    return { resource: undefined };
  }
  return { resource: match.resource };
}

function deriveOutput(
  spec: Pick<MergeSpec, "joinType" | "columns">,
  sides: { a: AdapterResource | undefined; b: AdapterResource | undefined },
): MergeOutputColumn[] {
  return spec.columns.map((column) => {
    const resource = column.source === "a" ? sides.a : sides.b;
    const sourceColumn = resource?.columns.find((item) => item.name === column.column);
    const nullable = outputNullable(spec.joinType, column.source, sourceColumn?.nullable ?? false);
    return {
      name: column.output,
      type: outputType(sourceColumn, column.coerce),
      nullable,
    };
  });
}

function checkProvidedSchema(provided: readonly MergeOutputColumn[], derived: readonly MergeOutputColumn[], issues: DraftIssue[]): void {
  if (provided.length !== derived.length) {
    issues.push({
      path: "outputSchema",
      message: "The output schema does not match the column list.",
    });
    return;
  }
  provided.forEach((column, index) => {
    const expected = derived[index]!;
    if (column.name !== expected.name || column.type !== expected.type || column.nullable !== expected.nullable) {
      issues.push({
        path: `outputSchema.${index}`,
        message: `Output column \`${expected.name}\` must have type ${expected.type} and nullable ${expected.nullable}.`,
      });
    }
  });
}

function checkNamesOnly(provided: readonly MergeOutputColumn[], columns: readonly MergeColumn[], issues: DraftIssue[]): void {
  if (provided.length !== columns.length || provided.some((column, index) => column.name !== columns[index]?.output)) {
    issues.push({
      path: "outputSchema",
      message: "The output schema does not match the column list.",
    });
  }
}

export interface PreparedMerge {
  spec: MergeSpec;
  keys: ResolvedMergeKey[];
}

/**
 * Check a merge spec. Pass both schemas when you have them.
 * The result has defaults and an output schema.
 */
export function validateMergeSpec(input: unknown, schemas?: MergeSchemaPair): MergeSpec {
  return prepareMerge(input, schemas).spec;
}

/** Validate a spec and keep the key type families for the executor. */
export function prepareMerge(input: unknown, schemas?: MergeSchemaPair): PreparedMerge {
  const parsed = mergeSpecSchema.safeParse(input);
  if (!parsed.success) throwIssues(zodIssues(parsed.error));

  const draft = parsed.data;
  const filters = draft.filters ?? [];
  const dedupe = draft.dedupe ?? "all";
  const keyCoercion = draft.keyCoercion ?? "strict";
  const guard = draft.guard ? storedGuard(draft.guard) : undefined;
  const issues: DraftIssue[] = [];
  checkFilters(filters, issues);
  checkOutputNames(draft.columns, issues);
  checkDuplicateKeys(draft.keys, issues);

  const columns: MergeColumn[] = draft.columns.map((column) =>
    column.coerce ? column : { output: column.output, source: column.source, column: column.column },
  );
  const base = {
    sourceA: draft.sourceA,
    sourceB: draft.sourceB,
    joinType: draft.joinType,
    keys: draft.keys,
    columns,
    filters,
    dedupe,
    keyCoercion,
    ...(guard ? { guard } : {}),
  };

  if (!schemas) {
    const derived = deriveOutput(base, { a: undefined, b: undefined });
    if (draft.outputSchema) checkNamesOnly(draft.outputSchema, columns, issues);
    if (issues.length > 0) throwIssues(issues);
    return {
      spec: { ...base, outputSchema: draft.outputSchema ?? derived },
      keys: draft.keys.map((key) => ({
        left: key.left,
        right: key.right,
        leftFamily: "unknown",
        rightFamily: "unknown",
      })),
    };
  }

  const sideA = bindSide(schemas.a, draft.sourceA.resource, "a", issues);
  const sideB = bindSide(schemas.b, draft.sourceB.resource, "b", issues);
  const resolved: ResolvedMergeKey[] = [];

  if (sideA.resource && sideB.resource) {
    draft.keys.forEach((key, index) => {
      const left = matchColumn(sideA.resource!, key.left, `keys.${index}.left`, "a");
      const right = matchColumn(sideB.resource!, key.right, `keys.${index}.right`, "b");
      if ("issue" in left) issues.push(left.issue);
      if ("issue" in right) issues.push(right.issue);
      if ("column" in left && "column" in right) {
        const leftFamily = columnTypeFamily(left.column.type);
        const rightFamily = columnTypeFamily(right.column.type);
        if (keyCoercion === "strict" && leftFamily !== "unknown" && rightFamily !== "unknown" && leftFamily !== rightFamily) {
          issues.push({
            path: `keys.${index}`,
            message: `Join key types differ. Source A column \`${key.left}\` has type ${left.column.type}. Source B column \`${key.right}\` has type ${right.column.type}. Set keyCoercion to string or number.`,
          });
        }
        resolved.push({ left: key.left, right: key.right, leftFamily, rightFamily });
      }
    });

    draft.columns.forEach((column, index) => {
      const side = column.source === "a" ? sideA.resource! : sideB.resource!;
      const match = matchColumn(side, column.column, `columns.${index}.column`, column.source);
      if ("issue" in match) issues.push(match.issue);
    });

    filters.forEach((filter, index) => {
      const side = filter.source === "a" ? sideA.resource! : sideB.resource!;
      const match = matchColumn(side, filter.column, `filters.${index}.column`, filter.source);
      if ("issue" in match) issues.push(match.issue);
    });
  }

  const derived = deriveOutput(base, { a: sideA.resource, b: sideB.resource });
  if (draft.outputSchema && sideA.resource && sideB.resource) {
    checkProvidedSchema(draft.outputSchema, derived, issues);
  }
  if (resolved.length !== draft.keys.length && issues.length === 0) {
    issues.push({ path: "keys", message: "The join keys do not match the schemas." });
  }
  if (issues.length > 0) throwIssues(issues);

  return { spec: { ...base, outputSchema: derived }, keys: resolved };
}
