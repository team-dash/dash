import type { DatasetImportSummary, MergeQuality } from "@dash/core";
import {
  executeMerge,
  locateMergeResource,
  suggestJoinKeys,
  validateMergeSpec,
  type KeySuggestion,
  type MergePlan,
  type MergePlanInput,
  type MergeResult,
  type MergeSpec,
  type MergeSpecInput,
} from "@dash/merge";
import { MergeExecutionError, MergeSpecError } from "../../merge/errors.ts";
import { openMergeAdapters } from "../../merge/services.ts";
import {
  DatasetError,
  deleteDataset,
  importMergedDataset,
  listDatasets,
  type DatasetViewer,
} from "./datasets.ts";
import { getDataSource, type DataSourceAccess } from "./data-sources.ts";
import { queryDataSource, schemaForDataSource } from "./query.ts";

const PREVIEW_ROWS = 8;
const SUGGEST_ROWS = 50;

export interface BuiltDatasetPreview {
  columns: MergeResult["schema"];
  rows: Record<string, unknown>[];
  rowCount: number;
  truncated: boolean;
  outputLimit: number;
  quality: MergeQuality;
  spec: MergeSpec | MergePlan;
  engine: MergeResult["engine"];
  engineFallback: boolean;
}

export interface BuiltKeySuggestions {
  suggestions: KeySuggestion[];
  sampleRows: { left: number; right: number };
}

interface SourceRef {
  dataSourceId?: string;
  resource?: string;
}

function isPlan(spec: MergeSpecInput | MergePlanInput): spec is MergePlanInput {
  return "version" in spec && spec.version === 2;
}

function mapCause(cause: unknown): never {
  if (cause instanceof DatasetError) throw cause;
  if (cause instanceof MergeSpecError) {
    const code = cause.code === "ambiguous" ? "ambiguous_spec" : cause.code === "malformed" ? "malformed_spec" : "invalid_spec";
    throw new DatasetError(400, cause.message, code);
  }
  if (cause instanceof MergeExecutionError) throw new DatasetError(400, cause.message, "merge_failed");
  if (cause instanceof Error && cause.message.toLowerCase().includes("not found")) {
    throw new DatasetError(404, cause.message, "source_not_found");
  }
  throw cause;
}

function sourceIds(spec: MergeSpecInput | MergePlanInput): string[] {
  if (isPlan(spec)) return spec.sources.map((source) => source.dataSourceId).filter((id): id is string => Boolean(id));
  return [spec.sourceA?.dataSourceId, spec.sourceB?.dataSourceId].filter((id): id is string => Boolean(id));
}

async function requireSources(access: DataSourceAccess, ids: string[]): Promise<void> {
  for (const id of ids) {
    if (!(await getDataSource(access, id))) {
      throw new DatasetError(404, `Dash could not find data source ${id}.`, "source_not_found");
    }
  }
}

async function schemasFor(access: DataSourceAccess, spec: MergeSpecInput | MergePlanInput) {
  try {
    if (isPlan(spec)) {
      const schemas: Record<string, Awaited<ReturnType<typeof schemaForDataSource>>> = {};
      for (const source of spec.sources) {
        if (!source.dataSourceId || !source.alias) {
          throw new DatasetError(400, "Each source needs an alias and a data source.", "invalid_spec");
        }
        if (schemas[source.alias]) continue;
        schemas[source.alias] = await schemaForDataSource(access, source.dataSourceId);
      }
      return schemas;
    }
    if (!spec.sourceA?.dataSourceId || !spec.sourceB?.dataSourceId) {
      throw new DatasetError(400, "Each side of the merge needs a data source.", "invalid_spec");
    }
    const [a, b] = await Promise.all([
      schemaForDataSource(access, spec.sourceA.dataSourceId),
      schemaForDataSource(access, spec.sourceB.dataSourceId),
    ]);
    return { a, b };
  } catch (cause) {
    mapCause(cause);
  }
}

/**
 * Drop the stored output schema before a refresh rebuild.
 * The saved schema can mark a column nullable from result rows.
 * A later source sample can derive a different nullable flag.
 * The refresh path derives the schema from the live sources.
 */
export function storedSpecForRefresh(specInput: unknown): unknown {
  if (!specInput || typeof specInput !== "object" || Array.isArray(specInput)) return specInput;
  const rest = { ...(specInput as Record<string, unknown>) };
  delete rest.outputSchema;
  return rest;
}

/** Run a stored dataset spec and return the new rows. This call does not save the dataset. */
export async function runDatasetSpec(
  access: DataSourceAccess,
  specInput: unknown,
): Promise<MergeResult & { spec: MergeSpec | MergePlan }> {
  return runSpec(access, specInput);
}

async function runSpec(access: DataSourceAccess, specInput: unknown): Promise<MergeResult & { spec: MergeSpec | MergePlan }> {
  if (!specInput || typeof specInput !== "object" || Array.isArray(specInput)) {
    throw new DatasetError(400, "The spec is not an object.", "invalid_spec");
  }
  const draft = specInput as MergeSpecInput | MergePlanInput;
  await requireSources(access, sourceIds(draft));
  const schemas = await schemasFor(access, draft);
  let spec: MergeSpec | MergePlan;
  try {
    spec = validateMergeSpec(draft, schemas);
  } catch (cause) {
    mapCause(cause);
  }
  try {
    const adapters = await openMergeAdapters(access, spec);
    const result = await executeMerge(spec, adapters);
    return { ...result, spec: { ...spec, outputSchema: result.schema } };
  } catch (cause) {
    mapCause(cause);
  }
}

