import {
  DATASET_PAGE_MAX,
  DATASET_PAGE_SIZE,
  DATASET_VISIBILITIES,
  DEDUPE_RULES,
  FILTER_OPERATORS,
  JOIN_TYPES,
  KEY_COERCIONS,
  type KeyNormalize,
  MAX_DATASET_PEOPLE,
  DEFAULT_PROVENANCE_COLUMN,
  MAX_MERGE_FILTERS,
  MAX_MERGE_KEYS,
  MAX_MERGE_SOURCES,
  MAX_MERGE_STEPS,
  MAX_MERGED_CELL_TEXT,
  MAX_MERGED_DATASET_COLUMNS,
  MAX_MERGED_DATASET_ROWS,
  MAX_MERGED_PROMPT_TEXT,
  QueryValidationError,
  VALUE_COERCIONS,
  splitResourceName,
  type DatasetImportSummary,
  type DatasetPage,
  type DatasetRecord,
  type DatasetSourceRef,
  type DatasetVisibility,
  type DatasetVisibilityKind,
  type FilterOperator,
  type MergeColumn,
  type MergeFilter,
  type MergeFanOutGuard,
  type MergeJoinKey,
  type MergeJoinStep,
  type MergeOutputColumn,
  type MergePlan,
  type MergePlanColumn,
  type MergePlanFilter,
  type MergePlanSource,
  type MergeQuality,
  type MergeSourceRef,
  type MergeSpec,
  type MergeStep,
  type MergeUnionStep,
  type ValueCoercion,
  isMergePlan,
} from "@dash/core";
import type { Filter } from "mongodb";
import { assertUserExists, findUserById, isActiveAccount, toPublicUser } from "../auth.ts";
import { randomId } from "../crypto.ts";
import {
  datasetRows,
  datasets,
  nowIso,
  refreshJobs,
  users,
  type DatasetDoc,
  type DatasetRefreshDoc,
  type DatasetRefreshSourceRevision,
} from "../db.ts";
import type { WorkspaceAuthContext } from "../http.ts";
import { datasetUrl } from "../../lib/dataset-links.ts";
import { getDataSource, type DataSourceAccess } from "./data-sources.ts";
import { getWorkspace, WorkspaceError } from "./workspaces.ts";

/** Rows in one stored group. A preview reads only the groups for its page. */
export const DATASET_CHUNK_ROWS = 200;

const MAX_NAME = 80;
const MAX_DESCRIPTION = 2_000;
const MAX_RESOURCE = 256;
const MAX_TYPE = 128;
const MAX_ROW_BYTES = 32 * 1024;
const MAX_DEPTH = 4;
const MAX_ARRAY = 50;
const MAX_OBJECT_KEYS = 32;
const IDENTIFIER = /^[A-Za-z_][A-Za-z0-9_-]*$/;
const SOURCE_ID = /^[A-Za-z0-9_-]{1,128}$/;
const IMPORT_FIELDS = new Set(["name", "description", "prompt", "spec", "schema", "rows", "rowCount", "truncated"]);
const SPEC_FIELDS = new Set([
  "sourceA",
  "sourceB",
  "joinType",
  "keys",
  "columns",
  "filters",
  "dedupe",
  "keyCoercion",
  "keyNormalize",
  "outputSchema",
  "guard",
  "engine",
]);

export class DatasetError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(status: number, message: string, code: string) {
    super(message);
    this.name = "DatasetError";
    this.status = status;
    this.code = code;
  }
}

function fail(code: string, message: string): never {
  throw new DatasetError(400, message, code);
}

function jsonBytes(value: unknown): number {
  return Buffer.byteLength(JSON.stringify(value));
}

function asRecord(value: unknown, message: string, code = "invalid_body"): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) fail(code, message);
  const proto = Object.getPrototypeOf(value);
  if (proto !== Object.prototype && proto !== null) fail(code, message);
  return value as Record<string, unknown>;
}

function requiredText(value: unknown, label: string, max: number, code: string): string {
  if (typeof value !== "string") fail(code, `${label} is not text.`);
  const text = value.trim();
  if (text.length === 0) fail(code, `${label} is empty.`);
  if (text.length > max) fail(code, `${label} is too long.`);
  return text;
}

function optionalText(value: unknown, label: string, max: number, code: string): string {
  if (value === undefined) return "";
  if (typeof value !== "string") fail(code, `${label} is not text.`);
  const text = value.trim();
  if (text.length > max) fail(code, `${label} is too long.`);
  return text;
}

function validNestedKey(key: string): boolean {
  return key.length > 0 && key.length <= 64 && !key.startsWith("$") && !key.includes(".") && key !== "__proto__";
}

function assertCell(value: unknown, depth: number): void {
  if (value === null || typeof value === "boolean") return;
  if (typeof value === "number") {
    if (!Number.isFinite(value)) fail("invalid_row", "A cell value is not a finite number.");
    return;
  }
  if (typeof value === "string") {
    if (value.length > MAX_MERGED_CELL_TEXT) fail("invalid_row", "A cell value is too long.");
    return;
  }
  if (depth >= MAX_DEPTH) fail("invalid_row", "A cell value is too deep.");
  if (Array.isArray(value)) {
    if (value.length > MAX_ARRAY) fail("invalid_row", "A cell array is too long.");
    for (const item of value) assertCell(item, depth + 1);
    return;
  }
  if (typeof value === "object") {
    const record = asRecord(value, "A cell value is not JSON.", "invalid_row");
    const entries = Object.entries(record);
    if (entries.length > MAX_OBJECT_KEYS) fail("invalid_row", "A cell object has too many fields.");
    for (const [key, item] of entries) {
      if (!validNestedKey(key)) fail("invalid_row", "A nested field name is not valid.");
      assertCell(item, depth + 1);
    }
    return;
  }
  fail("invalid_row", "A cell value is not JSON.");
}

