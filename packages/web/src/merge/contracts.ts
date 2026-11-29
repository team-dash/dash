import type {
  AdapterColumn,
  AdapterSchema,
  DataAdapter,
  DataSourceKind,
  FilterOperator,
} from "@dash/core";

/**
 * Names and shapes from `@dash/merge` (pull request 140).
 * `generateMergeSpec` is not part of this flow. The model writes the spec.
 * Replace `validateMergeSpec` and `executeMerge` with the package exports when that pull request lands.
 */

export const JOIN_TYPES = ["inner", "left", "full"] as const;
export const KEY_COERCIONS = ["strict", "string", "number"] as const;
export const DEDUPE_RULES = ["all", "first", "last"] as const;
export const VALUE_COERCIONS = ["string", "number", "boolean", "date"] as const;

export type JoinType = (typeof JOIN_TYPES)[number];
export type KeyCoercion = (typeof KEY_COERCIONS)[number];
export type DedupeRule = (typeof DEDUPE_RULES)[number];
export type ValueCoercion = (typeof VALUE_COERCIONS)[number];

export interface MergeSourceRef {
  dataSourceId: string;
  /** `AdapterQuery` resource name, such as `public.orders` or `accounts`. */
  resource: string;
}

export interface MergeJoinKey {
  left: string;
  right: string;
}

export interface MergeColumn {
  output: string;
  source: "a" | "b";
  column: string;
  coerce?: ValueCoercion;
}

export interface MergeFilter {
  source: "a" | "b";
  column: string;
  op: FilterOperator;
  value: unknown;
}

export interface MergeOutputColumn {
  name: string;
  type: string;
  nullable: boolean;
}

export interface MergeSpec {
  sourceA: MergeSourceRef;
  sourceB: MergeSourceRef;
  joinType: JoinType;
  keys: MergeJoinKey[];
  columns: MergeColumn[];
  filters: MergeFilter[];
  dedupe: DedupeRule;
  keyCoercion: KeyCoercion;
  outputSchema: MergeOutputColumn[];
}

/** Spec before defaults. `executeMerge` accepts this and fills the rest. */
export interface MergeSpecInput {
  sourceA: MergeSourceRef;
  sourceB: MergeSourceRef;
  joinType: JoinType;
  keys: readonly MergeJoinKey[];
  columns: readonly MergeColumn[];
  filters?: readonly MergeFilter[];
  dedupe?: DedupeRule;
  keyCoercion?: KeyCoercion;
  outputSchema?: readonly MergeOutputColumn[];
}

export interface MergeSchemaPair {
  a: AdapterSchema;
  b: AdapterSchema;
}

export interface MergeAdapters {
  a: DataAdapter;
  b: DataAdapter;
}

export interface MergeExecuteOptions {
  /** Rows in one `query` call. The default is 1000. The max is 10000. */
  batchSize?: number;
  /** Most rows to read from one source. The default is 100000. */
  maxSourceRows?: number;
  /** Most rows to emit. The default is 100000. */
  maxOutputRows?: number;
}

export interface MergeResult {
  schema: MergeSpec["outputSchema"];
  rows: Record<string, unknown>[];
  rowCount: number;
}

export type MergeSpecErrorCode = "invalid" | "malformed" | "ambiguous";

export interface MergeIssue {
  path: string;
  message: string;
}

/** The merge runtime from `@dash/merge`. This flow calls these two functions. */
export interface MergeRuntime {
  validateMergeSpec(input: MergeSpecInput, schemas?: MergeSchemaPair): MergeSpec;
  executeMerge(
    spec: MergeSpecInput,
    adapters: MergeAdapters,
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
  spec: MergeSpec;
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
}

/** Pull request 2. Save a merged dataset and list the Datasets tab. */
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

/** Pull request 3. Send a saved dataset to a provider. */
export interface DatasetExporter {
  exportDataset(input: {
    datasetId: string;
    providerId: string;
    providerLabel: string;
  }): Promise<ExportResult>;
}

/** Pull request 3. The preferred export provider. */
export interface ExportPreferences {
  providerId: string | null;
  providerLabel: string | null;
  /** Stored for the export setting. `export_dataset` does not run on its own. */
  autoExport: boolean;
}

export interface ExportPreferenceStore {
  read(): Promise<ExportPreferences>;
  write(next: ExportPreferences): Promise<ExportPreferences>;
}

export interface MergeProposal {
  id: string;
  name: string;
  spec: MergeSpec;
  summary: string[];
  createdAt: string;
}

export interface MergeProposalStore {
  save(proposal: MergeProposal): Promise<void>;
  get(id: string): Promise<MergeProposal | null>;
}
