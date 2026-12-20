import { getAdapter } from "../server/adapters/registry.ts";
import {
  getDataSource,
  getDataSourceConfig,
  listDataSources,
  type DataSourceAccess,
} from "../server/services/data-sources.ts";
import { exportWorkspaceDataset } from "../server/services/dataset-export.ts";
import {
  DatasetError,
  type DatasetViewer,
  deleteDataset,
  getDataset,
  importMergedDataset,
  listDatasets,
} from "../server/services/datasets.ts";
import { getExportPreference } from "../server/services/export-preference.ts";
import { queryDataSource, schemaForDataSource } from "../server/services/query.ts";
import type {
  DatasetExporter,
  DatasetImporter,
  ExportPreferenceStore,
  ExportPreferences,
  ImportedDataset,
  ImportDatasetInput,
  MergeAdapters,
  MergeCatalog,
  MergePlanAdapters,
  MergePlanInput,
  MergeProposal,
  MergeProposalStore,
  MergeRuntime,
  MergeSpecInput,
} from "./contracts.ts";
import { executeMerge, validateMergeSpec } from "@dash/merge";
import type { DatasetRecord } from "@dash/core";
import { DatasetServiceError } from "./errors.ts";

/**
 * `validateMergeSpec` and `executeMerge` come from `@dash/merge`.
 * The importer, the exporter, and the preference store call the dataset services.
 * The model writes the spec.
 */
export interface MergeCaller {
  workspaceId: string;
  userId: string;
  origin: string;
  /** False when the user has the viewer role in the workspace. */
  canEdit: boolean;
  /** True when the user manages the workspace. */
  canManage: boolean;
  /** True only for an admin browser session in that admin personal workspace. */
  includeUnowned?: boolean;
}

function accessOf(caller: MergeCaller): DataSourceAccess {
  return { workspaceId: caller.workspaceId, includeUnowned: caller.includeUnowned === true };
}

function viewerOf(caller: MergeCaller): DatasetViewer {
  return {
    userId: caller.userId,
    workspaceId: caller.workspaceId,
    canEdit: caller.canEdit,
    canManage: caller.canManage,
  };
}

export interface MergeServices {
  catalog: MergeCatalog;
  runtime: MergeRuntime;
  openAdapters(spec: MergeSpecInput | MergePlanInput): Promise<MergeAdapters | MergePlanAdapters>;
  proposals: MergeProposalStore;
  importer: DatasetImporter;
  exporter: DatasetExporter;
  preferences: ExportPreferenceStore;
  sourceName(id: string): Promise<string>;
}

const proposals = createMemoryProposals();

function catalogFor(access: DataSourceAccess): MergeCatalog {
  return {
    async listSources() {
      const sources = await listDataSources(access);
      return sources.map((source) => ({ id: source.id, name: source.name, kind: source.kind }));
    },
    loadSchema: (id) => schemaForDataSource(access, id),
    async sample(dataSourceId, resource, limit) {
      const result = await queryDataSource(access, dataSourceId, { resource, limit });
      return {
        resource,
        columns: result.columns,
        rows: result.rows,
        truncated: result.truncated,
      };
    },
  };
}

/** Build the merge services for one caller. Proposals stay in this process. */
export function mergeServices(caller: MergeCaller): MergeServices {
  const access = accessOf(caller);
  return {
    catalog: catalogFor(access),
    runtime: { validateMergeSpec, executeMerge },
    openAdapters: (spec) => openMergeAdapters(access, spec),
    proposals,
    importer: createDatasetImporter(caller),
    exporter: createDatasetExporter(caller),
    preferences: createExportPreferenceStore(access),
    async sourceName(id) {
      return (await getDataSource(access, id))?.name ?? id;
    },
  };
}

function createDatasetImporter(caller: MergeCaller): DatasetImporter {
  const viewer = viewerOf(caller);
  return {
    async importDataset(input) {
      let summary;
      try {
        summary = await importMergedDataset({
          workspaceId: caller.workspaceId,
          createdBy: caller.userId,
          origin: caller.origin,
          payload: importPayload(input),
          quality: input.result.quality,
          access: accessOf(caller),
          approval: { userId: caller.userId },
        });
      } catch (cause) {
        throw serviceError(cause);
      }
      const stored = await getDataset(viewer, summary.id);
      if (!stored) {
        throw new DatasetServiceError("import_failed", "The import failed. No dataset was saved.");
      }
      return toImported(stored, input.result.rows.slice(0, 8));
    },
    // A merge can replace a dataset of this workspace only, so the list omits datasets of other workspaces.
    async listDatasets() {
      const records = await listDatasets(viewer);
      return records
        .filter((record) => record.workspaceId === caller.workspaceId)
        .map((record) => toImported(record, []));
    },
    async getDataset(id) {
      const record = await getDataset(viewer, id);
      return record ? toImported(record, []) : null;
    },
    async removeDataset(id) {
      await deleteDataset(viewer, id);
    },
  };
}

