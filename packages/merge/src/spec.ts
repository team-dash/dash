import {
  FILTER_OPERATORS,
  type AdapterResource,
  type AdapterSchema,
  type FilterOperator,
  type KeyNormalize,
  type MergeFanOutGuard,
} from "@dash/core";
import { z } from "zod";
import { ENGINE_FIELD_TEXT, GUARD_FIELD_TEXT, KEY_COERCION_TEXT } from "./agent-text.ts";
import { keyNormalizeSchema, storedKeyNormalize } from "./key-normalize.ts";
import { MergeSpecError, type MergeIssue } from "./errors.ts";
import {
  isPlanInput,
  mergePlanSchema,
  validateMergePlan,
  type MergePlan,
  type MergePlanInput,
  type MergeSchemaMap,
} from "./plan.ts";
import { MAX_FAN_OUT_RATIO } from "./quality.ts";
import {
  columnTypeFamily,
  locateMergeColumn,
  locateMergeResource,
  mergeIdentifierSchema,
  mergeOutputType,
} from "./schema-match.ts";

export { columnTypeFamily };

/** The most join keys in one spec. */
export const MAX_MERGE_KEYS = 8;

/** The most output columns in one spec. */
export const MAX_MERGE_COLUMNS = 64;

/** The most filters in one spec. */
export const MAX_MERGE_FILTERS = 32;

export const JOIN_TYPES = ["inner", "left", "full"] as const;
export const KEY_COERCIONS = ["strict", "string", "number"] as const;
export const DEDUPE_RULES = ["all", "first", "last"] as const;
export const VALUE_COERCIONS = ["string", "number", "boolean", "date"] as const;
export const MERGE_ENGINE_CHOICES = ["auto", "memory", "duckdb"] as const;

export type MergeEngineChoice = (typeof MERGE_ENGINE_CHOICES)[number];

export type { KeyNormalize };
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
  /** Text changes for the join keys. Omit it to keep the key text. */
  keyNormalize?: KeyNormalize;
  outputSchema: MergeOutputColumn[];
  /** The fan-out limit. Omit it to use the default limit. */
  guard?: MergeFanOutGuard;
  /** `auto` picks the engine from the row count. Omit it to use auto. */
  engine?: MergeEngineChoice;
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
  /** Text changes for the join keys. Omit it to keep the key text. */
  keyNormalize?: KeyNormalize;
  outputSchema?: readonly MergeOutputColumn[];
  /** The fan-out limit. Omit it to use the default limit. */
  guard?: MergeFanOutGuard;
  /** `auto` picks the engine from the row count. Omit it to use auto. */
  engine?: MergeEngineChoice;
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

const identifierSchema = mergeIdentifierSchema;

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
  keyCoercion: z.enum(KEY_COERCIONS, "keyCoercion must be strict, string, or number.").optional().describe(KEY_COERCION_TEXT),
  keyNormalize: keyNormalizeSchema.optional(),
  outputSchema: z.array(outputColumnSchema).max(MAX_MERGE_COLUMNS).optional(),
  guard: guardSchema.optional().describe(GUARD_FIELD_TEXT),
  engine: z.enum(MERGE_ENGINE_CHOICES, "engine must be auto, memory, or duckdb.").optional().describe(ENGINE_FIELD_TEXT),
});

/** JSON Schema for the spec a model writes. The model can send a two-source spec or a version 2 plan. */
export const MERGE_SPEC_JSON_SCHEMA: unknown = {
  oneOf: [mergeSpecSchema.toJSONSchema(), mergePlanSchema.toJSONSchema()],
};

function sourceLabel(side: "a" | "b"): string {
  return side === "a" ? "source A" : "source B";
}

function matchResource(
  schema: AdapterSchema,
  resourceName: string,
  side: "a" | "b",
): { resource: AdapterResource } | { issue: DraftIssue } {
  const path = side === "a" ? "sourceA.resource" : "sourceB.resource";
  return locateMergeResource(schema, resourceName, path, sourceLabel(side));
}

function matchColumn(
  resource: AdapterResource,
  columnName: string,
  path: string,
  side: "a" | "b",
): ReturnType<typeof locateMergeColumn> {
  return locateMergeColumn(resource, columnName, path, sourceLabel(side));
}

function outputType(column: AdapterResource["columns"][number] | undefined, coerce: ValueCoercion | undefined): string {
  return mergeOutputType(column, coerce);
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

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

/**
 * Check a merge spec.
 * A two-source spec keeps its shape. A version 2 plan uses `sources` and `steps`.
 * Pass schemas when you have them. The result has defaults and an output schema.
 */
export function validateMergeSpec(
  input: {
    sourceA: MergeSourceRef;
    sourceB: MergeSourceRef;
    joinType: JoinType;
    guard?: MergeFanOutGuard;
    outputSchema?: readonly MergeOutputColumn[];
  },
  schemas?: MergeSchemaPair,
): MergeSpec;
export function validateMergeSpec(input: MergePlanInput, schemas?: MergeSchemaMap): MergePlan;
export function validateMergeSpec(
  input: unknown,
  schemas?: MergeSchemaPair | MergeSchemaMap,
): MergeSpec | MergePlan;
export function validateMergeSpec(
  input: unknown,
  schemas?: MergeSchemaPair | MergeSchemaMap,
): MergeSpec | MergePlan {
  if (isPlanInput(input)) return validateMergePlan(input, schemas as MergeSchemaMap | undefined);
  if (isRecord(input) && ("sources" in input || "steps" in input || "version" in input)) {
    throw new MergeSpecError("invalid", "Set version to 2 to use sources and steps.", [
      { path: "version", message: "Set version to 2 to use sources and steps." },
    ]);
  }
  return prepareMerge(input, schemas as MergeSchemaPair | undefined).spec;
}

/** Validate a spec and keep the key type families for the executor. */
export function prepareMerge(input: unknown, schemas?: MergeSchemaPair): PreparedMerge {
  const parsed = mergeSpecSchema.safeParse(input);
  if (!parsed.success) throwIssues(zodIssues(parsed.error));

  const draft = parsed.data;
  const filters = draft.filters ?? [];
  const dedupe = draft.dedupe ?? "all";
  const keyCoercion = draft.keyCoercion ?? "strict";
  const keyNormalize = storedKeyNormalize(draft.keyNormalize);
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
    ...(keyNormalize ? { keyNormalize } : {}),
    ...(guard ? { guard } : {}),
    ...(draft.engine ? { engine: draft.engine } : {}),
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
