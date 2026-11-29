import { getAdapter } from "../server/adapters/registry.ts";
import { getDataSource, getDataSourceConfig, listDataSources } from "../server/services/data-sources.ts";
import { queryDataSource, schemaForDataSource } from "../server/services/query.ts";
import type {
  DatasetExporter,
  DatasetImporter,
  ExportPreferenceStore,
  MergeAdapters,
  MergeCatalog,
  MergeProposalStore,
  MergeRuntime,
  MergeSpecInput,
} from "./contracts.ts";
import { MergeSpecError } from "./errors.ts";
import { executeMerge, validateMergeSpec } from "./stand-in.ts";
import {
  createMemoryDatasetImporter,
  createMemoryExportPreferences,
  createMemoryExporter,
  createMemoryProposals,
} from "./stand-in.ts";

/**
 * Process-local stand-ins.
 * Pull request 140 replaces these stand-ins with `@dash/merge`:
 * `validateMergeSpec`, `executeMerge`, `MERGE_SPEC_JSON_SCHEMA`, and `formatMergeError`.
 * The model writes the spec.
 * Pull request 2 replaces `importer`.
 * Pull request 3 replaces `exporter` and `preferences`.
 */
export interface MergeServices {
  catalog: MergeCatalog;
  runtime: MergeRuntime;
  openAdapters(spec: MergeSpecInput): Promise<MergeAdapters>;
  proposals: MergeProposalStore;
  importer: DatasetImporter;
  exporter: DatasetExporter;
  preferences: ExportPreferenceStore;
  sourceName(id: string): Promise<string>;
}

let services: MergeServices | null = null;

export function mergeServices(): MergeServices {
  if (!services) {
    const importer = createMemoryDatasetImporter();
    services = {
      catalog: {
        async listSources() {
          const sources = await listDataSources();
          return sources.map((source) => ({ id: source.id, name: source.name, kind: source.kind }));
        },
        loadSchema: schemaForDataSource,
        async sample(dataSourceId, resource, limit) {
          const result = await queryDataSource(dataSourceId, { resource, limit });
          return {
            resource,
            columns: result.columns,
            rows: result.rows,
            truncated: result.truncated,
          };
        },
      },
      runtime: { validateMergeSpec, executeMerge },
      openAdapters: openAdapters,
      proposals: createMemoryProposals(),
      importer,
      exporter: createMemoryExporter(importer),
      preferences: createMemoryExportPreferences(),
      async sourceName(id) {
        return (await getDataSource(id))?.name ?? id;
      },
    };
  }
  return services;
}

async function openAdapters(spec: MergeSpecInput): Promise<MergeAdapters> {
  const [configA, configB] = await Promise.all([
    getDataSourceConfig(spec.sourceA.dataSourceId),
    getDataSourceConfig(spec.sourceB.dataSourceId),
  ]);
  if (!configA || !configB) {
    throw new MergeSpecError("invalid", "Dash could not find a data source.", [
      { path: "sourceA", message: "Dash could not find a data source." },
    ]);
  }
  return {
    a: getAdapter(spec.sourceA.dataSourceId, configA),
    b: getAdapter(spec.sourceB.dataSourceId, configB),
  };
}