function importPayload(input: ImportDatasetInput) {
  const prompt = input.prompt?.trim();
  return {
    name: input.name,
    schema: input.result.schema,
    rows: input.result.rows,
    rowCount: input.result.rowCount,
    truncated: input.truncated,
    ...(input.provenance.spec ? { spec: input.provenance.spec } : {}),
    ...(prompt ? { prompt } : {}),
  };
}

function toImported(record: DatasetRecord, sample: Record<string, unknown>[]): ImportedDataset {
  const left = record.provenance.sources.find((source) => source.role === "a");
  const right = record.provenance.sources.find((source) => source.role === "b");
  return {
    id: record.id,
    name: record.name,
    columns: record.schema,
    rowCount: record.rowCount,
    truncated: record.truncated,
    sample,
    provenance: {
      spec: record.provenance.spec,
      leftDataSourceId: left?.dataSourceId ?? "",
      rightDataSourceId: right?.dataSourceId ?? "",
      leftDataSourceName: left?.name ?? "",
      rightDataSourceName: right?.name ?? "",
    },
    createdAt: record.createdAt,
  };
}

/**
 * Export one saved dataset.
 * The mode is create. Replace does not run, because this call does not confirm it.
 */
function createDatasetExporter(caller: MergeCaller): DatasetExporter {
  return {
    async exportDataset(input) {
      const preference = await getExportPreference(caller.workspaceId);
      const report = await exportWorkspaceDataset({
        viewer: viewerOf(caller),
        access: accessOf(caller),
        datasetId: input.datasetId,
        preference,
        dataSourceId: input.providerId,
        confirmReplace: false,
      });
      if (!report.ok) {
        throw new DatasetServiceError(report.code, report.message);
      }
      return {
        datasetId: input.datasetId,
        providerId: report.destination?.dataSourceId ?? input.providerId,
        providerLabel: input.providerLabel,
        rowCount: report.rowsWritten,
        exportedAt: new Date().toISOString(),
      };
    },
  };
}

/** The workspace export destination. Each member of the workspace reads the same value. */
function createExportPreferenceStore(access: DataSourceAccess): ExportPreferenceStore {
  return {
    async read() {
      return toPreferences(access, await getExportPreference(access.workspaceId));
    },
  };
}

async function toPreferences(
  access: DataSourceAccess,
  stored: Awaited<ReturnType<typeof getExportPreference>>,
): Promise<ExportPreferences> {
  if (!stored) return { providerId: null, providerLabel: null };
  const source = await getDataSource(access, stored.dataSourceId);
  return {
    providerId: stored.dataSourceId,
    providerLabel: source?.name ?? stored.provider,
  };
}

function serviceError(cause: unknown): unknown {
  if (cause instanceof DatasetError) return new DatasetServiceError(cause.code, cause.message);
  return cause;
}

function isPlanSpec(spec: MergeSpecInput | MergePlanInput): spec is MergePlanInput {
  return "version" in spec && spec.version === 2;
}

export async function openMergeAdapters(
  access: DataSourceAccess,
  spec: MergeSpecInput | MergePlanInput,
): Promise<MergeAdapters | MergePlanAdapters> {
  if (isPlanSpec(spec)) {
    const sources: Record<string, ReturnType<typeof getAdapter>> = {};
    for (const source of spec.sources) {
      const config = await getDataSourceConfig(access, source.dataSourceId);
      if (!config) throw new Error("Data source not found");
      sources[source.alias] = getAdapter(access.workspaceId, source.dataSourceId, config);
    }
    return { sources };
  }
  const [configA, configB] = await Promise.all([
    getDataSourceConfig(access, spec.sourceA.dataSourceId),
    getDataSourceConfig(access, spec.sourceB.dataSourceId),
  ]);
  if (!configA || !configB) throw new Error("Data source not found");
  return {
    a: getAdapter(access.workspaceId, spec.sourceA.dataSourceId, configA),
    b: getAdapter(access.workspaceId, spec.sourceB.dataSourceId, configB),
  };
}

function createMemoryProposals(): MergeProposalStore {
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
