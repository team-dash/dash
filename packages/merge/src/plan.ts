import type { AdapterResource, AdapterSchema } from "@dash/core";
import {
  DEFAULT_PROVENANCE_COLUMN,
  DEDUPE_RULES,
  FILTER_OPERATORS,
  JOIN_TYPES,
  KEY_COERCIONS,
  MAX_MERGED_DATASET_COLUMNS as MAX_MERGE_COLUMNS,
  MAX_MERGE_FILTERS,
  MAX_MERGE_KEYS,
  MAX_MERGE_SOURCES,
  MAX_MERGE_STEPS,
  VALUE_COERCIONS,
  type DedupeRule,
  type JoinType,
  type KeyCoercion,
  type KeyNormalize,
  type MergeFanOutGuard,
  type MergeJoinKey,
  type MergeJoinStep,
  type MergeOutputColumn,
  type MergePlan,
  type MergePlanColumn,
  type MergePlanFilter,
  type MergePlanSource,
  type MergeStep,
  type MergeUnionMapping,
  type MergeUnionStep,
  type ValueCoercion,
} from "@dash/core";
import { z } from "zod";
import { ENGINE_FIELD_TEXT, GUARD_FIELD_TEXT, KEY_COERCION_TEXT } from "./agent-text.ts";
import { keyNormalizeSchema, storedKeyNormalize } from "./key-normalize.ts";
import { MergeSpecError, type MergeIssue } from "./errors.ts";
import { MAX_FAN_OUT_RATIO } from "./quality.ts";
import {
  columnTypeFamily,
  locateMergeColumn,
  locateMergeResource,
  mergeIdentifierSchema,
  type MergeLocateIssue,
} from "./schema-match.ts";

export type {
  MergeJoinStep,
  MergePlan,
  MergePlanColumn,
  MergePlanFilter,
  MergePlanSource,
  MergeStep,
  MergeUnionMapping,
  MergeUnionStep,
};

/** Schemas for a plan, keyed by source alias. */
export type MergeSchemaMap = Readonly<Record<string, AdapterSchema>>;

/** A plan before defaults. `executeMerge` accepts this and fills the rest. */
export interface MergePlanInput {
  version: 2;
  sources: readonly MergePlanSource[];
  steps: readonly MergeStepInput[];
  outputSchema?: readonly MergeOutputColumn[];
  /** `auto` picks the engine from the row count. Omit it to use auto. */
  engine?: "auto" | "memory" | "duckdb";
}

export type MergeStepInput = MergeJoinStepInput | MergeUnionStepInput;

export interface MergeJoinStepInput {
  op: "join";
  as?: string;
  left: string;
  right: string;
  joinType: JoinType;
  keys: readonly MergeJoinKey[];
  columns: readonly MergePlanColumn[];
  filters?: readonly MergePlanFilter[];
  dedupe?: DedupeRule;
  keyCoercion?: KeyCoercion;
  /** Text changes for the join keys. Omit it to keep the key text. */
  keyNormalize?: KeyNormalize;
  guard?: MergeFanOutGuard;
}

export interface MergeUnionStepInput {
  op: "union";
  as?: string;
  inputs: readonly string[];
  mapping?: readonly MergeUnionMapping[];
  provenance?: string | false;
  dedupe?: DedupeRule;
}

export interface ResolvedPlanKey {
  left: string;
  right: string;
  leftFamily: ReturnType<typeof columnTypeFamily>;
  rightFamily: ReturnType<typeof columnTypeFamily>;
}

export interface PreparedJoinStep {
  op: "join";
  name: string;
  step: MergeJoinStep;
  keys: ResolvedPlanKey[];
  schema: MergeOutputColumn[];
}

export interface PreparedUnionColumn {
  name: string;
  type: string;
  nullable: boolean;
  coerce?: ValueCoercion;
  /** `column` is null when that input has no column of this name. */
  from: { input: string; column: string | null }[];
}

export interface PreparedUnionStep {
  op: "union";
  name: string;
  step: MergeUnionStep;
  columns: PreparedUnionColumn[];
  schema: MergeOutputColumn[];
}

