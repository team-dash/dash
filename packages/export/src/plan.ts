import {
  assertIdentifier,
  type ExportMode,
  type ExportPreference,
  type ExportTarget,
} from "@dash/core";
import { ExportConfirmationError, ExportSchemaError } from "./errors.ts";
import { resolveTargetName } from "./names.ts";

const DEFAULT_PATTERN = "{name}";

/** Omitted mode creates a new object. It does not replace rows. */
export const DEFAULT_EXPORT_MODE: ExportMode = "create";

export interface ExportPlanInput {
  datasetName: string;
  preference: ExportPreference | null;
  dataSourceId?: string;
  targetName?: string;
  namespace?: string;
  /** Omitted mode is `create`. */
  mode?: ExportMode;
  /** True only when the user has agreed to delete existing rows. */
  confirmReplace?: boolean;
}

export interface ExportPlan {
  dataSourceId: string;
  target: ExportTarget;
  mode: ExportMode;
  confirmReplace: boolean;
}

/**
 * Choose the destination before Dash opens a connection.
 * This function does not write. Replace stays unconfirmed until the flag is true.
 */
export function resolveExportPlan(input: ExportPlanInput): ExportPlan {
  const mode = input.mode ?? DEFAULT_EXPORT_MODE;
  if (mode !== "create" && mode !== "append" && mode !== "replace") {
    throw new ExportSchemaError("The export mode must be create, append, or replace.");
  }
  const confirmReplace = input.confirmReplace === true;
  const dataSourceId = input.dataSourceId ?? input.preference?.dataSourceId;
  if (!dataSourceId) {
    throw new ExportSchemaError("Choose a destination data source.");
  }
  let target: ExportTarget;
  if (input.targetName) {
    target = {
      name: assertIdentifier(input.targetName, "table"),
      ...(input.namespace ? { namespace: assertIdentifier(input.namespace, "schema") } : {}),
    };
  } else {
    const pattern = input.preference?.targetName ?? DEFAULT_PATTERN;
    const resolved = resolveTargetName(pattern, input.datasetName);
    target = input.namespace
      ? { name: resolved.name, namespace: assertIdentifier(input.namespace, "schema") }
      : resolved;
  }
  return {
    dataSourceId,
    target,
    mode,
    confirmReplace,
  };
}

/**
 * Choose the destination and refuse replace without confirmation.
 * The flag must be true. A missing flag does not replace rows.
 */
export function planExport(input: ExportPlanInput): ExportPlan {
  const plan = resolveExportPlan(input);
  if (plan.mode === "replace" && !plan.confirmReplace) {
    throw new ExportConfirmationError();
  }
  return plan;
}