function identifier(value: unknown, label: string, code = "invalid_spec"): string {
  if (typeof value !== "string" || value.length > 128 || !IDENTIFIER.test(value)) {
    fail(code, `${label} is not a valid name.`);
  }
  return value;
}

function oneOf<T extends string>(value: unknown, allowed: readonly T[], message: string): T {
  if (typeof value !== "string" || !(allowed as readonly string[]).includes(value)) fail("invalid_spec", message);
  return value as T;
}

function parseSchema(value: unknown): MergeOutputColumn[] {
  if (!Array.isArray(value) || value.length === 0) fail("invalid_schema", "The schema is empty.");
  if (value.length > MAX_MERGED_DATASET_COLUMNS) {
    fail("invalid_schema", "The schema has too many columns.");
  }
  const columns: MergeOutputColumn[] = [];
  const names = new Set<string>();
  for (const item of value) {
    const column = asRecord(item, "A column is not an object.", "invalid_schema");
    const name = identifier(column.name, "A column name", "invalid_schema");
    if (names.has(name.toLowerCase())) fail("invalid_schema", "A column name is repeated.");
    names.add(name.toLowerCase());
    if (typeof column.nullable !== "boolean") {
      fail("invalid_schema", "A column nullable flag is not a boolean.");
    }
    columns.push({
      name,
      type: requiredText(column.type, "A column type", MAX_TYPE, "invalid_schema"),
      nullable: column.nullable,
    });
  }
  return columns;
}

function parseSourceRef(value: unknown, label: string): MergeSourceRef {
  const side = asRecord(value, `${label} is not an object.`, "invalid_spec");
  for (const key of Object.keys(side)) {
    if (key !== "dataSourceId" && key !== "resource") fail("invalid_spec", `${label} has an unknown field.`);
  }
  const dataSourceId = typeof side.dataSourceId === "string" ? side.dataSourceId.trim() : "";
  if (!SOURCE_ID.test(dataSourceId)) fail("invalid_spec", `${label} data source id is not valid.`);
  const resource = requiredText(side.resource, `${label} resource`, MAX_RESOURCE, "invalid_spec");
  try {
    splitResourceName(resource);
  } catch (cause) {
    if (cause instanceof QueryValidationError) fail("invalid_spec", `${label} resource is not valid.`);
    throw cause;
  }
  return { dataSourceId, resource };
}

function parseKeys(value: unknown): MergeJoinKey[] {
  if (!Array.isArray(value) || value.length < 1 || value.length > MAX_MERGE_KEYS) {
    fail("invalid_spec", "The join needs 1 to 8 keys.");
  }
  const seen = new Set<string>();
  return value.map((item) => {
    const key = asRecord(item, "A join key is not an object.", "invalid_spec");
    const left = identifier(key.left, "A join key");
    const right = identifier(key.right, "A join key");
    const id = `${left}\u0000${right}`;
    if (seen.has(id)) fail("invalid_spec", "A join key is repeated.");
    seen.add(id);
    return { left, right };
  });
}

function parseColumns(value: unknown): MergeColumn[] {
  if (!Array.isArray(value) || value.length < 1 || value.length > MAX_MERGED_DATASET_COLUMNS) {
    fail("invalid_spec", "The column list is empty or too long.");
  }
  const seen = new Set<string>();
  return value.map((item) => {
    const column = asRecord(item, "A column map is not an object.", "invalid_spec");
    const output = identifier(column.output, "An output name");
    if (seen.has(output.toLowerCase())) fail("invalid_spec", "An output name is repeated.");
    seen.add(output.toLowerCase());
    if (column.source !== "a" && column.source !== "b") fail("invalid_spec", "A column source is not a or b.");
    const parsed: MergeColumn = {
      output,
      source: column.source,
      column: identifier(column.column, "A source column"),
    };
    if (column.coerce !== undefined) {
      parsed.coerce = oneOf<ValueCoercion>(column.coerce, VALUE_COERCIONS, "A coerce value is not valid.");
    }
    return parsed;
  });
}

function filterValue(op: FilterOperator, value: unknown): void {
  const scalar = (item: unknown) => item === null || typeof item === "string" || typeof item === "boolean" || (typeof item === "number" && Number.isFinite(item));
  if (op === "in") {
    if (!Array.isArray(value) || value.some((item) => !scalar(item))) {
      fail("invalid_spec", "The in operator needs a list of values.");
    }
    return;
  }
  if (Array.isArray(value) || !scalar(value)) fail("invalid_spec", "A filter value is not a scalar.");
  if ((op === "like" || op === "ilike") && typeof value !== "string") {
    fail("invalid_spec", "The like operator needs text.");
  }
}

function parseFilters(value: unknown): MergeFilter[] {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > MAX_MERGE_FILTERS) fail("invalid_spec", "The filter list is too long.");
  return value.map((item) => {
    const filter = asRecord(item, "A filter is not an object.", "invalid_spec");
    if (filter.source !== "a" && filter.source !== "b") fail("invalid_spec", "A filter source is not a or b.");
    const op = oneOf<FilterOperator>(filter.op, FILTER_OPERATORS, "A filter operator is not supported.");
    filterValue(op, filter.value);
    return {
      source: filter.source,
      column: identifier(filter.column, "A filter column"),
      op,
      value: filter.value,
    };
  });
}

