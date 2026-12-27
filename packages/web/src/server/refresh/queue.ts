import { randomId } from "../crypto.ts";
import {
  nowIso,
  refreshJobsV2,
  type RefreshJobDoc,
  type RefreshJobKind,
  type RefreshTrigger,
} from "../db.ts";
import { sha256Hex } from "./hash.ts";
import { refreshExecutionAllowed } from "./switch.ts";

export function refreshIdempotencyKey(parts: {
  workspaceId: string;
  datasetId?: string | null;
  sourceId?: string | null;
  widgetId?: string | null;
  kind: RefreshJobKind;
  trigger: RefreshTrigger;
  slot: string;
}): string {
  return sha256Hex(
    [parts.workspaceId, parts.datasetId ?? "", parts.sourceId ?? "", parts.widgetId ?? "", parts.kind, parts.trigger, parts.slot].join(":"),
  );
}

export async function enqueueRefreshJob(input: {
  workspaceId: string;
  datasetId?: string | null;
  sourceId?: string | null;
  widgetId?: string | null;
  kind: RefreshJobKind;
  trigger: RefreshTrigger;
  actorUserId?: string | null;
  slot: string;
}): Promise<RefreshJobDoc> {
  return (await enqueueRefreshJobInsert(input)).job;
}

/** Insert one job. `inserted` is true only when this call writes the row. */
export async function enqueueRefreshJobInsert(input: {
  workspaceId: string;
  datasetId?: string | null;
  sourceId?: string | null;
  widgetId?: string | null;
  kind: RefreshJobKind;
  trigger: RefreshTrigger;
  actorUserId?: string | null;
  slot: string;
}): Promise<{ job: RefreshJobDoc; inserted: boolean }> {
  const idempotencyKey = refreshIdempotencyKey({
    workspaceId: input.workspaceId,
    datasetId: input.datasetId,
    sourceId: input.sourceId,
    widgetId: input.widgetId,
    kind: input.kind,
    trigger: input.trigger,
    slot: input.slot,
  });
  const collection = await refreshJobsV2();
  const existing = await collection.findOne({ idempotencyKey });
  if (existing) return { job: existing, inserted: false };
  const createdAt = nowIso();
  const job: RefreshJobDoc = {
    _id: randomId(),
    workspaceId: input.workspaceId,
    datasetId: input.datasetId ?? null,
    sourceId: input.sourceId ?? null,
    widgetId: input.widgetId ?? null,
    kind: input.kind,
    status: "queued",
    idempotencyKey,
    leaseOwner: null,
    leaseUntil: null,
    attempt: 0,
    nextAttemptAt: createdAt,
    trigger: input.trigger,
    actorUserId: input.actorUserId ?? null,
    credentialId: null,
    createdAt,
    updatedAt: createdAt,
    finishedAt: null,
  };
  try {
    await collection.insertOne(job);
    return { job, inserted: true };
  } catch {
    const raced = await collection.findOne({ idempotencyKey });
    if (raced) return { job: raced, inserted: false };
    throw new Error("Dash could not queue the refresh job.");
  }
}

export async function listQueuedJobs(workspaceId: string, datasetId?: string): Promise<RefreshJobDoc[]> {
  const filter: Record<string, unknown> = { workspaceId, status: "queued" };
  if (datasetId) filter.datasetId = datasetId;
  return (await refreshJobsV2()).find(filter).sort({ createdAt: 1 }).toArray();
}

/** Claim is a later phase. This check keeps execution behind the fail-closed switch. */
export async function claimRefreshJob(): Promise<{ ok: false; code: "refresh_disabled"; message: string } | { ok: true }> {
  if (!(await refreshExecutionAllowed())) {
    return { ok: false, code: "refresh_disabled", message: "Refresh execution is off." };
  }
  return { ok: true };
}
