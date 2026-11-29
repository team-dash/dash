import type { DatasetColumn, DatasetRecord } from "@dash/core";
import { datasets, type DatasetDoc } from "../db.ts";

function readColumns(value: unknown): DatasetColumn[] | undefined {
  if (!Array.isArray(value)) {
    return undefined;
  }
  const columns: DatasetColumn[] = [];
  for (const column of value) {
    if (!column || typeof column !== "object") {
      return undefined;
    }
    const record = column as { name?: unknown; type?: unknown; nullable?: unknown };
    if (typeof record.name !== "string" || typeof record.type !== "string" || typeof record.nullable !== "boolean") {
      return undefined;
    }
    columns.push({ name: record.name, type: record.type, nullable: record.nullable });
  }
  return columns;
}

function readRows(value: unknown): Record<string, unknown>[] | undefined {
  if (!Array.isArray(value)) {
    return undefined;
  }
  const rows: Record<string, unknown>[] = [];
  for (const row of value) {
    if (!row || typeof row !== "object" || Array.isArray(row)) {
      return undefined;
    }
    rows.push(row as Record<string, unknown>);
  }
  return rows;
}

function toDataset(row: DatasetDoc): DatasetRecord | undefined {
  const columns = readColumns(row.columns) ?? readColumns(row.schema);
  const storedRows = readRows(row.rows);
  if (!row.workspaceId || typeof row.name !== "string" || !columns || !storedRows) {
    return undefined;
  }
  return {
    id: row._id,
    workspaceId: row.workspaceId,
    name: row.name,
    description: typeof row.description === "string" ? row.description : "",
    columns,
    rows: storedRows,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    createdBy: row.createdBy,
  };
}

/** Datasets in one workspace, newest first. Unreadable documents are omitted. */
export async function listDatasets(workspaceId: string): Promise<DatasetRecord[]> {
  const rows = await (await datasets()).find({ workspaceId }).sort({ updatedAt: -1 }).toArray();
  return rows.flatMap((row) => {
    const dataset = toDataset(row);
    return dataset ? [dataset] : [];
  });
}

export async function getDataset(workspaceId: string, id: string): Promise<DatasetRecord | undefined> {
  const row = await (await datasets()).findOne({ _id: id, workspaceId });
  return row ? toDataset(row) : undefined;
}
