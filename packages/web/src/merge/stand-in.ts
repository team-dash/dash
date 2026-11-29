import type { AdapterColumn, AdapterResource, AdapterSchema } from "@dash/core";
import { randomId } from "../server/crypto.ts";
import type {
  DatasetExporter,
  DatasetImporter,
  ExportPreferences,
  ExportPreferenceStore,
  ImportedDataset,
  JoinType,
  KeyCoercion,
  MergeAdapters,
  MergeColumn,
  MergeExecuteOptions,
  MergeFilter,
  MergeJoinKey,
  MergeOutputColumn,
  MergeProposal,
  MergeProposalStore,
  MergeResult,
  MergeSchemaPair,
  MergeSpec,
  MergeSpecInput,
  ValueCoercion,
} from "./contracts.ts";
import {
  DEDUPE_RULES,
  JOIN_TYPES,
  KEY_COERCIONS,
  VALUE_COERCIONS,
} from "./contracts.ts";
import { MergeExecutionError, MergeSpecError } from "./errors.ts";

/**
 * Stand-in `validateMergeSpec` and `executeMerge`.
 * Import those functions from `@dash/merge` when pull request 140 lands.
 * This stand-in stops at the row cap. The package throws past the cap.
 */

const IDENT = /^[A-Za-z_][A-Za-z0-9_-]*$/;
const MAX_KEYS = 8;
const MAX_COLUMNS = 64;
const MAX_FILTERS = 32;
const DEFAULT_SOURCE_ROWS = 1000;
const DEFAULT_OUTPUT_ROWS = 1000;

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
]);
const STRING_TYPES = new Set(["string", "text", "varchar", "char", "uuid", "objectid", "json", "jsonb"]);

type TypeFamily = ValueCoercion | "unknown";

export function validateMergeSpec(input: MergeSpecInput, schemas?: MergeSchemaPair): MergeSpec {
  const issues: { path: string; message: string; ambiguous?: boolean }[] = [];
  const fail = (path: string, message: string, ambiguous = false) => {
    issues.push({ path, message, ambiguous });
  };
  if (!input?.sourceA?.dataSourceId || !input?.sourceB?.dataSourceId) {
    fail("sourceA", "Each side of the merge needs a data source.");
  } else if (input.sourceA.dataSourceId === input.sourceB.dataSourceId) {
    fail("sourceB", "Choose two different data sources.");
  }
  if (!includes(JOIN_TYPES, input?.joinType)) fail("joinType", "joinType must be inner, left, or full.");
  const keys = Array.isArray(input?.keys) ? input.keys : [];
  if (keys.length < 1 || keys.length > MAX_KEYS) fail("keys", "Add 1 to 8 join keys.");
  keys.forEach((key, index) => {
    if (!IDENT.test(key?.left ?? "")) fail(`keys.${index}.left`, "The left key is not valid.");
    if (!IDENT.test(key?.right ?? "")) fail(`keys.${index}.right`, "The right key is not valid.");
  });
  const columns = Array.isArray(input?.columns) ? input.columns : [];
  if (columns.length < 1 || columns.length > MAX_COLUMNS) fail("columns", "Add 1 to 64 output columns.");
  const outputs = new Set<string>();
  columns.forEach((column, index) => {
    if (column?.source !== "a" && column?.source !== "b") {
      fail(`columns.${index}.source`, "source must be a or b.");
    }
    if (!IDENT.test(column?.column ?? "")) fail(`columns.${index}.column`, "A column name is not valid.");
    if (!IDENT.test(column?.output ?? "")) fail(`columns.${index}.output`, "An output name is not valid.");
    if (column?.coerce !== undefined && !includes(VALUE_COERCIONS, column.coerce)) {
      fail(`columns.${index}.coerce`, "coerce must be string, number, boolean, or date.");
    }
    const output = (column?.output ?? "").toLowerCase();
    if (output && outputs.has(output)) {
      fail(`columns.${index}.output`, "Two columns use the same output name.", true);
    }
    if (output) outputs.add(output);
  });
  const filters = input?.filters ?? [];
  if (filters.length > MAX_FILTERS) fail("filters", "Use at most 32 filters.");
  if (input?.dedupe !== undefined && !includes(DEDUPE_RULES, input.dedupe)) {
    fail("dedupe", "dedupe must be all, first, or last.");
  }
  if (input?.keyCoercion !== undefined && !includes(KEY_COERCIONS, input.keyCoercion)) {
    fail("keyCoercion", "keyCoercion must be strict, string, or number.");
  }
  throwIssues(issues);

  const joinType = input.joinType;
  const keyCoercion: KeyCoercion = input.keyCoercion ?? "strict";
  const resourceA = schemas ? matchResource(schemas.a, input.sourceA.resource, "sourceA") : null;
  const resourceB = schemas ? matchResource(schemas.b, input.sourceB.resource, "sourceB") : null;
  if (schemas && resourceA && resourceB) {
    checkColumns(columns, resourceA, resourceB);
    checkFilters(filters, resourceA, resourceB);
    if (keyCoercion === "strict") checkKeyFamilies(keys, resourceA, resourceB);
  }
  const computed = outputColumns(columns, joinType, resourceA, resourceB);
  const namesMatch =
    input.outputSchema?.length === computed.length &&
    input.outputSchema.every((column, index) => column.name === computed[index]?.name);
  if (schemas && input.outputSchema && !sameOutput(input.outputSchema, computed)) {
    throw new MergeSpecError("invalid", "outputSchema does not match the columns.", [
      { path: "outputSchema", message: "Omit outputSchema. Dash fills it." },
    ]);
  }
  const outputSchema = !schemas && input.outputSchema && namesMatch ? [...input.outputSchema] : computed;
  return {
    sourceA: { dataSourceId: input.sourceA.dataSourceId, resource: input.sourceA.resource },
    sourceB: { dataSourceId: input.sourceB.dataSourceId, resource: input.sourceB.resource },
    joinType,
    keys: keys.map((key) => ({ left: key.left, right: key.right })),
    columns: columns.map((column) => ({
      output: column.output,
      source: column.source,
      column: column.column,
      ...(column.coerce ? { coerce: column.coerce } : {}),
    })),
    filters: filters.map((filter) => ({
      source: filter.source,
      column: filter.column,
      op: filter.op,
      value: filter.value,
    })),
    dedupe: input.dedupe ?? "all",
    keyCoercion,
    outputSchema,
  };
}

