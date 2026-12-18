import type {
  ExportMode,
  ExportPreference,
  ExportProgress,
  ExportReport,
  MergeOutputColumn,
} from "@dash/core";
import {
  createDatasetExporter,
  ExportConfirmationError,
  ExportConflictError,
  ExportFailedError,
  ExportSchemaError,
  ExportUnsupportedError,
  datasetFromMerge,
  isExportError,
  REPLACE_CONFIRMATION_MESSAGE,
  resolveExportPlan,
  targetLabel,
} from "@dash/export";
import { exportSupport } from "@dash/export/support";
import { QueryValidationError } from "@dash/core";
import { getDataSource, getDataSourceConfig, type DataSourceAccess } from "./data-sources.ts";
import { getDataset, readDatasetRows, type DatasetViewer } from "./datasets.ts";

export type { ExportReport };

export interface TabularDataset {
  name: string;
  columns: MergeOutputColumn[];
  rows: Record<string, unknown>[];
}

export interface ExportCall {
  dataset: TabularDataset;
  access: DataSourceAccess;
  preference: ExportPreference | null;
  dataSourceId?: string;
  targetName?: string;
  namespace?: string;
  /** Omitted mode is create. The service never defaults to replace. */
  mode?: ExportMode;
  /** Must be true. The model sets this only after the user agrees. */
  confirmReplace?: boolean;
}

const EMPTY_PROGRESS: ExportProgress[] = [];

function report(partial: Omit<ExportReport, "progress" | "batches" | "created" | "replaced" | "rowsWritten" | "mode"> & Partial<ExportReport>): ExportReport {
  return {
    ok: partial.ok,
    code: partial.code,
    message: partial.message,
    destination: partial.destination,
    table: partial.table,
    rowsWritten: partial.rowsWritten ?? 0,
    mode: partial.mode ?? "create",
    batches: partial.batches ?? 0,
    created: partial.created ?? false,
    replaced: partial.replaced ?? false,
    progress: partial.progress ?? EMPTY_PROGRESS,
  };
}

/**
 * Export one in-memory dataset. The Datasets tab and a model tool both call this.
 * `confirmReplace` must be true before replace deletes rows. A missing flag does not replace.
 */
export async function exportTabularDataset(input: ExportCall): Promise<ExportReport> {
  let plan;
  try {
    plan = resolveExportPlan({
      datasetName: input.dataset.name,
      preference: input.preference,
      ...(input.dataSourceId ? { dataSourceId: input.dataSourceId } : {}),
      ...(input.targetName ? { targetName: input.targetName } : {}),
      ...(input.namespace ? { namespace: input.namespace } : {}),
      ...(input.mode ? { mode: input.mode } : {}),
      confirmReplace: input.confirmReplace === true,
    });
  } catch (cause) {
    return report({
      ok: false,
      code: cause instanceof ExportSchemaError ? "export_schema" : "export_failed",
      message: cause instanceof Error ? cause.message : "The export failed.",
      destination: null,
      table: null,
      mode: input.mode ?? "create",
    });
  }

  const source = await getDataSource(input.access, plan.dataSourceId);
  const destination = source
    ? { dataSourceId: source.id, provider: source.kind, name: source.name }
    : null;
  const table = targetLabel(plan.target);
  if (!source) {
    return report({
      ok: false,
      code: "not_found",
      message: "Data source not found.",
      destination: null,
      table,
      mode: plan.mode,
    });
  }
  if (plan.mode === "replace" && plan.confirmReplace !== true) {
    return report({
      ok: false,
      code: "export_confirmation",
      message: REPLACE_CONFIRMATION_MESSAGE,
      destination,
      table,
      mode: "replace",
    });
  }

  const support = exportSupport(source.kind);
  if (!support.supported) {
    return report({
      ok: false,
      code: "export_unsupported",
      message: support.reason,
      destination,
      table,
      mode: plan.mode,
    });
  }

  const config = await getDataSourceConfig(input.access, plan.dataSourceId);
  if (!config) {
    return report({
      ok: false,
      code: "not_found",
      message: "Data source not found.",
      destination,
      table,
      mode: plan.mode,
    });
  }

  let exporter;
  try {
    exporter = createDatasetExporter(config);
  } catch (cause) {
    return failureReport(cause, destination, table, plan.mode, []);
  }
  const progress: ExportProgress[] = [];
  try {
    const result = await exporter.exportDataset(
      {
        dataset: input.dataset,
        target: plan.target,
        mode: plan.mode,
        confirmReplace: plan.confirmReplace,
      },
      { onProgress: (event) => progress.push(event) },
    );
    return report({
      ok: true,
      code: "ok",
      message: `Dash wrote ${result.rowsWritten} rows to ${result.target}.`,
      destination,
      table: result.target,
      rowsWritten: result.rowsWritten,
      mode: result.mode,
      batches: result.batches,
      created: result.created,
      replaced: result.replaced,
      progress,
    });
  } catch (cause) {
    return failureReport(cause, destination, table, plan.mode, progress);
  } finally {
    await exporter.close();
  }
}

/** Load one saved dataset that the viewer can see, and export its stored rows. */
export async function exportWorkspaceDataset(
  input: Omit<ExportCall, "dataset" | "access"> & { viewer: DatasetViewer; datasetId: string; access?: DataSourceAccess },
): Promise<ExportReport> {
  const dataset = await getDataset(input.viewer, input.datasetId);
  const rows = dataset ? await readDatasetRows(input.viewer, dataset.id) : undefined;
  if (!dataset || !rows) {
    return report({
      ok: false,
      code: "not_found",
      message: "Dataset not found.",
      destination: null,
      table: null,
      mode: input.mode ?? "create",
    });
  }
  return exportTabularDataset({
    access: input.access ?? { workspaceId: input.viewer.workspaceId, includeUnowned: false },
    dataset: datasetFromMerge(dataset.name, {
      schema: dataset.schema,
      rows,
    }),
    preference: input.preference,
    ...(input.dataSourceId ? { dataSourceId: input.dataSourceId } : {}),
    ...(input.targetName ? { targetName: input.targetName } : {}),
    ...(input.namespace ? { namespace: input.namespace } : {}),
    ...(input.mode ? { mode: input.mode } : {}),
    confirmReplace: input.confirmReplace === true,
  });
}

function failureReport(
  cause: unknown,
  destination: ExportReport["destination"],
  table: string,
  mode: ExportMode,
  progress: ExportProgress[],
): ExportReport {
  const message = cause instanceof Error ? cause.message : "The export failed.";
  let code: ExportReport["code"] = "export_failed";
  if (cause instanceof ExportConfirmationError) code = "export_confirmation";
  else if (cause instanceof ExportConflictError) code = "export_conflict";
  else if (cause instanceof ExportUnsupportedError) code = "export_unsupported";
  else if (cause instanceof ExportSchemaError || cause instanceof QueryValidationError) code = "export_schema";
  else if (cause instanceof ExportFailedError || isExportError(cause)) code = "export_failed";
  return report({
    ok: false,
    code,
    message,
    destination,
    table,
    mode,
    progress,
  });
}
