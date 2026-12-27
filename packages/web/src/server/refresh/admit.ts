import type { DataAdapter } from "@dash/core";
import { datasets } from "../db.ts";
import { listDependencyEdges } from "./edges.ts";
import { detectDataChange, detectSchemaHashChange } from "./detect.ts";
import { randomId } from "../crypto.ts";
import { claimRefreshJob, enqueueRefreshJobInsert, listQueuedJobs } from "./queue.ts";
import { autoRefreshOf } from "./policies.ts";
import { refreshExecutionAllowed } from "./switch.ts";
import { writeDatasetSnapshot, readCurrentDatasetRows } from "./snapshots-data.ts";

export interface SourceUpdateResult {
  changed: boolean;
  queuedDatasetIds: string[];
  skippedDatasetIds: string[];
}

/**
 * One path for a source refresh or a source data change.
 * Only a dataset with `auto_refresh_on_source_update` true is queued.
 * A dataset with the flag false keeps its current snapshot.
 * While the switch is off, this path queues no job.
 */
export async function onSourceDataChange(input: {
  workspaceId: string;
  sourceId: string;
  adapter?: DataAdapter;
  resource?: string;
  previousCount?: number | null;
  previousWatermark?: string | null;
  previousContentHash?: string | null;
  previousSchemaHash?: string | null;
  currentSchemaHash?: string | null;
  /** When the caller already knows that the source changed. */
  changed?: boolean;
  slot?: string;
}): Promise<SourceUpdateResult> {
  let changed = input.changed === true;
  let detected = input.changed !== undefined;
  if (input.adapter && input.resource) {
    const data = await detectDataChange({
      adapter: input.adapter,
      resource: input.resource,
      previousCount: input.previousCount,
      previousWatermark: input.previousWatermark,
      previousContentHash: input.previousContentHash,
    });
    detected = true;
    changed = changed || data.changed;
  }
  if (input.previousSchemaHash && input.currentSchemaHash) {
    const schema = detectSchemaHashChange(input.previousSchemaHash, input.currentSchemaHash);
    detected = true;
    changed = changed || schema.changed;
  }
  if (!detected) changed = true;
  if (!changed) {
    return { changed: false, queuedDatasetIds: [], skippedDatasetIds: [] };
  }

  const edges = await listDependencyEdges(input.workspaceId, {
    fromKind: "source",
    fromId: input.sourceId,
    toKind: "dataset",
  });
  const queuedDatasetIds: string[] = [];
  const skippedDatasetIds: string[] = [];
  const slot = input.slot ?? `source_update:${randomId()}`;
  const executionAllowed = await refreshExecutionAllowed();
  for (const edge of edges) {
    const row = await (await datasets()).findOne({ _id: edge.toId, workspaceId: input.workspaceId });
    if (!row) continue;
    if (!autoRefreshOf(row) || !executionAllowed) {
      skippedDatasetIds.push(row._id);
      continue;
    }
    const queued = await enqueueRefreshJobInsert({
      workspaceId: input.workspaceId,
      datasetId: row._id,
      sourceId: input.sourceId,
      kind: "refresh_dataset",
      trigger: "source_update",
      slot,
    });
    if (queued.rateLimited || queued.disabled) {
      skippedDatasetIds.push(row._id);
      continue;
    }
    if (queued.inserted || queued.job) queuedDatasetIds.push(row._id);
  }
  return { changed: true, queuedDatasetIds, skippedDatasetIds };
}

/**
 * Manual refresh ignores the auto flag.
 * The dataset schedule uses the same path with trigger `schedule`.
 */
export async function requestDatasetRefresh(input: {
  workspaceId: string;
  datasetId: string;
  trigger: "manual" | "schedule";
  actorUserId?: string | null;
  credentialId?: string | null;
  slot?: string;
}): Promise<{ ok: true; queued: true; jobId: string } | { ok: false; code: string; message: string }> {
  const row = await (await datasets()).findOne({ _id: input.datasetId, workspaceId: input.workspaceId });
  if (!row) {
    return { ok: false, code: "not_found", message: "The id is missing or not available in this workspace." };
  }
  if (!(await refreshExecutionAllowed())) {
    return { ok: false, code: "refresh_disabled", message: "Refresh execution is off." };
  }
  const queued = await enqueueRefreshJobInsert({
    workspaceId: input.workspaceId,
    datasetId: input.datasetId,
    kind: "refresh_dataset",
    trigger: input.trigger,
    actorUserId: input.actorUserId,
    credentialId: input.credentialId,
    slot: input.slot ?? `${input.trigger}:${randomId()}`,
  });
  if (queued.disabled) {
    return { ok: false, code: "refresh_disabled", message: "Refresh execution is off." };
  }
  if (queued.rateLimited || !queued.job) {
    return { ok: false, code: "rate_limited", message: "This workspace reached the refresh rate limit." };
  }
  return { ok: true, queued: true, jobId: queued.job._id };
}

/**
 * Execute a queued dataset refresh.
 * The switch must allow execution. A source-update job also needs the auto flag.
 */
export async function executeDatasetRefresh(input: {
  workspaceId: string;
  datasetId: string;
  trigger: "manual" | "schedule" | "source_update";
  rows: Record<string, unknown>[];
}): Promise<{ ok: true; snapshotId: string } | { ok: false; code: string; message: string }> {
  const claim = await claimRefreshJob();
  if (!claim.ok) return claim;
  const row = await (await datasets()).findOne({ _id: input.datasetId, workspaceId: input.workspaceId });
  if (!row) {
    return { ok: false, code: "not_found", message: "The id is missing or not available in this workspace." };
  }
  if (input.trigger === "source_update" && !autoRefreshOf(row)) {
    return { ok: false, code: "refresh_disabled", message: "This dataset does not refresh on a source update." };
  }
  const written = await writeDatasetSnapshot({
    workspaceId: input.workspaceId,
    datasetId: input.datasetId,
    rows: input.rows,
    schema: row.schema,
    truncated: row.truncated,
  });
  return { ok: true, snapshotId: written.snapshotId };
}

export async function sourceUpdateLeftDatasetUnchanged(
  workspaceId: string,
  datasetId: string,
  beforeRows: Record<string, unknown>[],
): Promise<boolean> {
  const after = await readCurrentDatasetRows(workspaceId, datasetId);
  return JSON.stringify(after) === JSON.stringify(beforeRows);
}

export { listQueuedJobs, refreshExecutionAllowed };