export async function executeMerge(
  spec: MergeSpecInput,
  adapters: MergeAdapters,
  options?: MergeExecuteOptions,
): Promise<MergeResult> {
  const validated = validateMergeSpec(spec);
  const sourceLimit = cap(options?.maxSourceRows, DEFAULT_SOURCE_ROWS);
  const outputLimit = cap(options?.maxOutputRows, DEFAULT_OUTPUT_ROWS);
  const [left, right] = await Promise.all([
    readSide(adapters.a, validated, "a", sourceLimit),
    readSide(adapters.b, validated, "b", sourceLimit),
  ]);
  const rows = joinRows(validated, left.rows, right.rows).slice(0, outputLimit);
  return { schema: validated.outputSchema, rows, rowCount: rows.length };
}

export function createMemoryDatasetImporter(): DatasetImporter {
  const records: ImportedDataset[] = [];
  return {
    async importDataset(input) {
      const dataset: ImportedDataset = {
        id: randomId(),
        name: input.name.trim() || "Merged dataset",
        columns: input.result.schema,
        rowCount: input.result.rowCount,
        truncated: input.truncated,
        sample: input.result.rows.slice(0, 8),
        provenance: input.provenance,
        createdAt: new Date().toISOString(),
      };
      records.unshift(dataset);
      return dataset;
    },
    async listDatasets() {
      return records.slice();
    },
    async getDataset(id) {
      return records.find((dataset) => dataset.id === id) ?? null;
    },
    async removeDataset(id) {
      const index = records.findIndex((dataset) => dataset.id === id);
      if (index >= 0) records.splice(index, 1);
    },
  };
}

export function createMemoryExporter(importer: DatasetImporter): DatasetExporter {
  return {
    async exportDataset(input) {
      const dataset = await importer.getDataset(input.datasetId);
      if (!dataset) throw new MergeExecutionError("Dash could not find the dataset.");
      return {
        datasetId: dataset.id,
        providerId: input.providerId,
        providerLabel: input.providerLabel,
        rowCount: dataset.rowCount,
        exportedAt: new Date().toISOString(),
      };
    },
  };
}

