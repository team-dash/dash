import type { AdapterColumn, AdapterSchema, DataSourceKind } from "@dash/core";
import type {
  MergeAdapters,
  MergeExecuteOptions,
  MergeOutputColumn,
  MergePlan,
  MergePlanAdapters,
  MergePlanInput,
  MergeResult,
  MergeSchemaMap,
  MergeSchemaPair,
  MergeSpec,
  MergeSpecInput,
} from "@dash/merge";

/**
 * Merge types come from `@dash/merge`.
 * The model writes the spec. This flow does not call `generateMergeSpec`.
 * The import service and the export service implement the store, the export, and the preference.
 */

export {
  DEDUPE_RULES,
  JOIN_TYPES,
  KEY_COERCIONS,
  MERGE_SPEC_JSON_SCHEMA,
  VALUE_COERCIONS,
  executeMerge,
  formatMergeError,
  mergeToolError,
  validateMergeSpec,
} from "@dash/merge";
export type {
  DedupeRule,
  JoinType,
  KeyCoercion,
  MergeAdapters,
  MergeColumn,
  MergeExecuteOptions,
  MergeFilter,
  MergeIssue,
  MergeJoinKey,
  MergeOutputColumn,
  MergePlan,
  MergePlanAdapters,
  MergePlanInput,
  MergeResult,
  MergeSchemaMap,
  MergeSchemaPair,
  MergeSourceRef,
  MergeSpec,
  MergeSpecErrorCode,
  MergeSpecInput,
  ValueCoercion,
} from "@dash/merge";

/** The merge runtime from `@dash/merge`. This flow calls these two functions. */
export interface MergeRuntime {
  validateMergeSpec(
    input: MergeSpecInput | MergePlanInput,
    schemas?: MergeSchemaPair | MergeSchemaMap,
  ): MergeSpec | MergePlan;
  executeMerge(
    spec: MergeSpecInput | MergePlanInput,
    adapters: MergeAdapters | MergePlanAdapters,
    options?: MergeExecuteOptions,
  ): Promise<MergeResult>;
}

export interface MergeSource {
  id: string;
  name: string;
  kind: DataSourceKind;
}

export interface SourceSample {
  resource: string;
  columns: AdapterColumn[];
  rows: Record<string, unknown>[];
  truncated: boolean;
}

/** Read sources, schemas, and samples. The model calls this before it writes a spec. */
export interface MergeCatalog {
  listSources(): Promise<MergeSource[]>;
  loadSchema(dataSourceId: string): Promise<AdapterSchema>;
  sample(dataSourceId: string, resource: string, limit: number): Promise<SourceSample>;
}

export interface DatasetProvenance {
  spec: MergeSpec | MergePlan | null;
  leftDataSourceId: string;
  rightDataSourceId: string;
  leftDataSourceName: string;
  rightDataSourceName: string;
}

export interface ImportedDataset {
  id: string;
  name: string;
  columns: MergeOutputColumn[];
  rowCount: number;
  truncated: boolean;
  sample: Record<string, unknown>[];
  provenance: DatasetProvenance;
  createdAt: string;
}

export interface ImportDatasetInput {
  name: string;
  result: MergeResult;
  provenance: DatasetProvenance;
  /** True when the merge stopped before every source row. */
  truncated: boolean;
  /** The model prompt. Omit it when the caller has no prompt. */
  prompt?: string;
}

/** Save a merged dataset and list the Datasets tab. The import service implements this. */
export interface DatasetImporter {
  importDataset(input: ImportDatasetInput): Promise<ImportedDataset>;
  listDatasets(): Promise<ImportedDataset[]>;
  getDataset(id: string): Promise<ImportedDataset | null>;
  removeDataset(id: string): Promise<void>;
}

export interface ExportResult {
  datasetId: string;
  providerId: string;
  providerLabel: string;
  rowCount: number;
  exportedAt: string;
}

/** Send a saved dataset to a provider. The export service implements this. */
export interface DatasetExporter {
  exportDataset(input: {
    datasetId: string;
    providerId: string;
    providerLabel: string;
  }): Promise<ExportResult>;
}

/**
 * The preferred export provider of the workspace. `providerId` is the data source id.
 * The Settings page sets it. `export_dataset` does not run on its own.
 */
export interface ExportPreferences {
  providerId: string | null;
  providerLabel: string | null;
}

export interface ExportPreferenceStore {
  read(): Promise<ExportPreferences>;
}

export interface MergeProposal {
  id: string;
  name: string;
  spec: MergeSpec | MergePlan;
  summary: string[];
  createdAt: string;
  /** The model prompt. Absent when the caller did not send one. */
  prompt?: string;
}

export interface MergeProposalStore {
  save(proposal: MergeProposal): Promise<void>;
  get(id: string): Promise<MergeProposal | null>;
}
