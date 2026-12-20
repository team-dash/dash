import type { AdapterSchema, MergeQuality } from "@dash/core";
import type { KeySuggestion, MergePlan, MergePlanInput } from "@dash/merge";
import { randomId } from "../server/crypto.ts";
import type {
  DatasetExporter,
  DatasetImporter,
  ExportPreferenceStore,
  ExportResult,
  MergeAdapters,
  MergeCatalog,
  MergeIssue,
  MergeOutputColumn,
  MergePlanAdapters,
  MergeProposalStore,
  MergeRuntime,
  MergeSource,
  MergeSpec,
  MergeSpecInput,
  SourceSample,
} from "./contracts.ts";
import { MERGE_SPEC_JSON_SCHEMA, locateMergeResource, mergeToolError, suggestJoinKeys } from "@dash/merge";
import { describeMergeSpec } from "./describe-spec.ts";
import { DatasetServiceError, MergeExecutionError, MergeSpecError } from "./errors.ts";

const SAMPLE_ROWS = 5;
const SUGGEST_ROWS = 50;
const PREVIEW_ROWS = 8;

export interface DescribeSourcesInput {
  dataSourceIds?: string[];
  resources?: { dataSourceId: string; resource: string }[];
}

export interface SuggestKeysInput {
  left?: { dataSourceId?: string; resource?: string };
  right?: { dataSourceId?: string; resource?: string };
}

export interface ProposeMergeInput {
  spec: MergeSpecInput | MergePlanInput;
  name?: string;
  /** The user prompt. Dash stores it with the dataset when you send it. */
  prompt?: string;
}

export interface RunMergeInput {
  proposalId: string;
  /** True only after the user confirms the preview. */
  confirmed: boolean;
  /** True only after the user agrees to replace a dataset with the same name. */
  overwrite?: boolean;
  /** True only after the user agrees to save a merge that the fan-out guard blocked. */
  acknowledgeGuard?: boolean;
}

export interface ExportDatasetInput {
  datasetId: string;
  /** Omit this to use the preferred provider. Set it when the user names another provider. */
  providerId?: string;
  providerLabel?: string;
}

export type ToolFailure = {
  ok: false;
  code: string;
  message: string;
  issues?: MergeIssue[];
  datasetId?: string;
  quality?: MergeQuality;
};

export type ToolSuccess<T> = { ok: true } & T;

export interface MergeToolDeps {
  catalog: MergeCatalog;
  runtime: MergeRuntime;
  openAdapters(spec: MergeSpecInput | MergePlanInput): Promise<MergeAdapters | MergePlanAdapters>;
  proposals: MergeProposalStore;
  importer: DatasetImporter;
  exporter: DatasetExporter;
  preferences: ExportPreferenceStore;
  sourceName(id: string): Promise<string>;
  datasetUrl(datasetId: string): string;
}

export interface MergeTools {
  describeSources(input: DescribeSourcesInput): Promise<ToolSuccess<DescribeSourcesResult> | ToolFailure>;
  suggestJoinKeys(input: SuggestKeysInput): Promise<ToolSuccess<SuggestKeysResult> | ToolFailure>;
  proposeMerge(input: ProposeMergeInput): Promise<ToolSuccess<ProposeMergeResult> | ToolFailure>;
  runMerge(input: RunMergeInput): Promise<ToolSuccess<RunMergeResult> | ToolFailure>;
  exportDataset(input: ExportDatasetInput): Promise<ToolSuccess<ExportResult> | ToolFailure>;
}

export interface SuggestKeysResult {
  suggestions: KeySuggestion[];
  sampleRows: { left: number; right: number };
}

export interface DescribeSourcesResult {
  sources: Array<MergeSource & { schema?: AdapterSchema; samples?: SourceSample[] }>;
  hint: string;
  /** JSON Schema for the MergeSpec the model sends to `propose_merge`. */
  mergeSpecSchema: unknown;
}

export interface ProposeMergeResult {
  proposalId: string;
  name: string;
  summary: string[];
  preview: {
    columns: MergeOutputColumn[];
    rows: Record<string, unknown>[];
    rowCount: number;
    /** True when the row count reached the output cap. The default cap is 100000. */
    truncated: boolean;
    /** The output cap for this run. */
    outputLimit: number;
  };
  quality: MergeQuality;
  spec: MergeSpec | MergePlan;
  /** The engine that produced the rows. */
  engine: "memory" | "duckdb";
  /** True when DuckDB did not load and Dash used the in-memory engine. */
  engineFallback: boolean;
  next: string;
}

export interface RunMergeResult {
  datasetId: string;
  name: string;
  rowCount: number;
  truncated: boolean;
  /** The output cap for this run. */
  outputLimit: number;
  datasetUrl: string;
  quality: MergeQuality;
  engine: "memory" | "duckdb";
  engineFallback: boolean;
}