export function createMemoryExportPreferences(
  initial: ExportPreferences = { providerId: null, providerLabel: null, autoExport: false },
): ExportPreferenceStore {
  let current = normalizePreferences(initial);
  return {
    async read() {
      return current;
    },
    async write(next) {
      if (next.autoExport && !next.providerId) {
        throw new MergeExecutionError("Choose a preferred provider before you opt in to auto-export.");
      }
      current = normalizePreferences(next);
      return current;
    },
  };
}

export function createMemoryProposals(): MergeProposalStore {
  const records = new Map<string, MergeProposal>();
  return {
    async save(proposal) {
      records.set(proposal.id, proposal);
    },
    async get(id) {
      return records.get(id) ?? null;
    },
  };
}

function normalizePreferences(value: ExportPreferences): ExportPreferences {
  const providerId = value.providerId?.trim() || null;
  return {
    providerId,
    providerLabel: providerId ? value.providerLabel?.trim() || providerId : null,
    autoExport: Boolean(value.autoExport && providerId),
  };
}

function includes<T extends string>(values: readonly T[], value: unknown): value is T {
  return typeof value === "string" && (values as readonly string[]).includes(value);
}

function throwIssues(issues: { path: string; message: string; ambiguous?: boolean }[]): void {
  if (issues.length === 0) return;
  const ambiguous = issues.some((issue) => issue.ambiguous);
  throw new MergeSpecError(
    ambiguous ? "ambiguous" : "invalid",
    issues.map((issue) => issue.message).join(" "),
    issues.map(({ path, message }) => ({ path, message })),
  );
}

function matchResource(schema: AdapterSchema, resource: string, path: string): AdapterResource {
  const named = schema.resources.filter(
    (item) => item.name === resource || (item.namespace ? `${item.namespace}.${item.name}` === resource : false),
  );
  if (named.length > 1) {
    throw new MergeSpecError("ambiguous", `More than one resource is named ${resource}.`, [
      { path: `${path}.resource`, message: `More than one resource is named ${resource}.` },
    ]);
  }
  if (named.length === 1) return named[0]!;
  const short = resource.split(".").at(-1) ?? resource;
  const shorts = schema.resources.filter((item) => item.name === short);
  if (shorts.length > 1) {
    throw new MergeSpecError("ambiguous", `More than one resource is named ${short}.`, [
      { path: `${path}.resource`, message: `More than one resource is named ${short}.` },
    ]);
  }
  if (shorts.length === 1) return shorts[0]!;
  throw new MergeSpecError("invalid", `The resource ${resource} was not found.`, [
    { path: `${path}.resource`, message: `The resource ${resource} was not found.` },
  ]);
}

function columnOf(resource: AdapterResource, name: string): AdapterColumn | undefined {
  return resource.columns.find((column) => column.name === name);
}

function checkColumns(columns: readonly MergeColumn[], left: AdapterResource, right: AdapterResource): void {
  const issues: { path: string; message: string }[] = [];
  columns.forEach((column, index) => {
    const resource = column.source === "a" ? left : right;
    if (!columnOf(resource, column.column)) {
      issues.push({
        path: `columns.${index}.column`,
        message: `Column ${column.column} is not on ${resource.name}.`,
      });
    }
  });
  throwIssues(issues);
}

function checkFilters(filters: readonly MergeFilter[], left: AdapterResource, right: AdapterResource): void {
  const issues: { path: string; message: string }[] = [];
  filters.forEach((filter, index) => {
    const resource = filter.source === "a" ? left : right;
    if (!columnOf(resource, filter.column)) {
      issues.push({
        path: `filters.${index}.column`,
        message: `Column ${filter.column} is not on ${resource.name}.`,
      });
    }
  });
  throwIssues(issues);
}

function familyOf(type: string): TypeFamily {
  const name = type.toLowerCase();
  if (name === "bool" || name === "boolean") return "boolean";
  if (name.includes("date") || name.includes("time")) return "date";
  if (NUMBER_TYPES.has(name) || name.startsWith("int") || name.startsWith("float")) return "number";
  if (STRING_TYPES.has(name)) return "string";
  return "unknown";
}

function checkKeyFamilies(keys: readonly MergeJoinKey[], left: AdapterResource, right: AdapterResource): void {
  const issues: { path: string; message: string }[] = [];
  keys.forEach((key, index) => {
    const leftType = columnOf(left, key.left)?.type;
    const rightType = columnOf(right, key.right)?.type;
    if (!leftType || !rightType) return;
    const leftFamily = familyOf(leftType);
    const rightFamily = familyOf(rightType);
    if (leftFamily !== "unknown" && rightFamily !== "unknown" && leftFamily !== rightFamily) {
      issues.push({
        path: `keys.${index}`,
        message: `Key ${key.left} and ${key.right} have different types. Set keyCoercion to string or number.`,
      });
    }
  });
  throwIssues(issues);
}

