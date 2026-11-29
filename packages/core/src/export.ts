import type { DataSourceKind } from "./adapter.ts";

export const EXPORT_MODES = ["create", "append", "replace"] as const;

export type ExportMode = (typeof EXPORT_MODES)[number];

/** Canonical cell types. Export maps source type names onto this list. */
export const EXPORT_VALUE_TYPES = [
  "string",
  "integer",
  "decimal",
  "boolean",
  "date",
  "timestamp",
  "json",
] as const;

export type ExportValueType = (typeof EXPORT_VALUE_TYPES)[number];

/**
 * The user's default destination for a dataset export.
 * `dataSourceId` selects the saved connection. `provider` is that connection kind.
 */
export interface ExportPreference {
  dataSourceId: string;
  provider: DataSourceKind;
  /**
   * Default object name. `{name}` becomes the dataset name.
   * One schema prefix is allowed, for example `exports.{name}`.
   */
  targetName: string;
}

/** The destination table or collection. */
export interface ExportTarget {
  name: string;
  /** Schema, BigQuery dataset, or database. Omit to use the connection default. */
  namespace?: string;
}

export interface ExportProgress {
  phase: "inspect" | "prepare" | "write" | "done";
  rowsWritten: number;
  rowsTotal: number;
  message: string;
}

/**
 * One export outcome. A model tool and the Datasets tab both read this object.
 * `confirmReplace` is not a field. The caller sets that flag only after the user agrees.
 */
export interface ExportReport {
  ok: boolean;
  code:
    | "ok"
    | "not_found"
    | "export_confirmation"
    | "export_conflict"
    | "export_unsupported"
    | "export_schema"
    | "export_failed";
  message: string;
  destination: {
    dataSourceId: string;
    provider: DataSourceKind;
    name: string;
  } | null;
  /** Qualified table or collection. Null when the name is not known yet. */
  table: string | null;
  rowsWritten: number;
  mode: ExportMode;
  batches: number;
  created: boolean;
  replaced: boolean;
  progress: ExportProgress[];
}

export interface ExportResult {
  provider: DataSourceKind;
  mode: ExportMode;
  /** Qualified destination name, such as `exports.orders`. */
  target: string;
  rowsWritten: number;
  batches: number;
  created: boolean;
  replaced: boolean;
}