const CONFIRM_NEXT =
  "Show the summary, the preview, and the quality to the user. Call run_merge with this proposalId and confirmed true only after the user confirms. When quality.guard.blocked is true, set acknowledgeGuard true only after the user agrees.";

/** The merge tools an external model calls. The model writes the spec. Dash does not call a model. */
export function createMergeTools(deps: MergeToolDeps): MergeTools {
  return {
    async describeSources(input) {
      try {
        const sources = await deps.catalog.listSources();
        const ids = input.dataSourceIds?.filter((id) => id.trim()) ?? [];
        if (ids.length === 0) {
          return {
            ok: true,
            sources,
            mergeSpecSchema: MERGE_SPEC_JSON_SCHEMA,
            hint: "Pass dataSourceIds to get schemas. Pass resources to get a sample of rows. Write the MergeSpec to match mergeSpecSchema. A version 2 plan names sources and steps. Set engine, keyCoercion, and guard on that spec.",
          };
        }
        const known = new Set(sources.map((source) => source.id));
        const missing = ids.filter((id) => !known.has(id));
        if (missing.length > 0) {
          return fail("source_not_found", `Dash could not find data source ${missing[0]}.`);
        }
        const described = [];
        for (const id of ids) {
          const source = sources.find((item) => item.id === id)!;
          const schema = await deps.catalog.loadSchema(id);
          const wanted = (input.resources ?? []).filter((item) => item.dataSourceId === id);
          const samples: SourceSample[] = [];
          for (const item of wanted) {
            samples.push(await deps.catalog.sample(id, item.resource, SAMPLE_ROWS));
          }
          described.push({ ...source, schema, ...(samples.length > 0 ? { samples } : {}) });
        }
        return {
          ok: true,
          sources: described,
          mergeSpecSchema: MERGE_SPEC_JSON_SCHEMA,
          hint:
            wantedHint(input.resources) ??
            "Pass resources to get a sample of rows. Write the MergeSpec to match mergeSpecSchema. Call suggest_join_keys to rank join keys.",
        };
      } catch (cause) {
        return fromCause(cause, "source_not_found");
      }
    },

    async suggestJoinKeys(input) {
      try {
        const left = input.left;
        const right = input.right;
        if (!left?.dataSourceId?.trim() || !left.resource?.trim() || !right?.dataSourceId?.trim() || !right.resource?.trim()) {
          return fail("invalid_request", "Name a data source and a resource on each side.");
        }
        const sources = await deps.catalog.listSources();
        const known = new Set(sources.map((source) => source.id));
        if (!known.has(left.dataSourceId)) {
          return fail("source_not_found", `Dash could not find data source ${left.dataSourceId}.`);
        }
        if (!known.has(right.dataSourceId)) {
          return fail("source_not_found", `Dash could not find data source ${right.dataSourceId}.`);
        }
        const [leftSchema, rightSchema] = await Promise.all([
          deps.catalog.loadSchema(left.dataSourceId),
          deps.catalog.loadSchema(right.dataSourceId),
        ]);
        const leftResource = locateMergeResource(leftSchema, left.resource, "left.resource", "the left source");
        if ("issue" in leftResource) {
          return fail(leftResource.issue.ambiguous ? "ambiguous_spec" : "resource_not_found", leftResource.issue.message);
        }
        const rightResource = locateMergeResource(rightSchema, right.resource, "right.resource", "the right source");
        if ("issue" in rightResource) {
          return fail(rightResource.issue.ambiguous ? "ambiguous_spec" : "resource_not_found", rightResource.issue.message);
        }
        const [leftSample, rightSample] = await Promise.all([
          deps.catalog.sample(left.dataSourceId, left.resource, SUGGEST_ROWS),
          deps.catalog.sample(right.dataSourceId, right.resource, SUGGEST_ROWS),
        ]);
        return {
          ok: true,
          suggestions: suggestJoinKeys({
            leftColumns: leftResource.resource.columns,
            rightColumns: rightResource.resource.columns,
            leftRows: leftSample.rows,
            rightRows: rightSample.rows,
          }),
          sampleRows: { left: leftSample.rows.length, right: rightSample.rows.length },
        };
      } catch (cause) {
        return fromCause(cause, "suggest_failed");
      }
    },

    async proposeMerge(input) {
      try {
        const draft = input.spec;
        const ready = await prepareSpec(deps, draft);
        if (!ready.ok) return ready;
        const { spec, name, summary } = ready;
        const named = datasetName(input.name, name);
        const lines = describeMergeSpec(spec, summary, named);
        const adapters = await deps.openAdapters(spec);
        const preview = await deps.runtime.executeMerge(spec, adapters);
        const previewRows = preview.rows.slice(0, PREVIEW_ROWS);
        const proposalId = randomId();
        const prompt = input.prompt?.trim();
        await deps.proposals.save({
          id: proposalId,
          name: named,
          spec,
          summary: lines,
          createdAt: new Date().toISOString(),
          ...(prompt ? { prompt } : {}),
        });
        return {
          ok: true,
          proposalId,
          name: named,
          summary: lines,
          preview: {
            columns: preview.schema,
            rows: previewRows,
            rowCount: preview.rowCount,
            truncated: preview.truncated,
            outputLimit: preview.outputLimit,
          },
          quality: preview.quality,
          spec,
          engine: preview.engine,
          engineFallback: preview.engineFallback,
          next: CONFIRM_NEXT,
        };
      } catch (cause) {
        return fromCause(cause, "invalid_spec");
      }
    },

    async runMerge(input) {
      if (input.confirmed !== true) {
        return fail(
          "confirmation_required",
          "The user has not confirmed this merge. Show the preview, then call run_merge with confirmed true.",
        );
      }
      const proposal = await deps.proposals.get(input.proposalId);
      if (!proposal) {
        return fail("proposal_not_found", "Dash has no merge proposal with that id. Call propose_merge first.");
      }
      const existing = (await deps.importer.listDatasets()).find((dataset) => dataset.name === proposal.name);
      if (existing && input.overwrite !== true) {
        return {
          ok: false,
          code: "overwrite_required",
          message: `A dataset named ${proposal.name} already exists. Ask the user before you replace it. Call run_merge again with overwrite true only after the user agrees.`,
          datasetId: existing.id,
        };
      }
      try {
        const ready = await prepareSpec(deps, proposal.spec);
        if (!ready.ok) return ready;
        const { spec, ends } = ready;
        const adapters = await deps.openAdapters(spec);
        const result = await deps.runtime.executeMerge(spec, adapters);
        if (result.quality.guard.blocked && input.acknowledgeGuard !== true) {
          return fail(
            "fan_out_guard",
            `${guardText(result.quality)} Show the quality to the user. Call run_merge again with acknowledgeGuard true only after the user agrees.`,
            undefined,
            result.quality,
          );
        }
        if (existing && input.overwrite === true) await deps.importer.removeDataset(existing.id);
        const dataset = await deps.importer.importDataset({
          name: proposal.name,
          result,
          truncated: result.truncated,
          ...(proposal.prompt ? { prompt: proposal.prompt } : {}),
          provenance: {
            // The result schema can mark more columns nullable than the spec. The import needs both to agree.
            spec: { ...spec, outputSchema: result.schema },
            leftDataSourceId: ends.leftId,
            rightDataSourceId: ends.rightId,
            leftDataSourceName: ends.leftName,
            rightDataSourceName: ends.rightName,
          },
        });
        return {
          ok: true,
          datasetId: dataset.id,
          name: dataset.name,
          rowCount: dataset.rowCount,
          truncated: dataset.truncated,
          outputLimit: result.outputLimit,
          datasetUrl: deps.datasetUrl(dataset.id),
          quality: result.quality,
          engine: result.engine,
          engineFallback: result.engineFallback,
        };
      } catch (cause) {
        return fromCause(cause, "merge_failed");
      }
    },

    async exportDataset(input) {
      const dataset = await deps.importer.getDataset(input.datasetId);
      if (!dataset) return fail("dataset_not_found", "Dash could not find the dataset.");
      const preferences = await deps.preferences.read();
      const providerId = input.providerId?.trim() || preferences.providerId;
      const providerLabel = input.providerId
        ? input.providerLabel?.trim() || input.providerId
        : preferences.providerLabel;
      if (!providerId || !providerLabel) {
        return fail(
          "provider_required",
          "The workspace has no preferred provider. Ask the user which provider to use, then pass providerId.",
        );
      }
      try {
        const result = await deps.exporter.exportDataset({
          datasetId: dataset.id,
          providerId,
          providerLabel,
        });
        return { ok: true, ...result };
      } catch (cause) {
        return fromCause(cause, "export_failed");
      }
    },
  };
}