function outputColumns(
  columns: readonly MergeColumn[],
  joinType: JoinType,
  left: AdapterResource | null,
  right: AdapterResource | null,
): MergeOutputColumn[] {
  return columns.map((column) => {
    const resource = column.source === "a" ? left : right;
    const source = resource ? columnOf(resource, column.column) : undefined;
    const fromJoin = joinType === "full" || (joinType === "left" && column.source === "b");
    return {
      name: column.output,
      type: column.coerce ?? source?.type ?? "string",
      nullable: fromJoin || source?.nullable === true,
    };
  });
}

function sameOutput(given: readonly MergeOutputColumn[], expected: readonly MergeOutputColumn[]): boolean {
  if (given.length !== expected.length) return false;
  return given.every((column, index) => {
    const other = expected[index];
    return other?.name === column.name && other.type === column.type && other.nullable === column.nullable;
  });
}

function cap(value: number | undefined, fallback: number): number {
  if (value === undefined) return fallback;
  if (!Number.isInteger(value) || value < 1) {
    throw new MergeExecutionError("The row cap must be a positive integer.");
  }
  return value;
}

async function readSide(
  adapter: MergeAdapters["a"],
  spec: MergeSpec,
  side: "a" | "b",
  limit: number,
): Promise<{ rows: Record<string, unknown>[] }> {
  const source = side === "a" ? spec.sourceA : spec.sourceB;
  const names = new Set<string>();
  for (const key of spec.keys) names.add(side === "a" ? key.left : key.right);
  for (const column of spec.columns) {
    if (column.source === side) names.add(column.column);
  }
  const filters = spec.filters
    .filter((filter) => filter.source === side)
    .map((filter) => ({ column: filter.column, op: filter.op, value: filter.value }));
  const page = await adapter.query({
    resource: source.resource,
    columns: [...names],
    filters,
    limit,
  });
  return { rows: page.rows };
}

function joinKey(row: Record<string, unknown>, columns: readonly string[]): string | null {
  const parts: string[] = [];
  for (const column of columns) {
    const value = row[column];
    if (value == null || value === "") return null;
    parts.push(String(value));
  }
  return parts.join("\u0000");
}

function project(spec: MergeSpec, left: Record<string, unknown> | null, right: Record<string, unknown> | null) {
  const out: Record<string, unknown> = {};
  for (const column of spec.columns) {
    const source = column.source === "a" ? left : right;
    out[column.output] = source ? (source[column.column] ?? null) : null;
  }
  return out;
}

function joinRows(
  spec: MergeSpec,
  leftRows: Record<string, unknown>[],
  rightRows: Record<string, unknown>[],
): Record<string, unknown>[] {
  const rightByKey = new Map<string, Record<string, unknown>[]>();
  const rightColumns = spec.keys.map((key) => key.right);
  const leftColumns = spec.keys.map((key) => key.left);
  for (const row of rightRows) {
    const key = joinKey(row, rightColumns);
    if (key == null) continue;
    const list = rightByKey.get(key) ?? [];
    list.push(row);
    rightByKey.set(key, list);
  }
  const matched = new Set<string>();
  const out: Record<string, unknown>[] = [];
  const keepLeft = spec.joinType === "left" || spec.joinType === "full";
  for (const left of leftRows) {
    const key = joinKey(left, leftColumns);
    const group = key == null ? [] : (rightByKey.get(key) ?? []);
    if (group.length === 0) {
      if (keepLeft) out.push(project(spec, left, null));
      continue;
    }
    if (key) matched.add(key);
    const chosen =
      spec.dedupe === "first" ? [group[0]!] : spec.dedupe === "last" ? [group[group.length - 1]!] : group;
    for (const right of chosen) out.push(project(spec, left, right));
  }
  if (spec.joinType === "full") {
    for (const [key, group] of rightByKey) {
      if (matched.has(key)) continue;
      const chosen =
        spec.dedupe === "first" ? [group[0]!] : spec.dedupe === "last" ? [group[group.length - 1]!] : group;
      for (const right of chosen) out.push(project(spec, null, right));
    }
  }
  return out;
}