function sameSchema(left: MergeOutputColumn, right: unknown): boolean {
  const column = asRecord(right, "An output column is not an object.", "invalid_schema");
  return column.name === left.name && column.type === left.type && column.nullable === left.nullable;
}

const PLAN_FIELDS = new Set(["version", "sources", "steps", "outputSchema", "engine"]);
const PLAN_SOURCE_FIELDS = new Set(["alias", "dataSourceId", "resource"]);
const JOIN_STEP_FIELDS = new Set([
  "op",
  "as",
  "left",
  "right",
  "joinType",
  "keys",
  "columns",
  "filters",
  "dedupe",
  "keyCoercion",
  "keyNormalize",
  "guard",
]);
const UNION_STEP_FIELDS = new Set(["op", "as", "inputs", "mapping", "provenance", "dedupe"]);

function knownFields(record: Record<string, unknown>, allowed: ReadonlySet<string>, message: string): void {
  for (const key of Object.keys(record)) {
    if (!allowed.has(key)) fail("invalid_spec", message);
  }
}

function parsePlanSource(value: unknown, index: number): MergePlanSource {
  const source = asRecord(value, "A source is not an object.", "invalid_spec");
  knownFields(source, PLAN_SOURCE_FIELDS, "A source has an unknown field.");
  const ref = parseSourceRef(
    { dataSourceId: source.dataSourceId, resource: source.resource },
    `Source ${index + 1}`,
  );
  return { alias: identifier(source.alias, "A source alias"), ...ref };
}

function parsePlanColumns(value: unknown): MergePlanColumn[] {
  if (!Array.isArray(value) || value.length < 1 || value.length > MAX_MERGED_DATASET_COLUMNS) {
    fail("invalid_spec", "The column list is empty or too long.");
  }
  const seen = new Set<string>();
  return value.map((item) => {
    const column = asRecord(item, "A column map is not an object.", "invalid_spec");
    knownFields(column, new Set(["output", "from", "column", "coerce"]), "A column map has an unknown field.");
    const output = identifier(column.output, "An output name");
    if (seen.has(output.toLowerCase())) fail("invalid_spec", "An output name is repeated.");
    seen.add(output.toLowerCase());
    const parsed: MergePlanColumn = {
      output,
      from: identifier(column.from, "A column source"),
      column: identifier(column.column, "A source column"),
    };
    if (column.coerce !== undefined) {
      parsed.coerce = oneOf(column.coerce, VALUE_COERCIONS, "A coerce value is not valid.");
    }
    return parsed;
  });
}

function parsePlanFilters(value: unknown): MergePlanFilter[] {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > MAX_MERGE_FILTERS) fail("invalid_spec", "The filter list is too long.");
  return value.map((item) => {
    const filter = asRecord(item, "A filter is not an object.", "invalid_spec");
    knownFields(filter, new Set(["from", "column", "op", "value"]), "A filter has an unknown field.");
    const op = oneOf<FilterOperator>(filter.op, FILTER_OPERATORS, "A filter operator is not supported.");
    filterValue(op, filter.value);
    return {
      from: identifier(filter.from, "A filter source"),
      column: identifier(filter.column, "A filter column"),
      op,
      value: filter.value,
    };
  });
}

function parseUnionMapping(value: unknown): NonNullable<MergeUnionStep["mapping"]> {
  if (!Array.isArray(value) || value.length < 1 || value.length > MAX_MERGED_DATASET_COLUMNS) {
    fail("invalid_spec", "The column map is empty or too long.");
  }
  const seen = new Set<string>();
  return value.map((item) => {
    const column = asRecord(item, "A column map is not an object.", "invalid_spec");
    knownFields(column, new Set(["output", "from", "coerce"]), "A column map has an unknown field.");
    const output = identifier(column.output, "An output name");
    if (seen.has(output.toLowerCase())) fail("invalid_spec", "An output name is repeated.");
    seen.add(output.toLowerCase());
    if (!Array.isArray(column.from) || column.from.length < 1) fail("invalid_spec", "A mapped column needs a source column.");
    const from = column.from.map((binding) => {
      const row = asRecord(binding, "A column binding is not an object.", "invalid_spec");
      knownFields(row, new Set(["input", "column"]), "A column binding has an unknown field.");
      return { input: identifier(row.input, "A mapping input"), column: identifier(row.column, "A source column") };
    });
    return {
      output,
      from,
      ...(column.coerce === undefined ? {} : { coerce: oneOf(column.coerce, VALUE_COERCIONS, "A coerce value is not valid.") }),
    };
  });
}

function parseJoinStep(step: Record<string, unknown>): MergeJoinStep {
  knownFields(step, JOIN_STEP_FIELDS, "A join step has an unknown field.");
  const dedupe = step.dedupe === undefined ? "all" : oneOf(step.dedupe, DEDUPE_RULES, "The dedupe rule is not valid.");
  const keyCoercion = step.keyCoercion === undefined ? "strict" : oneOf(step.keyCoercion, KEY_COERCIONS, "The key coercion is not valid.");
  return {
    op: "join",
    ...(step.as === undefined ? {} : { as: identifier(step.as, "A step name") }),
    left: identifier(step.left, "A join input"),
    right: identifier(step.right, "A join input"),
    joinType: oneOf(step.joinType, JOIN_TYPES, "The join type is not valid."),
    keys: parseKeys(step.keys),
    columns: parsePlanColumns(step.columns),
    filters: parsePlanFilters(step.filters),
    dedupe,
    keyCoercion,
    ...normalizeField(parseNormalize(step.keyNormalize)),
    ...guardField(parseGuard(step.guard)),
  };
}

