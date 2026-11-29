import { isDataSourceKind, type ExportPreference } from "@dash/core";
import { assertTargetPattern } from "@dash/export/names";
import { users } from "../db.ts";
import { getDataSource } from "./data-sources.ts";

export class ExportPreferenceError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ExportPreferenceError";
  }
}

export async function getExportPreference(userId: string): Promise<ExportPreference | null> {
  const row = await (await users()).findOne({ _id: userId });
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

export async function setExportPreference(
  userId: string,
  preference: ExportPreference | null,
): Promise<ExportPreference | null> {
  const collection = await users();
  if (preference === null) {
    await collection.updateOne({ _id: userId }, { $unset: { exportPreference: "" } });
    return null;
  }
  const source = await getDataSource(preference.dataSourceId);
  if (!source) {
    throw new ExportPreferenceError("Data source not found.");
  }
  if (source.kind !== preference.provider) {
    throw new ExportPreferenceError("The provider does not match the data source.");
  }
  const targetName = assertTargetPattern(preference.targetName);
  const stored: ExportPreference = {
    dataSourceId: preference.dataSourceId,
    provider: preference.provider,
    targetName,
  };
  await collection.updateOne({ _id: userId }, { $set: { exportPreference: stored } });
  return stored;
}
