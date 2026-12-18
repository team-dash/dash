import { isDataSourceKind, type ExportPreference } from "@dash/core";
import { assertTargetPattern } from "@dash/export/names";
import { workspaces } from "../db.ts";
import { getDataSource, type DataSourceAccess } from "./data-sources.ts";

export class ExportPreferenceError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ExportPreferenceError";
  }
}

/** The export destination of a workspace. Each member of the workspace uses it. */
export async function getExportPreference(workspaceId: string): Promise<ExportPreference | null> {
  const row = await (await workspaces()).findOne({ _id: workspaceId });
  const value = row?.exportPreference;
  if (!value || typeof value !== "object") {
    return null;
  }
  if (
    typeof value.dataSourceId !== "string" ||
    typeof value.provider !== "string" ||
    !isDataSourceKind(value.provider) ||
    typeof value.targetName !== "string"
  ) {
    return null;
  }
  return {
    dataSourceId: value.dataSourceId,
    provider: value.provider,
    targetName: value.targetName,
  };
}

/** Set the export destination of a workspace. The caller checks that the user can manage the workspace. */
export async function setExportPreference(
  workspaceId: string,
  preference: ExportPreference | null,
  access: DataSourceAccess = { workspaceId, includeUnowned: false },
): Promise<ExportPreference | null> {
  const collection = await workspaces();
  if (preference === null) {
    await collection.updateOne({ _id: workspaceId }, { $unset: { exportPreference: "" } });
    return null;
  }
  const source = await getDataSource(access, preference.dataSourceId);
  if (!source) {
    throw new ExportPreferenceError("Data source not found.");
  }
  if (source.kind !== preference.provider) {
    throw new ExportPreferenceError("The provider does not match the data source.");
  }
  let targetName: string;
  try {
    targetName = assertTargetPattern(preference.targetName);
  } catch (cause) {
    throw new ExportPreferenceError(cause instanceof Error ? cause.message : "The target name is not valid.");
  }
  const stored: ExportPreference = {
    dataSourceId: preference.dataSourceId,
    provider: preference.provider,
    targetName,
  };
  await collection.updateOne({ _id: workspaceId }, { $set: { exportPreference: stored } });
  return stored;
}