function parseUnionStep(step: Record<string, unknown>): MergeUnionStep {
  knownFields(step, UNION_STEP_FIELDS, "A union step has an unknown field.");
  if (!Array.isArray(step.inputs) || step.inputs.length < 2 || step.inputs.length > MAX_MERGE_SOURCES) {
    fail("invalid_spec", "A union needs two or more inputs.");
  }
  const inputs = step.inputs.map((input) => identifier(input, "A union input"));
  const provenance =
    step.provenance === undefined
      ? DEFAULT_PROVENANCE_COLUMN
      : step.provenance === false
        ? false
        : identifier(step.provenance, "A provenance column");
  return {
    op: "union",
    ...(step.as === undefined ? {} : { as: identifier(step.as, "A step name") }),
    inputs,
    ...(step.mapping === undefined ? {} : { mapping: parseUnionMapping(step.mapping) }),
    provenance,
    dedupe: step.dedupe === undefined ? "all" : oneOf(step.dedupe, DEDUPE_RULES, "The dedupe rule is not valid."),
  };
}

function finalNames(step: MergeStep): string[] | undefined {
  if (step.op === "join") return step.columns.map((column) => column.output);
  if (!step.mapping) return undefined;
  const names = step.mapping.map((column) => column.output);
  return step.provenance === false ? names : [step.provenance, ...names];
}

function parsePlan(spec: Record<string, unknown>, schema: readonly MergeOutputColumn[]): MergePlan {
  knownFields(spec, PLAN_FIELDS, "The spec has an unknown field.");
  if (!Array.isArray(spec.sources) || spec.sources.length < 2 || spec.sources.length > MAX_MERGE_SOURCES) {
    fail("invalid_spec", "Name two or more sources.");
  }
  if (!Array.isArray(spec.steps) || spec.steps.length < 1 || spec.steps.length > MAX_MERGE_STEPS) {
    fail("invalid_spec", "Add at least one step.");
  }
  const sources = spec.sources.map((item, index) => parsePlanSource(item, index));
  const aliases = new Set<string>();
  const resources = new Set<string>();
  for (const source of sources) {
    if (aliases.has(source.alias.toLowerCase())) fail("invalid_spec", "A source alias is repeated.");
    aliases.add(source.alias.toLowerCase());
    const id = `${source.dataSourceId}\u0000${source.resource}`;
    if (resources.has(id)) fail("invalid_spec", "A source resource is repeated.");
    resources.add(id);
  }
  const steps = spec.steps.map((item) => {
    const step = asRecord(item, "A step is not an object.", "invalid_spec");
    if (step.op === "join") return parseJoinStep(step);
    if (step.op === "union") return parseUnionStep(step);
    fail("invalid_spec", "A step must join or stack rows.");
  });
  const names = finalNames(steps[steps.length - 1]!);
  if (names && (schema.length !== names.length || schema.some((column, index) => column.name !== names[index]))) {
    fail("invalid_schema", "The schema does not match the column list.");
  }
  if (spec.outputSchema !== undefined) {
    if (!Array.isArray(spec.outputSchema) || spec.outputSchema.length !== schema.length || spec.outputSchema.some((column, index) => !sameSchema(schema[index]!, column))) {
      fail("invalid_schema", "The output schema does not match the schema.");
    }
  }
  return {
    version: 2,
    sources,
    steps,
    outputSchema: schema.map((column) => ({ ...column })),
    ...engineField(parseEngine(spec.engine)),
  };
}

function parseSpec(value: unknown, schema: readonly MergeOutputColumn[]): MergeSpec | MergePlan {
  const spec = asRecord(value, "The spec is not an object.", "invalid_spec");
  if (spec.version === 2) return parsePlan(spec, schema);
  if ("version" in spec || "sources" in spec || "steps" in spec) {
    fail("invalid_spec", "Set version to 2 to use sources and steps.");
  }
  for (const key of Object.keys(spec)) {
    if (!SPEC_FIELDS.has(key)) fail("invalid_spec", "The spec has an unknown field.");
  }
  const sourceA = parseSourceRef(spec.sourceA, "Source A");
  const sourceB = parseSourceRef(spec.sourceB, "Source B");
  if (sourceA.dataSourceId === sourceB.dataSourceId && sourceA.resource === sourceB.resource) {
    fail("invalid_spec", "The two sources are the same resource.");
  }
  const columns = parseColumns(spec.columns);
  if (schema.length !== columns.length || schema.some((column, index) => column.name !== columns[index]?.output)) {
    fail("invalid_schema", "The schema does not match the column list.");
  }
  if (spec.outputSchema !== undefined) {
    if (!Array.isArray(spec.outputSchema) || spec.outputSchema.length !== schema.length || spec.outputSchema.some((column, index) => !sameSchema(schema[index]!, column))) {
      fail("invalid_schema", "The output schema does not match the schema.");
    }
  }
  return {
    sourceA,
    sourceB,
    joinType: oneOf(spec.joinType, JOIN_TYPES, "The join type is not valid."),
    keys: parseKeys(spec.keys),
    columns,
    filters: parseFilters(spec.filters),
    dedupe: spec.dedupe === undefined ? "all" : oneOf(spec.dedupe, DEDUPE_RULES, "The dedupe rule is not valid."),
    keyCoercion: spec.keyCoercion === undefined ? "strict" : oneOf(spec.keyCoercion, KEY_COERCIONS, "The key coercion is not valid."),
    ...normalizeField(parseNormalize(spec.keyNormalize)),
    outputSchema: schema.map((column) => ({ ...column })),
    ...guardField(parseGuard(spec.guard)),
    ...engineField(parseEngine(spec.engine)),
  };
}

