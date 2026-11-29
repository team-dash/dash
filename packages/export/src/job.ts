import type { DataSourceKind, ExportMode, ExportProgress, ExportResult, ExportTarget } from "@dash/core";

/** The dataset and the destination for one export. */
export interface ExportRequest {
  dataset: {
    name: string;
    columns: { name: string; type: string; nullable: boolean }[];
    rows: Record<string, unknown>[];
  };
  target: ExportTarget;
  mode: ExportMode;
  confirmReplace: boolean;
}

export interface ExportOptions {
  onProgress?: (progress: ExportProgress) => void;
  signal?: AbortSignal;
  /** Maximum rows in one insert. The default is 500. */
  batchRows?: number;
}

/** Writes one dataset to one destination. Close the exporter after the write. */
export interface DatasetExporter {
  readonly kind: DataSourceKind;
  exportDataset(request: ExportRequest, options?: ExportOptions): Promise<ExportResult>;
  close(): Promise<void>;
}