export type PreparedStep = PreparedJoinStep | PreparedUnionStep;

export interface PreparedPlan {
  spec: MergePlan;
  steps: PreparedStep[];
  resources: Record<string, AdapterResource | undefined>;
}

interface ColumnFact {
  name: string;
  type: string;
  nullable: boolean;
  family: ReturnType<typeof columnTypeFamily>;
}

interface DraftIssue extends MergeIssue {
  ambiguous?: boolean;
}

const jsonScalar = z.union([z.string(), z.number(), z.boolean(), z.null()]);

const sourceSchema = z.strictObject({
  alias: mergeIdentifierSchema,
  dataSourceId: z
    .string()
    .regex(/^[A-Za-z0-9_-]{1,128}$/, "Use a data source id of letters, digits, _, or -."),
  resource: z.string().min(1, "Name the resource.").max(256, "The resource name is too long."),
});

const planColumnSchema = z.strictObject({
  output: mergeIdentifierSchema,
  from: mergeIdentifierSchema,
  column: mergeIdentifierSchema,
  coerce: z.enum(VALUE_COERCIONS, "coerce must be string, number, boolean, or date.").optional(),
});

const planFilterSchema = z.strictObject({
  from: mergeIdentifierSchema,
  column: mergeIdentifierSchema,
  op: z.enum(FILTER_OPERATORS, "The filter operator is not supported."),
  value: z.union([jsonScalar, z.array(jsonScalar)]),
});

const unionBindingSchema = z.strictObject({
  input: mergeIdentifierSchema,
  column: mergeIdentifierSchema,
});