const MERGE_ENGINES = new Set(["auto", "memory", "duckdb"]);

function parseEngine(value: unknown): "auto" | "memory" | "duckdb" | undefined {
  if (value === undefined) return undefined;
  if (typeof value === "string" && MERGE_ENGINES.has(value)) return value as "auto" | "memory" | "duckdb";
  fail("invalid_spec", "The engine must be auto, memory, or duckdb.");
}

function engineField(engine: "auto" | "memory" | "duckdb" | undefined): { engine?: "auto" | "memory" | "duckdb" } {
  return engine === undefined ? {} : { engine };
}

function parseNormalize(value: unknown): KeyNormalize | undefined {
  if (value === undefined) return undefined;
  const record = asRecord(value, "The key normalization is not an object.", "invalid_spec");
  for (const key of Object.keys(record)) {
    if (key !== "lower" && key !== "trim") fail("invalid_spec", "The key normalization has an unknown field.");
  }
  const stored: KeyNormalize = {};
  if (record.trim !== undefined) {
    if (typeof record.trim !== "boolean") fail("invalid_spec", "trim must be true or false.");
    if (record.trim) stored.trim = true;
  }
  if (record.lower !== undefined) {
    if (typeof record.lower !== "boolean") fail("invalid_spec", "lower must be true or false.");
    if (record.lower) stored.lower = true;
  }
  return stored.trim || stored.lower ? stored : undefined;
}

function normalizeField(value: KeyNormalize | undefined): { keyNormalize: KeyNormalize } | Record<string, never> {
  return value ? { keyNormalize: value } : {};
}

function parseGuard(value: unknown): MergeFanOutGuard | undefined {
  if (value === undefined) return undefined;
  const guard = asRecord(value, "The fan-out guard is not an object.", "invalid_spec");
  for (const key of Object.keys(guard)) {
    if (key !== "maxRatio") fail("invalid_spec", "The fan-out guard has an unknown field.");
  }
  if (guard.maxRatio === undefined) return {};
  if (
    typeof guard.maxRatio !== "number" ||
    !Number.isFinite(guard.maxRatio) ||
    guard.maxRatio <= 0 ||
    guard.maxRatio > 10_000
  ) {
    fail("invalid_spec", "The fan-out limit must be a positive number.");
  }
  return { maxRatio: guard.maxRatio };
}

function guardField(guard: MergeFanOutGuard | undefined): { guard: MergeFanOutGuard } | Record<string, never> {
  return guard ? { guard } : {};
}

function parseRow(value: unknown, schema: readonly MergeOutputColumn[]): Record<string, unknown> {
  const row = asRecord(value, "A row is not an object.", "invalid_row");
  if (Object.getOwnPropertySymbols(row).length > 0) fail("invalid_row", "A row is not JSON.");
  const names = new Set(schema.map((column) => column.name));
  for (const key of Object.keys(row)) {
    if (!names.has(key)) fail("invalid_row", "A row has a column that is not in the schema.");
  }
  const stored: Record<string, unknown> = {};
  for (const column of schema) {
    if (!Object.hasOwn(row, column.name)) fail("invalid_row", "A row omits a column.");
    const cell = row[column.name];
    if (cell === null && !column.nullable) fail("invalid_row", "A required column is null.");
    assertCell(cell, 0);
    stored[column.name] = cell;
  }
  if (jsonBytes(stored) > MAX_ROW_BYTES) fail("invalid_row", "A row is too large to store.");
  return stored;
}

function parsePrompt(value: unknown): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== "string") fail("invalid_body", "The prompt is not text.");
  const text = value.trim();
  if (text.length === 0) return null;
  if (text.length > MAX_MERGED_PROMPT_TEXT) fail("invalid_body", "The prompt is too long.");
  return text;
}

interface ParsedImport {
  name: string;
  description: string;
  prompt: string | null;
  spec: MergeSpec | MergePlan | null;
  schema: MergeOutputColumn[];
  rows: Record<string, unknown>[];
  truncated: boolean;
}

export function parseMergedDatasetInput(input: unknown): ParsedImport {
  const body = asRecord(input, "The import payload is not an object.");
  for (const key of Object.keys(body)) {
    if (!IMPORT_FIELDS.has(key)) fail("invalid_body", "The import has an unknown field.");
  }
  if (body.truncated !== undefined && typeof body.truncated !== "boolean") {
    fail("invalid_body", "The truncated flag is not a boolean.");
  }
  const description = optionalText(body.description, "The description", MAX_DESCRIPTION, "invalid_body");
  const schema = parseSchema(body.schema);
  const rows = body.rows;
  if (!Array.isArray(rows)) fail("invalid_row", "The rows are not a list.");
  if (rows.length > MAX_MERGED_DATASET_ROWS) fail("invalid_row", "The import has too many rows.");
  if (body.rowCount !== undefined && body.rowCount !== rows.length) {
    fail("invalid_body", "The row count does not match the rows.");
  }
  return {
    name: requiredText(body.name, "The name", MAX_NAME, "invalid_body"),
    description,
    prompt: parsePrompt(body.prompt),
    spec: body.spec === undefined || body.spec === null ? null : parseSpec(body.spec, schema),
    schema,
    rows: rows.map((row) => parseRow(row, schema)),
    truncated: body.truncated === true,
  };
}