function isDraftPlan(spec: MergeSpecInput | MergePlanInput): spec is MergePlanInput {
  return "version" in spec && spec.version === 2;
}

interface SpecEnds {
  leftId: string;
  rightId: string;
  leftName: string;
  rightName: string;
}

type Prepared =
  | { ok: true; spec: MergeSpec | MergePlan; name: string; summary: { a: string; b: string } | Record<string, string>; ends: SpecEnds }
  | ToolFailure;

async function requireKnownSources(deps: MergeToolDeps, ids: string[]): Promise<ToolFailure | null> {
  const sources = await deps.catalog.listSources();
  const known = new Set(sources.map((source) => source.id));
  const missing = ids.find((id) => !known.has(id));
  if (!missing) return null;
  return fail("source_not_found", `Dash could not find data source ${missing}.`);
}

async function prepareSpec(deps: MergeToolDeps, draft: MergeSpecInput | MergePlanInput | undefined): Promise<Prepared> {
  if (!draft || typeof draft !== "object") {
    return fail("invalid_spec", "Each side of the merge needs a data source.");
  }
  if (isDraftPlan(draft)) {
    if (draft.sources.length < 2 || draft.sources.some((source) => !source.dataSourceId || !source.alias)) {
      return fail("invalid_spec", "Each source needs an alias and a data source.");
    }
    const missing = await requireKnownSources(
      deps,
      draft.sources.map((source) => source.dataSourceId),
    );
    if (missing) return missing;
    const labels: Record<string, string> = {};
    const schemas: Record<string, AdapterSchema> = {};
    for (const source of draft.sources) {
      if (schemas[source.alias]) continue;
      schemas[source.alias] = await deps.catalog.loadSchema(source.dataSourceId);
      labels[source.alias] = await deps.sourceName(source.dataSourceId);
    }
    const spec = deps.runtime.validateMergeSpec(draft, schemas);
    if (!isDraftPlan(spec)) return fail("invalid_spec", "Set version to 2 to use sources and steps.");
    const first = spec.sources[0]!;
    const second = spec.sources[1] ?? first;
    return {
      ok: true,
      spec,
      name: spec.sources.map((source) => source.alias).join(" "),
      summary: labels,
      ends: {
        leftId: first.dataSourceId,
        rightId: second.dataSourceId,
        leftName: labels[first.alias] ?? first.alias,
        rightName: labels[second.alias] ?? second.alias,
      },
    };
  }
  if (!draft.sourceA?.dataSourceId || !draft.sourceB?.dataSourceId) {
    return fail("invalid_spec", "Each side of the merge needs a data source.");
  }
  const missing = await requireKnownSources(deps, [draft.sourceA.dataSourceId, draft.sourceB.dataSourceId]);
  if (missing) return missing;
  const [schemaA, schemaB, nameA, nameB] = await Promise.all([
    deps.catalog.loadSchema(draft.sourceA.dataSourceId),
    deps.catalog.loadSchema(draft.sourceB.dataSourceId),
    deps.sourceName(draft.sourceA.dataSourceId),
    deps.sourceName(draft.sourceB.dataSourceId),
  ]);
  const spec = deps.runtime.validateMergeSpec(draft, { a: schemaA, b: schemaB });
  if (isDraftPlan(spec)) return fail("invalid_spec", "Each side of the merge needs a data source.");
  return {
    ok: true,
    spec,
    name: `${spec.sourceA.resource} and ${spec.sourceB.resource}`,
    summary: { a: nameA, b: nameB },
    ends: {
      leftId: spec.sourceA.dataSourceId,
      rightId: spec.sourceB.dataSourceId,
      leftName: nameA,
      rightName: nameB,
    },
  };
}