/** Run a spec and return a short preview. This call does not save a dataset. */
export async function previewBuiltDataset(access: DataSourceAccess, specInput: unknown): Promise<BuiltDatasetPreview> {
  const result = await runSpec(access, specInput);
  return {
    columns: result.schema,
    rows: result.rows.slice(0, PREVIEW_ROWS),
    rowCount: result.rowCount,
    truncated: result.truncated,
    outputLimit: result.outputLimit,
    quality: result.quality,
    spec: result.spec,
    engine: result.engine,
    engineFallback: result.engineFallback,
  };
}

/** Run a spec and save it with the dataset import. */
export async function saveBuiltDataset(input: {
  viewer: DatasetViewer;
  access: DataSourceAccess;
  origin: string;
  name: string;
  spec: unknown;
  acknowledgeGuard?: boolean;
  overwrite?: boolean;
}): Promise<DatasetImportSummary> {
  if (!input.viewer.canEdit) throw new DatasetError(403, "You cannot save a dataset.", "forbidden");
  const name = input.name.trim().slice(0, 80);
  if (!name) throw new DatasetError(400, "Name the dataset.", "invalid_body");
  const result = await runSpec(input.access, input.spec);
  if (result.quality.guard.blocked && input.acknowledgeGuard !== true) {
    const reason = result.quality.guard.reasons[0] ?? "The fan-out guard blocked this save.";
    throw new DatasetError(409, reason, "fan_out_guard");
  }
  const existing = (await listDatasets(input.viewer)).find(
    (dataset) => dataset.workspaceId === input.viewer.workspaceId && dataset.name === name,
  );
  if (existing && input.overwrite !== true) {
    throw new DatasetError(409, `A dataset named ${name} already exists.`, "overwrite_required");
  }
  if (existing && input.overwrite === true) {
    const removed = await deleteDataset(input.viewer, existing.id);
    if (!removed) throw new DatasetError(403, "You cannot replace that dataset.", "forbidden");
  }
  return importMergedDataset({
    workspaceId: input.viewer.workspaceId,
    createdBy: input.viewer.userId,
    origin: input.origin,
    access: input.access,
    quality: result.quality,
    payload: {
      name,
      schema: result.schema,
      rows: result.rows,
      rowCount: result.rowCount,
      truncated: result.truncated,
      spec: result.spec,
    },
  });
}

function requireSide(value: SourceRef | undefined): { dataSourceId: string; resource: string } {
  const dataSourceId = value?.dataSourceId?.trim() ?? "";
  const resource = value?.resource?.trim() ?? "";
  if (!dataSourceId || !resource) {
    throw new DatasetError(400, "Name a data source and a resource on each side.", "invalid_request");
  }
  return { dataSourceId, resource };
}

/** Rank join keys from the schema and a read-only sample. */
export async function suggestBuiltKeys(
  access: DataSourceAccess,
  left: SourceRef | undefined,
  right: SourceRef | undefined,
): Promise<BuiltKeySuggestions> {
  const leftSide = requireSide(left);
  const rightSide = requireSide(right);
  if (!(await getDataSource(access, leftSide.dataSourceId))) {
    throw new DatasetError(404, `Dash could not find data source ${leftSide.dataSourceId}.`, "source_not_found");
  }
  if (!(await getDataSource(access, rightSide.dataSourceId))) {
    throw new DatasetError(404, `Dash could not find data source ${rightSide.dataSourceId}.`, "source_not_found");
  }
  let leftSchema;
  let rightSchema;
  try {
    [leftSchema, rightSchema] = await Promise.all([
      schemaForDataSource(access, leftSide.dataSourceId),
      schemaForDataSource(access, rightSide.dataSourceId),
    ]);
  } catch (cause) {
    mapCause(cause);
  }
  const leftResource = locateMergeResource(leftSchema, leftSide.resource, "left.resource", "the left source");
  if ("issue" in leftResource) {
    throw new DatasetError(400, leftResource.issue.message, leftResource.issue.ambiguous ? "ambiguous_spec" : "resource_not_found");
  }
  const rightResource = locateMergeResource(rightSchema, rightSide.resource, "right.resource", "the right source");
  if ("issue" in rightResource) {
    throw new DatasetError(400, rightResource.issue.message, rightResource.issue.ambiguous ? "ambiguous_spec" : "resource_not_found");
  }
  let leftSample;
  let rightSample;
  try {
    [leftSample, rightSample] = await Promise.all([
      queryDataSource(access, leftSide.dataSourceId, { resource: leftSide.resource, limit: SUGGEST_ROWS }),
      queryDataSource(access, rightSide.dataSourceId, { resource: rightSide.resource, limit: SUGGEST_ROWS }),
    ]);
  } catch (cause) {
    mapCause(cause);
  }
  return {
    suggestions: suggestJoinKeys({
      leftColumns: leftResource.resource.columns,
      rightColumns: rightResource.resource.columns,
      leftRows: leftSample.rows,
      rightRows: rightSample.rows,
    }),
    sampleRows: { left: leftSample.rows.length, right: rightSample.rows.length },
  };
}