/** The person who reads datasets, and the workspace that the request selected. */
export interface DatasetViewer {
  userId: string;
  workspaceId: string;
  /** False when the person has the viewer role in the workspace. */
  canEdit: boolean;
  /** True when the person manages the workspace. */
  canManage: boolean;
}

export function datasetViewer(auth: WorkspaceAuthContext): DatasetViewer {
  return {
    userId: auth.user.id,
    workspaceId: auth.workspace.id,
    canEdit: auth.workspace.role !== "viewer",
    canManage: auth.workspace.canManage,
  };
}

function visibilityOf(row: DatasetDoc): DatasetVisibility {
  return row.visibility ?? { kind: "workspace", userIds: [] };
}

/**
 * Match each dataset that the viewer can see.
 * A document without a visibility value has `workspace` visibility.
 */
function visibleTo(viewer: DatasetViewer): Filter<DatasetDoc> {
  const clauses: Filter<DatasetDoc>[] = [
    { workspaceId: viewer.workspaceId, "visibility.kind": { $in: ["workspace", null] } },
    { "visibility.kind": "organization" },
    {
      "visibility.kind": "people",
      $or: [{ createdBy: viewer.userId }, { "visibility.userIds": viewer.userId }],
    },
  ];
  if (viewer.canManage) clauses.push({ workspaceId: viewer.workspaceId, "visibility.kind": "people" });
  return { $or: clauses } as Filter<DatasetDoc>;
}

/** The creator or a workspace manager can change the visibility. They must have editor access to the owner workspace. */
function canManageDataset(row: DatasetDoc, viewer: DatasetViewer): boolean {
  if (row.workspaceId !== viewer.workspaceId || !viewer.canEdit) return false;
  return row.createdBy === viewer.userId || viewer.canManage;
}

async function findVisible(viewer: DatasetViewer, id: string): Promise<DatasetDoc | null> {
  return (await datasets()).findOne({ $and: [{ _id: id }, visibleTo(viewer)] });
}

/** Recheck that the user and the selected workspace still grant access. */
export async function recheckViewer(viewer: DatasetViewer): Promise<boolean> {
  const user = await findUserById(viewer.userId);
  if (!user || !isActiveAccount(user)) return false;
  try {
    await getWorkspace(toPublicUser(user), viewer.workspaceId);
    return true;
  } catch (cause) {
    if (cause instanceof WorkspaceError) return false;
    throw cause;
  }
}

export function audienceRevisionOf(row: DatasetDoc): number {
  return typeof row.audienceRevision === "number" && Number.isInteger(row.audienceRevision) && row.audienceRevision >= 1
    ? row.audienceRevision
    : 1;
}

function specSources(spec: MergeSpec | MergePlan | null): MergeSourceRef[] {
  if (!spec) return [];
  if (isMergePlan(spec)) return spec.sources.map((source) => ({ dataSourceId: source.dataSourceId, resource: source.resource }));
  return [spec.sourceA, spec.sourceB];
}

function guardPolicyOf(spec: MergeSpec | MergePlan | null): MergeFanOutGuard | null {
  if (!spec) return null;
  if (!isMergePlan(spec)) return spec.guard ?? null;
  for (const step of spec.steps) {
    if (step.op === "join" && step.guard) return step.guard;
  }
  return null;
}

async function sourceRevisionsFor(
  access: DataSourceAccess,
  spec: MergeSpec | MergePlan | null,
): Promise<DatasetRefreshSourceRevision[]> {
  const revisions: DatasetRefreshSourceRevision[] = [];
  const seen = new Set<string>();
  for (const ref of specSources(spec)) {
    if (seen.has(ref.dataSourceId)) continue;
    seen.add(ref.dataSourceId);
    const source = await getDataSource(access, ref.dataSourceId);
    if (!source) {
      throw new DatasetError(400, `Source data source does not exist.`, "source_not_found");
    }
    revisions.push({ dataSourceId: source.id, revision: source.updatedAt });
  }
  return revisions;
}

/** Build the stored refresh record. HTTP import stays static. */
export async function buildRefreshRecord(input: {
  workspaceId: string;
  spec: MergeSpec | MergePlan | null;
  schema: MergeOutputColumn[];
  access: DataSourceAccess;
  approval?: { userId: string; tokenId?: string | null };
}): Promise<DatasetRefreshDoc> {
  const sourceRevisions = input.spec ? await sourceRevisionsFor(input.access, input.spec) : [];
  const approved = Boolean(input.approval && input.spec);
  return {
    mode: approved ? "approved" : "static",
    recipe: input.spec,
    schema: input.schema.map((column) => ({ ...column })),
    guardPolicy: guardPolicyOf(input.spec),
    sourceRevisions,
    ownerWorkspaceId: input.workspaceId,
    approvingUserId: approved ? input.approval!.userId : null,
    approvingTokenId: approved ? (input.approval!.tokenId ?? null) : null,
    audienceRevision: 1,
    approvedAt: approved ? nowIso() : null,
    pause: approved ? null : "static",
    sensitive: false,
    publicationActive: false,
  };
}

/** Load a visible dataset document after a current access recheck. */
export async function getVisibleDatasetDoc(viewer: DatasetViewer, id: string): Promise<DatasetDoc | null> {
  if (!(await recheckViewer(viewer))) return null;
  return findVisible(viewer, id);
}

