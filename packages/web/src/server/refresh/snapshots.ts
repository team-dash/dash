import type { AdapterSchema, MergeOutputColumn } from "@dash/core";
import { randomId } from "../crypto.ts";
import { nowIso, schemaSnapshots, type SchemaSnapshotDoc } from "../db.ts";
import { hashAdapterSchema, hashDatasetSchema, canonicalDatasetSchema } from "./hash.ts";

const TTL_MS = 90 * 24 * 60 * 60 * 1000;

export interface SchemaHashResult {
  subjectKind: "source" | "dataset";
  subjectId: string;
  workspaceId: string;
  schemaHash: string;
  previousHash: string | null;
  sampleBased: boolean;
  truncated: boolean;
  changed: boolean;
}

async function latest(
  workspaceId: string,
  subjectKind: "source" | "dataset",
  subjectId: string,
): Promise<SchemaSnapshotDoc | null> {
  const filter =
    subjectKind === "source"
      ? { workspaceId, subjectKind, sourceId: subjectId }
      : { workspaceId, subjectKind, datasetId: subjectId };
  return (await schemaSnapshots()).find(filter).sort({ createdAt: -1 }).limit(1).next();
}

async function persist(doc: Omit<SchemaSnapshotDoc, "_id" | "createdAt" | "expireAt">): Promise<SchemaSnapshotDoc> {
  const createdAt = nowIso();
  const row: SchemaSnapshotDoc = {
    ...doc,
    _id: randomId(),
    createdAt,
    expireAt: new Date(Date.now() + TTL_MS),
  };
  try {
    await (await schemaSnapshots()).insertOne(row);
  } catch (cause) {
    const existing = await latest(doc.workspaceId, doc.subjectKind, doc.sourceId ?? doc.datasetId ?? "");
    if (existing && existing.schemaHash === doc.schemaHash) return existing;
    throw cause;
  }
  return row;
}

export async function recordSourceSchema(
  workspaceId: string,
  sourceId: string,
  schema: AdapterSchema,
): Promise<SchemaHashResult> {
  const hashed = hashAdapterSchema(schema);
  const previous = await latest(workspaceId, "source", sourceId);
  if (!previous || previous.schemaHash !== hashed.hash) {
    await persist({
      workspaceId,
      subjectKind: "source",
      sourceId,
      schemaHash: hashed.hash,
      sampleBased: hashed.sampleBased,
      truncated: hashed.truncated,
      canonical: hashed.canonical,
    });
  }
  return {
    subjectKind: "source",
    subjectId: sourceId,
    workspaceId,
    schemaHash: hashed.hash,
    previousHash: previous?.schemaHash ?? null,
    sampleBased: hashed.sampleBased,
    truncated: hashed.truncated,
    changed: previous !== null && previous.schemaHash !== hashed.hash,
  };
}

export async function recordDatasetSchema(
  workspaceId: string,
  datasetId: string,
  schema: readonly MergeOutputColumn[],
): Promise<SchemaHashResult> {
  const hash = hashDatasetSchema(schema);
  const previous = await latest(workspaceId, "dataset", datasetId);
  if (!previous || previous.schemaHash !== hash) {
    await persist({
      workspaceId,
      subjectKind: "dataset",
      datasetId,
      schemaHash: hash,
      sampleBased: false,
      truncated: false,
      canonical: canonicalDatasetSchema(schema),
    });
  }
  return {
    subjectKind: "dataset",
    subjectId: datasetId,
    workspaceId,
    schemaHash: hash,
    previousHash: previous?.schemaHash ?? null,
    sampleBased: false,
    truncated: false,
    changed: previous !== null && previous.schemaHash !== hash,
  };
}