const unionMappingSchema = z.strictObject({
  output: mergeIdentifierSchema,
  from: z
    .array(unionBindingSchema)
    .min(1, "Name a column on at least one input.")
    .max(MAX_MERGE_SOURCES, `Use at most ${MAX_MERGE_SOURCES} inputs.`),
  coerce: z.enum(VALUE_COERCIONS, "coerce must be string, number, boolean, or date.").optional(),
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

const joinStepSchema = z.strictObject({
  op: z.literal("join"),
  as: mergeIdentifierSchema.optional(),
  left: mergeIdentifierSchema,
  right: mergeIdentifierSchema,
  joinType: z.enum(JOIN_TYPES, "joinType must be inner, left, or full."),
  keys: z
    .array(z.strictObject({ left: mergeIdentifierSchema, right: mergeIdentifierSchema }))
    .min(1, "Add at least one join key.")
    .max(MAX_MERGE_KEYS, `Use at most ${MAX_MERGE_KEYS} join keys.`),
  columns: z
    .array(planColumnSchema)
    .min(1, "Add at least one output column.")
    .max(MAX_MERGE_COLUMNS, `Use at most ${MAX_MERGE_COLUMNS} output columns.`),
  filters: z.array(planFilterSchema).max(MAX_MERGE_FILTERS, `Use at most ${MAX_MERGE_FILTERS} filters.`).optional(),
  dedupe: z.enum(DEDUPE_RULES, "dedupe must be all, first, or last.").optional().describe("all keeps every right row. first keeps the first. last keeps the last."),
  keyCoercion: z.enum(KEY_COERCIONS, "keyCoercion must be strict, string, or number.").optional().describe(KEY_COERCION_TEXT),
  keyNormalize: keyNormalizeSchema.optional(),
  guard: guardSchema.optional().describe(GUARD_FIELD_TEXT),
});

const unionStepSchema = z.strictObject({
  op: z.literal("union").describe("Stack rows from two or more inputs."),
  as: mergeIdentifierSchema.optional(),
  inputs: z
    .array(mergeIdentifierSchema)
    .min(2, "A union needs two or more inputs.")
    .max(MAX_MERGE_SOURCES, `Use at most ${MAX_MERGE_SOURCES} inputs.`),
  mapping: z
    .array(unionMappingSchema)
    .min(1, "Add at least one mapped column.")
    .max(MAX_MERGE_COLUMNS, `Use at most ${MAX_MERGE_COLUMNS} output columns.`)
    .optional(),
  provenance: z.union([mergeIdentifierSchema, z.literal(false)]).optional(),
  dedupe: z.enum(DEDUPE_RULES, "dedupe must be all, first, or last.").optional().describe("all keeps every row. first keeps the first copy. last keeps the last copy."),
});

/** JSON shape for a version 2 plan. */
export const mergePlanSchema = z.strictObject({
  version: z.literal(2, "Set version to 2."),
  sources: z
    .array(sourceSchema)
    .min(2, "Name two or more sources.")
    .max(MAX_MERGE_SOURCES, `Use at most ${MAX_MERGE_SOURCES} sources.`),
  steps: z
    .array(z.union([joinStepSchema, unionStepSchema]))
    .min(1, "Add at least one step.")
    .max(MAX_MERGE_STEPS, `Use at most ${MAX_MERGE_STEPS} steps.`),
  outputSchema: z
    .array(
      z.strictObject({
        name: mergeIdentifierSchema,
        type: z.string().min(1, "Name the output type.").max(128, "The output type is too long."),
        nullable: z.boolean(),
      }),
    )
    .max(MAX_MERGE_COLUMNS)
    .optional(),
  engine: z.enum(["auto", "memory", "duckdb"], "engine must be auto, memory, or duckdb.").optional().describe(ENGINE_FIELD_TEXT),
});

/** True when the value is a version 2 plan. */
export function isPlanInput(value: unknown): value is MergePlanInput {
  return !!value && typeof value === "object" && !Array.isArray(value) && (value as { version?: unknown }).version === 2;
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

function storedGuard(guard: { maxRatio?: number }): MergeFanOutGuard {
  if (guard.maxRatio === undefined) return {};
  return { maxRatio: guard.maxRatio };
}

function checkFilters(filters: readonly MergePlanFilter[], pathPrefix: string, issues: DraftIssue[]): void {
  filters.forEach((filter, index) => {
    const path = `${pathPrefix}.filters.${index}.value`;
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

function checkOutputNames(names: readonly string[], path: string, issues: DraftIssue[]): void {
  const seen = new Map<string, string>();
  for (const name of names) {
    const prior = seen.get(name.toLowerCase());
    if (!prior) {
      seen.set(name.toLowerCase(), name);
      continue;
    }
    if (prior === name) {
      issues.push({ path, message: `Column name collision on \`${name}\`. Give each output a different name.` });
    } else {
      issues.push({
        path,
        message: `Output names \`${prior}\` and \`${name}\` differ only by case.`,
        ambiguous: true,
      });
    }
  }
}

function familyOf(type: string): ReturnType<typeof columnTypeFamily> {
  return columnTypeFamily(type);
}

function factsFromResource(resource: AdapterResource): ColumnFact[] {
  return resource.columns.map((column) => {
    const family = columnTypeFamily(column.type);
    return {
      name: column.name,
      type: family === "unknown" ? column.type.trim() : family,
      nullable: column.nullable,
      family,
    };
  });
}

function factsFromSchema(columns: readonly MergeOutputColumn[]): ColumnFact[] {
  return columns.map((column) => ({
    name: column.name,
    type: column.type,
    nullable: column.nullable,
    family: familyOf(column.type),
  }));
}

function findFact(
  facts: readonly ColumnFact[] | undefined,
  columnName: string,
  path: string,
  label: string,
  issues: DraftIssue[],
): ColumnFact | undefined {
  if (!facts) return { name: columnName, type: "unknown", nullable: false, family: "unknown" };
  const found = facts.filter((column) => column.name === columnName);
  if (found.length === 1) return found[0];
  if (found.length === 0) {
    issues.push({ path, message: `Column \`${columnName}\` is not in ${label}.` });
    return undefined;
  }
  issues.push({ path, message: `Column \`${columnName}\` is not unique on ${label}.`, ambiguous: true });
  return undefined;
}

function joinNullable(joinType: JoinType, side: "left" | "right", sourceNullable: boolean): boolean {
  if (joinType === "full") return true;
  if (joinType === "left" && side === "right") return true;
  return sourceNullable;
}

function reconcile(families: readonly ReturnType<typeof columnTypeFamily>[], coerce: ValueCoercion | undefined): {
  type: string;
  coerce?: ValueCoercion;
} {
  if (coerce) return { type: coerce, coerce };
  const known = [...new Set(families.filter((family) => family !== "unknown"))];
  if (known.length === 0) return { type: "unknown" };
  if (known.length === 1) return { type: known[0]! };
  return { type: "string", coerce: "string" };
}

function checkProvided(
  provided: readonly MergeOutputColumn[] | undefined,
  derived: readonly MergeOutputColumn[],
  checkTypes: boolean,
  issues: DraftIssue[],
): void {
  if (!provided) return;
  if (provided.length !== derived.length || provided.some((column, index) => column.name !== derived[index]?.name)) {
    issues.push({ path: "outputSchema", message: "The output schema does not match the column list." });
    return;
  }
  if (!checkTypes) return;
  provided.forEach((column, index) => {
    const expected = derived[index]!;
    if (column.type !== expected.type || column.nullable !== expected.nullable) {
      issues.push({
        path: `outputSchema.${index}`,
        message: `Output column \`${expected.name}\` must have type ${expected.type} and nullable ${expected.nullable}.`,
      });
    }
  });
}

/** Validate a version 2 plan and keep the step schemas for the executor. */
export function prepareMergePlan(input: unknown, schemas?: MergeSchemaMap): PreparedPlan {
  const parsed = mergePlanSchema.safeParse(input);
  if (!parsed.success) throwIssues(zodIssues(parsed.error));
  const draft = parsed.data;
  const issues: DraftIssue[] = [];
  const resources: Record<string, AdapterResource | undefined> = {};
  const known = new Map<string, ColumnFact[] | undefined>();

  const aliasSeen = new Map<string, string>();
  draft.sources.forEach((source, index) => {
    const prior = aliasSeen.get(source.alias.toLowerCase());
    if (prior === source.alias) {
      issues.push({ path: `sources.${index}.alias`, message: `Source alias \`${source.alias}\` is repeated.` });
    } else if (prior) {
      issues.push({
        path: `sources.${index}.alias`,
        message: `Source aliases \`${prior}\` and \`${source.alias}\` differ only by case.`,
        ambiguous: true,
      });
    }
    aliasSeen.set(source.alias.toLowerCase(), source.alias);
    if (!schemas) {
      known.set(source.alias, undefined);
      resources[source.alias] = undefined;
      return;
    }
    const schema = schemas[source.alias];
    if (!schema) {
      issues.push({ path: `sources.${index}`, message: `Dash has no schema for \`${source.alias}\`.` });
      known.set(source.alias, undefined);
      return;
    }
    const match = locateMergeResource(schema, source.resource, `sources.${index}.resource`, source.alias);
    if ("issue" in match) {
      issues.push(match.issue);
      known.set(source.alias, undefined);
      resources[source.alias] = undefined;
      return;
    }
    resources[source.alias] = match.resource;
    known.set(source.alias, factsFromResource(match.resource));
  });

  const defined = new Set(draft.sources.map((source) => source.alias));
  const steps: PreparedStep[] = [];
  let finalSchema: MergeOutputColumn[] = [];

  draft.steps.forEach((raw, index) => {
    const path = `steps.${index}`;
    const last = index === draft.steps.length - 1;
    if (!raw.as && !last) {
      issues.push({ path: `${path}.as`, message: "Name this step. A later step must refer to it." });
    }
    if (raw.as && [...defined].some((item) => item.toLowerCase() === raw.as!.toLowerCase())) {
      issues.push({ path: `${path}.as`, message: `The name \`${raw.as}\` is already used.` });
    }
    const name = raw.as ?? `step ${index + 1}`;

    if (raw.op === "join") {
      const prepared = prepareJoin(raw, path, defined, known, issues);
      steps.push({ op: "join", name, ...prepared });
      finalSchema = prepared.schema;
      known.set(name, factsFromSchema(prepared.schema));
    } else {
      const prepared = prepareUnion(raw, path, defined, known, schemas !== undefined, issues);
      steps.push({ op: "union", name, ...prepared });
      finalSchema = prepared.schema;
      known.set(name, factsFromSchema(prepared.schema));
    }
    if (raw.as) defined.add(raw.as);
  });

  const sources: MergePlanSource[] = draft.sources.map((source) => ({ ...source }));
  const specSteps = steps.map((step) => step.step);
  checkProvided(draft.outputSchema, finalSchema, schemas !== undefined, issues);
  if (issues.length > 0) throwIssues(issues);

  return {
    spec: {
      version: 2,
      sources,
      steps: specSteps,
      outputSchema: draft.outputSchema && schemas === undefined ? [...draft.outputSchema] : finalSchema,
      ...(draft.engine ? { engine: draft.engine } : {}),
    },
    steps,
    resources,
  };
}

function prepareJoin(
  raw: z.infer<typeof joinStepSchema>,
  path: string,
  defined: ReadonlySet<string>,
  known: ReadonlyMap<string, ColumnFact[] | undefined>,
  issues: DraftIssue[],
): { step: MergeJoinStep; keys: ResolvedPlanKey[]; schema: MergeOutputColumn[] } {
  if (raw.left === raw.right) {
    issues.push({ path: `${path}.right`, message: "A join step cannot use one input on both sides." });
  }
  for (const side of [raw.left, raw.right]) {
    if (!defined.has(side)) {
      issues.push({ path, message: `Step input \`${side}\` is not a source or an earlier step.` });
    }
  }
  const filters = raw.filters ?? [];
  checkFilters(filters, path, issues);
  checkOutputNames(
    raw.columns.map((column) => column.output),
    `${path}.columns`,
    issues,
  );
  const seenKeys = new Set<string>();
  raw.keys.forEach((key) => {
    const id = `${key.left}\u0000${key.right}`;
    if (seenKeys.has(id)) {
      issues.push({ path: `${path}.keys`, message: `Join key \`${key.left}\` / \`${key.right}\` is repeated.` });
    }
    seenKeys.add(id);
  });

  const keyCoercion = raw.keyCoercion ?? "strict";
  const keyNormalize = storedKeyNormalize(raw.keyNormalize);
  const dedupe = raw.dedupe ?? "all";
  const leftFacts = known.get(raw.left);
  const rightFacts = known.get(raw.right);
  const resolved: ResolvedPlanKey[] = [];

  raw.keys.forEach((key, keyIndex) => {
    const left = findFact(leftFacts, key.left, `${path}.keys.${keyIndex}.left`, raw.left, issues);
    const right = findFact(rightFacts, key.right, `${path}.keys.${keyIndex}.right`, raw.right, issues);
    const leftFamily = left?.family ?? "unknown";
    const rightFamily = right?.family ?? "unknown";
    if (
      keyCoercion === "strict" &&
      left &&
      right &&
      leftFamily !== "unknown" &&
      rightFamily !== "unknown" &&
      leftFamily !== rightFamily
    ) {
      issues.push({
        path: `${path}.keys.${keyIndex}`,
        message: `Join key types differ. ${raw.left} column \`${key.left}\` has type ${left.type}. ${raw.right} column \`${key.right}\` has type ${right.type}. Set keyCoercion to string or number.`,
      });
    }
    resolved.push({ left: key.left, right: key.right, leftFamily, rightFamily });
  });

  raw.columns.forEach((column, columnIndex) => {
    if (column.from !== raw.left && column.from !== raw.right) {
      issues.push({
        path: `${path}.columns.${columnIndex}.from`,
        message: `Column \`${column.output}\` must come from \`${raw.left}\` or \`${raw.right}\`.`,
      });
      return;
    }
    const facts = column.from === raw.left ? leftFacts : rightFacts;
    findFact(facts, column.column, `${path}.columns.${columnIndex}.column`, column.from, issues);
  });

  filters.forEach((filter, filterIndex) => {
    if (filter.from !== raw.left && filter.from !== raw.right) {
      issues.push({
        path: `${path}.filters.${filterIndex}.from`,
        message: `A filter must use \`${raw.left}\` or \`${raw.right}\`.`,
      });
      return;
    }
    const facts = filter.from === raw.left ? leftFacts : rightFacts;
    findFact(facts, filter.column, `${path}.filters.${filterIndex}.column`, filter.from, issues);
  });

  const schema = raw.columns.map((column) => {
    const onRight = column.from === raw.right;
    const facts = onRight ? rightFacts : leftFacts;
    const fact = facts?.find((item) => item.name === column.column);
    const nullable = joinNullable(raw.joinType, onRight ? "right" : "left", fact?.nullable ?? false);
    const type = column.coerce ?? fact?.type ?? "unknown";
    return { name: column.output, type, nullable };
  });

  const columns: MergePlanColumn[] = raw.columns.map((column) =>
    column.coerce
      ? { output: column.output, from: column.from, column: column.column, coerce: column.coerce }
      : { output: column.output, from: column.from, column: column.column },
  );
  const guard = raw.guard ? storedGuard(raw.guard) : undefined;
  const step: MergeJoinStep = {
    op: "join",
    ...(raw.as ? { as: raw.as } : {}),
    left: raw.left,
    right: raw.right,
    joinType: raw.joinType,
    keys: raw.keys.map((key) => ({ left: key.left, right: key.right })),
    columns,
    filters: filters.map((filter) => ({ from: filter.from, column: filter.column, op: filter.op, value: filter.value })),
    dedupe,
    keyCoercion,
    ...(keyNormalize ? { keyNormalize } : {}),
    ...(guard ? { guard } : {}),
  };
  return { step, keys: resolved, schema };
}

function prepareUnion(
  raw: z.infer<typeof unionStepSchema>,
  path: string,
  defined: ReadonlySet<string>,
  known: ReadonlyMap<string, ColumnFact[] | undefined>,
  schemasPassed: boolean,
  issues: DraftIssue[],
): { step: MergeUnionStep; columns: PreparedUnionColumn[]; schema: MergeOutputColumn[] } {
  const seenInputs = new Set<string>();
  raw.inputs.forEach((input, inputIndex) => {
    if (!defined.has(input)) {
      issues.push({ path: `${path}.inputs.${inputIndex}`, message: `Step input \`${input}\` is not a source or an earlier step.` });
    }
    if (seenInputs.has(input)) {
      issues.push({ path: `${path}.inputs.${inputIndex}`, message: `Union input \`${input}\` is repeated.` });
    }
    seenInputs.add(input);
  });

  const inputFacts = raw.inputs.map((input) => ({ input, facts: known.get(input) }));
  if (!raw.mapping && schemasPassed && inputFacts.some((item) => item.facts === undefined && defined.has(item.input))) {
    issues.push({ path, message: "Pass the schema for each source, or set a column mapping." });
  }
  if (!raw.mapping && !schemasPassed && inputFacts.some((item) => item.facts === undefined)) {
    issues.push({ path: `${path}.mapping`, message: "Set a column mapping when the source schemas are absent." });
  }

  const aligned = raw.mapping
    ? alignMapping(raw.mapping, raw.inputs, inputFacts, path, issues)
    : alignByName(inputFacts, path, issues);
  const provenance = raw.provenance === undefined ? DEFAULT_PROVENANCE_COLUMN : raw.provenance;
  const names = [...(provenance === false ? [] : [provenance]), ...aligned.map((column) => column.name)];
  checkOutputNames(names, path, issues);
  if (typeof provenance === "string" && aligned.some((column) => column.name.toLowerCase() === provenance.toLowerCase())) {
    issues.push({
      path: `${path}.provenance`,
      message: `The provenance column \`${provenance}\` matches an output column. Rename it.`,
    });
  }

  const provenanceColumn: MergeOutputColumn | undefined =
    provenance === false ? undefined : { name: provenance, type: "string", nullable: false };
  const schema = [...(provenanceColumn ? [provenanceColumn] : []), ...aligned.map((column) => ({
    name: column.name,
    type: column.type,
    nullable: column.nullable,
  }))];
  if (schema.length === 0) {
    issues.push({ path, message: "A union needs at least one output column." });
  }
  if (schema.length > MAX_MERGE_COLUMNS) {
    issues.push({ path, message: `Use at most ${MAX_MERGE_COLUMNS} output columns.` });
  }

  const step: MergeUnionStep = {
    op: "union",
    ...(raw.as ? { as: raw.as } : {}),
    inputs: [...raw.inputs],
    ...(raw.mapping
      ? {
          mapping: raw.mapping.map((column) => ({
            output: column.output,
            from: column.from.map((binding) => ({ input: binding.input, column: binding.column })),
            ...(column.coerce ? { coerce: column.coerce } : {}),
          })),
        }
      : {}),
    provenance,
    dedupe: raw.dedupe ?? "all",
  };
  return { step, columns: aligned, schema };
}

function alignMapping(
  mapping: readonly z.infer<typeof unionMappingSchema>[],
  inputs: readonly string[],
  inputFacts: readonly { input: string; facts: ColumnFact[] | undefined }[],
  path: string,
  issues: DraftIssue[],
): PreparedUnionColumn[] {
  const allowed = new Set(inputs);
  return mapping.map((column, columnIndex) => {
    const seen = new Set<string>();
    const families: ReturnType<typeof columnTypeFamily>[] = [];
    let nullable = false;
    const from = inputs.map((input) => {
      const binding = column.from.find((item) => item.input === input);
      if (!binding) {
        nullable = true;
        return { input, column: null as string | null };
      }
      return { input, column: binding.column };
    });
    column.from.forEach((binding, bindingIndex) => {
      const bindingPath = `${path}.mapping.${columnIndex}.from.${bindingIndex}`;
      if (!allowed.has(binding.input)) {
        issues.push({ path: bindingPath, message: `Mapping input \`${binding.input}\` is not in this union.` });
        return;
      }
      if (seen.has(binding.input)) {
        issues.push({ path: bindingPath, message: `Mapping input \`${binding.input}\` is repeated.` });
      }
      seen.add(binding.input);
      const facts = inputFacts.find((item) => item.input === binding.input)?.facts;
      const fact = findFact(facts, binding.column, `${bindingPath}.column`, binding.input, issues);
      if (fact) {
        families.push(fact.family);
        if (fact.nullable) nullable = true;
      }
    });
    const reconciled = reconcile(families, column.coerce);
    return {
      name: column.output,
      type: reconciled.type,
      nullable,
      ...(reconciled.coerce ? { coerce: reconciled.coerce } : {}),
      from,
    };
  });
}

function alignByName(
  inputFacts: readonly { input: string; facts: ColumnFact[] | undefined }[],
  path: string,
  issues: DraftIssue[],
): PreparedUnionColumn[] {
  const order: string[] = [];
  const byLower = new Map<string, string>();
  for (const item of inputFacts) {
    if (!item.facts) continue;
    for (const column of item.facts) {
      const prior = byLower.get(column.name.toLowerCase());
      if (!prior) {
        byLower.set(column.name.toLowerCase(), column.name);
        order.push(column.name);
        continue;
      }
      if (prior !== column.name) {
        issues.push({
          path,
          message: `Column names \`${prior}\` and \`${column.name}\` differ only by case.`,
          ambiguous: true,
        });
      }
    }
  }
  return order.map((name) => {
    const families: ReturnType<typeof columnTypeFamily>[] = [];
    let nullable = false;
    const from = inputFacts.map((item) => {
      const fact = item.facts?.find((column) => column.name === name);
      if (!fact) {
        nullable = true;
        return { input: item.input, column: null as string | null };
      }
      families.push(fact.family);
      if (fact.nullable) nullable = true;
      return { input: item.input, column: fact.name };
    });
    const reconciled = reconcile(families, undefined);
    return {
      name,
      type: reconciled.type,
      nullable,
      ...(reconciled.coerce ? { coerce: reconciled.coerce } : {}),
      from,
    };
  });
}

/** Check a version 2 plan. Pass schemas keyed by alias when you have them. */
export function validateMergePlan(input: unknown, schemas?: MergeSchemaMap): MergePlan {
  return prepareMergePlan(input, schemas).spec;
}