function toRecord(row: DatasetDoc, viewer: DatasetViewer): DatasetRecord {
  const visibility = visibilityOf(row);
  return {
    id: row._id,
    workspaceId: row.workspaceId,
    name: row.name,
    description: row.description,
    origin: row.origin,
    rowCount: row.rowCount,
    truncated: row.truncated,
    schema: row.schema,
    provenance: {
      prompt: row.prompt,
      spec: row.spec,
      sources: row.sources,
      createdAt: row.createdAt,
    },
    ...(row.quality ? { quality: row.quality } : {}),
    createdAt: row.createdAt,
    createdBy: row.createdBy,
    visibility: { kind: visibility.kind, userIds: [...visibility.userIds] },
    canManage: canManageDataset(row, viewer),
  };
}

async function sourceRef(access: DataSourceAccess, role: string, ref: MergeSourceRef): Promise<DatasetSourceRef> {
  const source = await getDataSource(access, ref.dataSourceId);
  if (!source) {
    const side = role === "a" ? "A" : role === "b" ? "B" : role;
    throw new DatasetError(400, `Source ${side} data source does not exist.`, "source_not_found");
  }
  return {
    role,
    dataSourceId: source.id,
    name: source.name,
    kind: source.kind,
    resource: ref.resource,
  };
}

async function removeStoredDataset(workspaceId: string, id: string): Promise<void> {
  await (await datasets()).deleteOne({ _id: id, workspaceId });
  await (await datasetRows()).deleteMany({ datasetId: id, workspaceId });
  await (await refreshJobs()).deleteMany({ datasetId: id, workspaceId });
}

/**
 * Delete one dataset and its rows.
 * The viewer must see the dataset, have editor access, and select the owner workspace.
 * Return false when Dash removes nothing.
 */
export async function deleteDataset(viewer: DatasetViewer, id: string): Promise<boolean> {
  const row = await findVisible(viewer, id);
  if (!row || row.workspaceId !== viewer.workspaceId || !viewer.canEdit) return false;
  await removeStoredDataset(row.workspaceId, id);
  return true;
}

/** Each dataset that the viewer can see, from the selected workspace and from other workspaces. */
export async function listDatasets(viewer: DatasetViewer): Promise<DatasetRecord[]> {
  if (!(await recheckViewer(viewer))) return [];
  const rows = await (await datasets()).find(visibleTo(viewer)).sort({ createdAt: -1, _id: -1 }).toArray();
  return rows.map((row) => toRecord(row, viewer));
}

export async function getDataset(viewer: DatasetViewer, id: string): Promise<DatasetRecord | undefined> {
  const row = await getVisibleDatasetDoc(viewer, id);
  return row ? toRecord(row, viewer) : undefined;
}

/** Every stored row, in import order. Export reads this list. */
export async function readDatasetRows(
  viewer: DatasetViewer,
  id: string,
): Promise<Record<string, unknown>[] | undefined> {
  const dataset = await getDataset(viewer, id);
  if (!dataset) return undefined;
  const chunks = await (await datasetRows())
    .find({ datasetId: id, workspaceId: dataset.workspaceId })
    .sort({ index: 1 })
    .toArray();
  return chunks.flatMap((chunk) => chunk.rows);
}

const VISIBILITY_FIELDS = new Set(["kind", "userIds"]);
const USER_ID = /^[A-Za-z0-9_:-]{1,128}$/;

/** Parse a visibility payload. The creator always sees the dataset, so the list does not keep the creator. */
async function parseVisibility(input: unknown, createdBy: string): Promise<DatasetVisibility> {
  const body = asRecord(input, "The visibility is not an object.", "invalid_visibility");
  for (const key of Object.keys(body)) {
    if (!VISIBILITY_FIELDS.has(key)) fail("invalid_visibility", "The visibility has an unknown field.");
  }
  if (typeof body.kind !== "string" || !(DATASET_VISIBILITIES as readonly string[]).includes(body.kind)) {
    fail("invalid_visibility", "The visibility kind is not valid.");
  }
  const kind = body.kind as DatasetVisibilityKind;
  if (kind !== "people") {
    if (body.userIds !== undefined && (!Array.isArray(body.userIds) || body.userIds.length > 0)) {
      fail("invalid_visibility", "Only people visibility takes a list of people.");
    }
    return { kind, userIds: [] };
  }
  if (!Array.isArray(body.userIds)) fail("invalid_visibility", "The list of people is not a list.");
  if (body.userIds.length > MAX_DATASET_PEOPLE) fail("invalid_visibility", "The list of people is too long.");
  const ids: string[] = [];
  for (const item of body.userIds) {
    if (typeof item !== "string" || !USER_ID.test(item)) fail("invalid_visibility", "A person id is not valid.");
    if (item !== createdBy && !ids.includes(item)) ids.push(item);
  }
  if (ids.length > 0) {
    const found = await (await users()).countDocuments({ _id: { $in: ids } });
    if (found !== ids.length) fail("unknown_person", "A person in the list is not an organization member.");
  }
  return { kind: "people", userIds: ids };
}

/**
 * Change who can see one dataset.
 * Only the creator or a manager of the owner workspace can do this, from that workspace.
 */
export async function setDatasetVisibility(
  viewer: DatasetViewer,
  id: string,
  input: unknown,
): Promise<DatasetRecord> {
  const row = await findVisible(viewer, id);
  if (!row) throw new DatasetError(404, "Dataset not found", "not_found");
  if (!canManageDataset(row, viewer)) {
    throw new DatasetError(
      403,
      "Only the creator or a workspace manager can change who can see this dataset.",
      "forbidden",
    );
  }
  const visibility = await parseVisibility(input, row.createdBy);
  const audienceRevision = audienceRevisionOf(row) + 1;
  const refresh = row.refresh
    ? { ...row.refresh, audienceRevision, pause: "audience_change" as const, publicationActive: false }
    : undefined;
  await (
    await datasets()
  ).updateOne(
    { _id: id, workspaceId: row.workspaceId },
    { $set: { visibility, audienceRevision, ...(refresh ? { refresh } : {}) } },
  );
  return toRecord({ ...row, visibility, audienceRevision, ...(refresh ? { refresh } : {}) }, viewer);
}

