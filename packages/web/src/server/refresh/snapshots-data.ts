import { randomId } from "../crypto.ts";
import {
  datasetRows,
  datasets,
  nowIso,
  type DatasetDoc,
  type DatasetRowChunkDoc,
} from "../db.ts";
import { DATASET_CHUNK_ROWS } from "../services/datasets.ts";
import { assertRowsFit } from "../tenancy/quotas.ts";

export const MAX_GOOD_SNAPSHOTS = 3;

async function backfillLegacySnapshot(row: DatasetDoc): Promise<string> {
  if (row.currentSnapshotId) return row.currentSnapshotId;
  const snapshotId = randomId();
  await (await datasetRows()).updateMany(
    { datasetId: row._id, workspaceId: row.workspaceId, snapshotId: { $exists: false } },
    { $set: { snapshotId } },
  );
  await (await datasets()).updateOne(
    { _id: row._id, workspaceId: row.workspaceId, currentSnapshotId: { $exists: false } },
    { $set: { currentSnapshotId: snapshotId, snapshotIds: [snapshotId] } },
  );
  return snapshotId;
}

/**
 * Write a new good snapshot, swap the pointer, and keep at most 3 versions.
 * A failed write leaves the old pointer in place.
 */
export async function writeDatasetSnapshot(input: {
  workspaceId: string;
  datasetId: string;
  rows: Record<string, unknown>[];
  schema?: DatasetDoc["schema"];
  truncated?: boolean;
}): Promise<{ snapshotId: string; previousSnapshotId: string | null }> {
  const collection = await datasets();
  const row = await collection.findOne({ _id: input.datasetId, workspaceId: input.workspaceId });
  if (!row) throw new Error("Dataset not found");
  await assertRowsFit(input.rows.length, input.datasetId);
  const previousSnapshotId = await backfillLegacySnapshot(row);
  const snapshotId = randomId();
  const chunks = await datasetRows();
  try {
    for (let index = 0; index * DATASET_CHUNK_ROWS < input.rows.length || (input.rows.length === 0 && index === 0); index += 1) {
      if (input.rows.length === 0) break;
      const slice = input.rows.slice(index * DATASET_CHUNK_ROWS, (index + 1) * DATASET_CHUNK_ROWS);
      const doc: DatasetRowChunkDoc = {
        _id: randomId(),
        datasetId: input.datasetId,
        workspaceId: input.workspaceId,
        snapshotId,
        index,
        rows: slice,
      };
      await chunks.insertOne(doc);
    }
  } catch (cause) {
    await chunks.deleteMany({ datasetId: input.datasetId, workspaceId: input.workspaceId, snapshotId });
    throw cause;
  }
  const versions = [...(row.snapshotIds ?? [previousSnapshotId]), snapshotId];
  const kept = versions.slice(-MAX_GOOD_SNAPSHOTS);
  const dropped = versions.filter((id) => !kept.includes(id));
  const swapped = await collection.updateOne(
    { _id: input.datasetId, workspaceId: input.workspaceId, currentSnapshotId: previousSnapshotId },
    {
      $set: {
        currentSnapshotId: snapshotId,
        snapshotIds: kept,
        rowCount: input.rows.length,
        ...(input.schema ? { schema: input.schema } : {}),
        ...(input.truncated !== undefined ? { truncated: input.truncated } : {}),
      },
    },
  );
  if (swapped.modifiedCount !== 1) {
    await chunks.deleteMany({ datasetId: input.datasetId, workspaceId: input.workspaceId, snapshotId });
    throw new Error("The snapshot pointer did not swap.");
  }
  if (dropped.length > 0) {
    await chunks.deleteMany({
      datasetId: input.datasetId,
      workspaceId: input.workspaceId,
      snapshotId: { $in: dropped },
    });
  }
  return { snapshotId, previousSnapshotId };
}

export async function readCurrentDatasetRows(workspaceId: string, datasetId: string): Promise<Record<string, unknown>[]> {
  const row = await (await datasets()).findOne({ _id: datasetId, workspaceId });
  if (!row) return [];
  const filter = row.currentSnapshotId
    ? { datasetId, workspaceId, snapshotId: row.currentSnapshotId }
    : { datasetId, workspaceId, snapshotId: { $exists: false } };
  const chunks = await (await datasetRows()).find(filter).sort({ index: 1 }).toArray();
  return chunks.flatMap((chunk) => chunk.rows);
}

export function snapshotCreatedAt(): string {
  return nowIso();
}
