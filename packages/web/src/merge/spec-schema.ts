import { FILTER_OPERATORS } from "@dash/core";
import { z } from "zod";
import { DEDUPE_RULES, JOIN_TYPES, KEY_COERCIONS, VALUE_COERCIONS } from "./contracts.ts";

/**
 * JSON Schema for a model-authored MergeSpec.
 * Replace this export with `MERGE_SPEC_JSON_SCHEMA` from `@dash/merge` when pull request 140 lands.
 */

const MAX_MERGE_KEYS = 8;
const MAX_MERGE_COLUMNS = 64;
const MAX_MERGE_FILTERS = 32;
const IDENTIFIER = /^[A-Za-z_][A-Za-z0-9_-]*$/;

const identifierSchema = z
  .string()
  .regex(IDENTIFIER, "Use a letter or underscore, then letters, digits, _, or -.");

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

/** JSON shape for a merge spec. `describe_sources` sends this schema to the model. */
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
});

/** JSON Schema for the spec a model sends to `propose_merge`. */
export const MERGE_SPEC_JSON_SCHEMA: unknown = mergeSpecSchema.toJSONSchema();
