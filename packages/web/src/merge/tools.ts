import type { AdapterSchema, MergeQuality } from "@dash/core";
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
  MergeProposalStore,
  MergeRuntime,
  MergeSource,
  MergeSpecInput,
  SourceSample,
} from "./contracts.ts";
import { MERGE_SPEC_JSON_SCHEMA, mergeToolError } from "@dash/merge";
import { describeMergeSpec } from "./describe-spec.ts";
import { DatasetServiceError, MergeExecutionError, MergeSpecError } from "./errors.ts";

const SAMPLE_ROWS = 5;
const PREVIEW_ROWS = 8;

export interface DescribeSourcesInput {
  dataSourceIds?: string[];
  resources?: { dataSourceId: string; resource: string }[];
}

export interface ProposeMergeInput {
  spec: MergeSpecInput;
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
  openAdapters(spec: MergeSpecInput): Promise<MergeAdapters>;
  proposals: MergeProposalStore;
  importer: DatasetImporter;
  exporter: DatasetExporter;
  preferences: ExportPreferenceStore;
  sourceName(id: string): Promise<string>;
  datasetUrl(datasetId: string): string;
}

export interface MergeTools {
  describeSources(input: DescribeSourcesInput): Promise<ToolSuccess<DescribeSourcesResult> | ToolFailure>;
  proposeMerge(input: ProposeMergeInput): Promise<ToolSuccess<ProposeMergeResult> | ToolFailure>;
  runMerge(input: RunMergeInput): Promise<ToolSuccess<RunMergeResult> | ToolFailure>;
  exportDataset(input: ExportDatasetInput): Promise<ToolSuccess<ExportResult> | ToolFailure>;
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
  preview: { columns: MergeOutputColumn[]; rows: Record<string, unknown>[]; rowCount: number };
  quality: MergeQuality;
  spec: MergeSpecInput;
  next: string;
}

export interface RunMergeResult {
  datasetId: string;
  name: string;
  rowCount: number;
  truncated: boolean;
  datasetUrl: string;
  quality: MergeQuality;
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
            hint: "Pass dataSourceIds to get schemas. Pass resources to get a sample of rows. Write the MergeSpec to match mergeSpecSchema.",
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
            "Pass resources to get a sample of rows. Write the MergeSpec to match mergeSpecSchema.",
        };
      } catch (cause) {
        return fromCause(cause, "source_not_found");
      }
    },

    async proposeMerge(input) {
      try {
        const draft = input.spec;
        if (!draft?.sourceA?.dataSourceId || !draft?.sourceB?.dataSourceId) {
          return fail("invalid_spec", "Each side of the merge needs a data source.");
        }
        const [schemaA, schemaB, nameA, nameB] = await Promise.all([
          deps.catalog.loadSchema(draft.sourceA.dataSourceId),
          deps.catalog.loadSchema(draft.sourceB.dataSourceId),
          deps.sourceName(draft.sourceA.dataSourceId),
          deps.sourceName(draft.sourceB.dataSourceId),
        ]);
        const spec = deps.runtime.validateMergeSpec(draft, { a: schemaA, b: schemaB });
        const name = datasetName(input.name, spec.sourceA.resource, spec.sourceB.resource);
        const adapters = await deps.openAdapters(spec);
        const preview = await deps.runtime.executeMerge(spec, adapters);
        const previewRows = preview.rows.slice(0, PREVIEW_ROWS);
        const summary = describeMergeSpec(spec, { a: nameA, b: nameB }, name);
        const proposalId = randomId();
        const prompt = input.prompt?.trim();
        await deps.proposals.save({
          id: proposalId,
          name,
          spec,
          summary,
          createdAt: new Date().toISOString(),
          ...(prompt ? { prompt } : {}),
        });
        return {
          ok: true,
          proposalId,
          name,
          summary,
          preview: { columns: preview.schema, rows: previewRows, rowCount: preview.rowCount },
          quality: preview.quality,
          spec,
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
        const [schemaA, schemaB, nameA, nameB] = await Promise.all([
          deps.catalog.loadSchema(proposal.spec.sourceA.dataSourceId),
          deps.catalog.loadSchema(proposal.spec.sourceB.dataSourceId),
          deps.sourceName(proposal.spec.sourceA.dataSourceId),
          deps.sourceName(proposal.spec.sourceB.dataSourceId),
        ]);
        const spec = deps.runtime.validateMergeSpec(proposal.spec, { a: schemaA, b: schemaB });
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
            leftDataSourceId: spec.sourceA.dataSourceId,
            rightDataSourceId: spec.sourceB.dataSourceId,
            leftDataSourceName: nameA,
            rightDataSourceName: nameB,
          },
        });
        return {
          ok: true,
          datasetId: dataset.id,
          name: dataset.name,
          rowCount: dataset.rowCount,
          truncated: dataset.truncated,
          datasetUrl: deps.datasetUrl(dataset.id),
          quality: result.quality,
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

function datasetName(name: string | undefined, left: string, right: string): string {
  const trimmed = name?.trim();
  if (trimmed) return trimmed.slice(0, 80);
  return `${left} and ${right}`.slice(0, 80);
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