function datasetName(name: string | undefined, fallback: string): string {
  const trimmed = name?.trim();
  if (trimmed) return trimmed.slice(0, 80);
  return fallback.slice(0, 80);
}

function wantedHint(resources: DescribeSourcesInput["resources"]): string | null {
  if (resources && resources.length > 0) {
    return "Use only columns from the schema in the MergeSpec. Do not invent a column.";
  }
  return null;
}

function guardText(quality: MergeQuality): string {
  return quality.guard.reasons[0] ?? "The fan-out guard blocked this save.";
}

function fail(code: string, message: string, issues?: MergeIssue[], quality?: MergeQuality): ToolFailure {
  return {
    ok: false,
    code,
    message,
    ...(issues && issues.length > 0 ? { issues } : {}),
    ...(quality ? { quality } : {}),
  };
}

function fromCause(cause: unknown, fallback: string): ToolFailure {
  if (cause instanceof MergeSpecError) {
    const formatted = mergeToolError(cause);
    const code = cause.code === "ambiguous" ? "ambiguous_spec" : cause.code === "malformed" ? "malformed_spec" : "invalid_spec";
    return fail(code, formatted.message, formatted.issues);
  }
  if (cause instanceof MergeExecutionError) {
    const formatted = mergeToolError(cause);
    return fail(fallback, formatted.message, formatted.issues);
  }
  if (cause instanceof DatasetServiceError) {
    return fail(cause.code, cause.message);
  }
  if (cause instanceof Error) {
    if (cause.message.toLowerCase().includes("not found")) return fail("source_not_found", cause.message);
    return fail(fallback, cause.message);
  }
  return fail(fallback, "The merge failed.");
}

export function toolErrorText(failure: ToolFailure): string {
  return JSON.stringify(failure);
}