export async function importMergedDataset(input: {
  workspaceId: string;
  createdBy: string;
  origin: string;
  payload: unknown;
  /** Quality from the merge run. The HTTP import does not send this. */
  quality?: MergeQuality;
  /** Omit this to hide a source that has no owner. */
  access?: DataSourceAccess;
  /** Present on a builder or MCP save. HTTP import omits this, so the dataset stays static. */
  approval?: { userId: string; tokenId?: string | null };
}): Promise<DatasetImportSummary> {
  const parsed = parseMergedDatasetInput(input.payload);
  const access = input.access ?? { workspaceId: input.workspaceId, includeUnowned: false };
  const sources = parsed.spec
    ? isMergePlan(parsed.spec)
      ? await Promise.all(parsed.spec.sources.map((source) => sourceRef(access, source.alias, source)))
      : [await sourceRef(access, "a", parsed.spec.sourceA), await sourceRef(access, "b", parsed.spec.sourceB)]
    : [];
  await assertUserExists(input.createdBy);
  const id = randomId();
  const createdAt = nowIso();
  const refresh = await buildRefreshRecord({
    workspaceId: input.workspaceId,
    spec: parsed.spec,
    schema: parsed.schema,
    access,
    approval: input.approval,
  });
  await (
    await datasets()
  ).insertOne({
    _id: id,
    workspaceId: input.workspaceId,
    name: parsed.name,
    description: parsed.description,
    origin: "merged",
    schema: parsed.schema,
    rowCount: parsed.rows.length,
    truncated: parsed.truncated,
    prompt: parsed.prompt,
    spec: parsed.spec,
    sources,
    createdBy: input.createdBy,
    createdAt,
    visibility: { kind: "workspace", userIds: [] },
    audienceRevision: 1,
    refresh,
    ...(input.quality ? { quality: input.quality } : {}),
  });
  try {
    const collection = await datasetRows();
    for (let index = 0; index * DATASET_CHUNK_ROWS < parsed.rows.length; index += 1) {
      const slice = parsed.rows.slice(index * DATASET_CHUNK_ROWS, (index + 1) * DATASET_CHUNK_ROWS);
      await collection.insertOne({
        _id: randomId(),
        datasetId: id,
        workspaceId: input.workspaceId,
        index,
        rows: slice,
      });
    }
  } catch {
    await removeStoredDataset(input.workspaceId, id);
    throw new DatasetError(500, "The import failed. No dataset was saved.", "import_failed");
  }
  const stored = await (await datasets()).findOne({ _id: id, workspaceId: input.workspaceId });
  if (!stored) throw new DatasetError(500, "The import failed. No dataset was saved.", "import_failed");
  return {
    id: stored._id,
    name: stored.name,
    rowCount: stored.rowCount,
    schema: stored.schema,
    url: datasetUrl(input.origin, { id: stored._id, workspaceId: stored.workspaceId }),
  };
}

export function parseDatasetPage(
  offsetText: string | null,
  limitText: string | null,
): { offset: number; limit: number } {
  const offset = offsetText === null || offsetText === "" ? 0 : Number(offsetText);
  const limit = limitText === null || limitText === "" ? DATASET_PAGE_SIZE : Number(limitText);
  if (!Number.isInteger(offset) || offset < 0 || offset > MAX_MERGED_DATASET_ROWS) {
    throw new DatasetError(400, "The offset is not a valid page start.", "invalid_page");
  }
  if (!Number.isInteger(limit) || limit < 1 || limit > DATASET_PAGE_MAX) {
    throw new DatasetError(400, `The limit must be from 1 to ${DATASET_PAGE_MAX}.`, "invalid_page");
  }
  return { offset, limit };
}

export async function readDatasetPage(
  viewer: DatasetViewer,
  id: string,
  offset: number,
  limit: number,
): Promise<DatasetPage | undefined> {
  const dataset = await getDataset(viewer, id);
  if (!dataset) return undefined;
  const empty = {
    schema: dataset.schema,
    rows: [] as Record<string, unknown>[],
    offset,
    limit,
    rowCount: dataset.rowCount,
    truncated: dataset.truncated,
  };
  if (dataset.rowCount === 0 || offset >= dataset.rowCount) return empty;
  const start = Math.floor(offset / DATASET_CHUNK_ROWS);
  const last = Math.min(offset + limit, dataset.rowCount) - 1;
  const end = Math.floor(last / DATASET_CHUNK_ROWS);
  const chunks = await (
    await datasetRows()
  )
    .find({ datasetId: id, workspaceId: dataset.workspaceId, index: { $gte: start, $lte: end } })
    .sort({ index: 1 })
    .toArray();
  const rows: Record<string, unknown>[] = [];
  for (const chunk of chunks) {
    const base = chunk.index * DATASET_CHUNK_ROWS;
    for (let index = 0; index < chunk.rows.length; index += 1) {
      const absolute = base + index;
      if (absolute < offset || absolute >= offset + limit) continue;
      const row = chunk.rows[index];
      if (row) rows.push(row);
    }
  }
  return { ...empty, rows };
}
