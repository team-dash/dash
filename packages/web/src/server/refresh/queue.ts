import { randomId } from "../crypto.ts";
import {
  agentCredentials,
  apiTokens,
  daysFromNow,
  nowIso,
  refreshJobsV2,
  type RefreshJobDoc,
  type RefreshJobKind,
  type RefreshTrigger,
} from "../db.ts";
import { writeRefreshAuditRecord } from "./audit.ts";
import { sha256Hex } from "./hash.ts";
import { refreshExecutionAllowed } from "./switch.ts";
import { jobFits } from "../tenancy/quotas.ts";

export const JOB_LEASE_MS = 5 * 60_000;
export const JOB_HEARTBEAT_MS = 30_000;
export const JOB_MAX_ATTEMPTS = 8;
export const JOB_BACKOFF_CAP_MS = 15 * 60_000;
/** One workspace has at most this many leased jobs. A unique index enforces the cap. */
export const WORKSPACE_RUNNING_CAP = 1;
export const WORKSPACE_ENQUEUE_CAP = 30;
export const WORKSPACE_ENQUEUE_WINDOW_MS = 60_000;
/** The refresh page shows failed jobs, so a finished job stays for this time. */
export const FINISHED_JOB_DAYS = 14;

const ACTIVE_STATUSES = ["queued", "leased"] as const;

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

/** The job runner polls every 15 seconds. The first retry waits longer than that poll. */
export const JOB_BACKOFF_BASE_MS = 30_000;

/** Delay after a failed attempt. Attempt 1 waits about 30 seconds, then the delay doubles. */
export function retryDelayMs(attempt: number, random: () => number = Math.random): number {
  const exp = Math.min(JOB_BACKOFF_CAP_MS, JOB_BACKOFF_BASE_MS * 2 ** Math.max(0, attempt - 1));
  const jitter = Math.floor(random() * Math.max(1, Math.floor(exp * 0.25)));
  return Math.min(JOB_BACKOFF_CAP_MS, exp + jitter);
}

function isDuplicateKey(error: unknown): boolean {
  return Boolean(error && typeof error === "object" && "code" in error && (error as { code?: number }).code === 11000);
}

async function findActiveJob(input: {
  workspaceId: string;
  datasetId?: string | null;
  trigger: RefreshTrigger;
  idempotencyKey: string;
}): Promise<RefreshJobDoc | null> {
  const collection = await refreshJobsV2();
  const byKey = await collection.findOne({
    idempotencyKey: input.idempotencyKey,
    status: { $in: [...ACTIVE_STATUSES] },
  });
  if (byKey) return byKey;
  if (!input.datasetId) return null;
  return collection.findOne({
    workspaceId: input.workspaceId,
    datasetId: input.datasetId,
    trigger: input.trigger,
    status: { $in: [...ACTIVE_STATUSES] },
  });
}

export async function enqueueRefreshJob(input: {
  workspaceId: string;
  datasetId?: string | null;
  sourceId?: string | null;
  widgetId?: string | null;
  kind: RefreshJobKind;
  trigger: RefreshTrigger;
  actorUserId?: string | null;
  credentialId?: string | null;
  slot: string;
}): Promise<RefreshJobDoc> {
  const result = await enqueueRefreshJobInsert(input);
  if (result.disabled) throw new Error("Refresh execution is off.");
  if (result.rateLimited || !result.job) throw new Error("This workspace reached the refresh rate limit.");
  return result.job;
}

/** Insert one job. The switch must be on. `inserted` is true only when this call writes the row. */
export async function enqueueRefreshJobInsert(input: {
  workspaceId: string;
  datasetId?: string | null;
  sourceId?: string | null;
  widgetId?: string | null;
  kind: RefreshJobKind;
  trigger: RefreshTrigger;
  actorUserId?: string | null;
  credentialId?: string | null;
  slot: string;
}): Promise<{ job: RefreshJobDoc | null; inserted: boolean; disabled: boolean; rateLimited: boolean }> {
  if (!(await refreshExecutionAllowed())) {
    return { job: null, inserted: false, disabled: true, rateLimited: false };
  }
  const collection = await refreshJobsV2();
  const idempotencyKey = refreshIdempotencyKey({
    workspaceId: input.workspaceId,
    datasetId: input.datasetId,
    sourceId: input.sourceId,
    widgetId: input.widgetId,
    kind: input.kind,
    trigger: input.trigger,
    slot: input.slot,
  });
  const existing = await findActiveJob({
    workspaceId: input.workspaceId,
    datasetId: input.datasetId,
    trigger: input.trigger,
    idempotencyKey,
  });
  if (existing) return { job: existing, inserted: false, disabled: false, rateLimited: false };
  const since = new Date(Date.now() - WORKSPACE_ENQUEUE_WINDOW_MS).toISOString();
  const recent = await collection.countDocuments({ workspaceId: input.workspaceId, createdAt: { $gte: since } });
  if (recent >= WORKSPACE_ENQUEUE_CAP || !(await jobFits())) {
    return { job: null, inserted: false, disabled: false, rateLimited: true };
  }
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
    credentialId: input.credentialId ?? null,
    createdAt,
    updatedAt: createdAt,
    finishedAt: null,
    errorCode: null,
    errorStage: null,
    errorDetail: null,
  };
  try {
    await collection.insertOne(job);
  } catch (error) {
    if (!isDuplicateKey(error)) throw new Error("Dash could not queue the refresh job.");
    const raced = await findActiveJob({
      workspaceId: input.workspaceId,
      datasetId: input.datasetId,
      trigger: input.trigger,
      idempotencyKey,
    });
    if (raced) return { job: raced, inserted: false, disabled: false, rateLimited: false };
    throw new Error("Dash could not queue the refresh job.");
  }
  const after = await collection.countDocuments({ workspaceId: input.workspaceId, createdAt: { $gte: since } });
  if (after > WORKSPACE_ENQUEUE_CAP) {
    const window = await collection
      .find({ workspaceId: input.workspaceId, createdAt: { $gte: since } })
      .sort({ createdAt: 1, _id: 1 })
      .limit(WORKSPACE_ENQUEUE_CAP + 5)
      .toArray();
    if (!window.slice(0, WORKSPACE_ENQUEUE_CAP).some((row) => row._id === job._id)) {
      await collection.deleteOne({ _id: job._id, status: "queued" });
      return { job: null, inserted: false, disabled: false, rateLimited: true };
    }
  }
  await writeRefreshAuditRecord({
    workspaceId: job.workspaceId,
    actorUserId: job.actorUserId ?? "system",
    credentialId: job.credentialId,
    action: "enqueue_refresh_job",
    targetKind: job.datasetId ? "dataset" : job.sourceId ? "source" : "job",
    targetId: job.datasetId ?? job.sourceId ?? job._id,
    result: "ok",
  });
  return { job, inserted: true, disabled: false, rateLimited: false };
}

export async function listQueuedJobs(workspaceId: string, datasetId?: string): Promise<RefreshJobDoc[]> {
  const filter: Record<string, unknown> = { workspaceId, status: "queued" };
  if (datasetId) filter.datasetId = datasetId;
  return (await refreshJobsV2()).find(filter).sort({ createdAt: 1 }).toArray();
}

/** True when the stored credential or token is still valid. A missing id is a session or system job. */
export async function credentialAllowsClaim(credentialId: string | null | undefined, now = new Date()): Promise<boolean> {
  if (!credentialId) return true;
  const credential = await (await agentCredentials()).findOne({ _id: credentialId });
  if (credential) {
    if (credential.revokedAt) return false;
    if (credential.expiresAt && Date.parse(credential.expiresAt) <= now.getTime()) return false;
    return true;
  }
  const token = await (await apiTokens()).findOne({ _id: credentialId });
  if (!token) return false;
  if (token.revokedAt) return false;
  if (token.expiresAt && Date.parse(token.expiresAt) <= now.getTime()) return false;
  return true;
}

async function reclaimStaleLeases(now: Date, workspaceId?: string): Promise<void> {
  const filter: Record<string, unknown> = { status: "leased", leaseUntil: { $lte: now.toISOString() } };
  if (workspaceId) filter.workspaceId = workspaceId;
  await (await refreshJobsV2()).updateMany(filter, {
    $set: { status: "queued", leaseOwner: null, leaseUntil: null, updatedAt: now.toISOString() },
  });
}

/**
 * Claim one due job with a lease.
 * The switch must be on. A stale lease returns to the queue first.
 */
export async function claimNextRefreshJob(
  owner: string,
  workspaceId?: string,
  now = new Date(),
): Promise<RefreshJobDoc | null> {
  if (!(await refreshExecutionAllowed())) return null;
  await reclaimStaleLeases(now, workspaceId);
  const filter: Record<string, unknown> = {
    status: "queued",
    nextAttemptAt: { $lte: now.toISOString() },
  };
  if (workspaceId) filter.workspaceId = workspaceId;
  const candidates = await (await refreshJobsV2()).find(filter).sort({ createdAt: 1 }).limit(20).toArray();
  for (const candidate of candidates) {
    if (!(await credentialAllowsClaim(candidate.credentialId, now))) {
      const failed = await finishRefreshJob(candidate._id, "failed", "credential_revoked", now, null, "queued");
      if (failed) {
        await writeRefreshAuditRecord({
          workspaceId: candidate.workspaceId,
          actorUserId: candidate.actorUserId ?? "system",
          credentialId: candidate.credentialId,
          action: "refresh_job_claim",
          targetKind: "job",
          targetId: candidate._id,
          result: "error",
          code: "credential_revoked",
        });
      }
      continue;
    }
    const leaseUntil = new Date(now.getTime() + JOB_LEASE_MS).toISOString();
    let claimed: RefreshJobDoc | null = null;
    try {
      claimed = await (await refreshJobsV2()).findOneAndUpdate(
        { _id: candidate._id, status: "queued", nextAttemptAt: { $lte: now.toISOString() } },
        {
          $set: {
            status: "leased",
            leaseOwner: owner,
            leaseUntil,
            updatedAt: now.toISOString(),
          },
          $inc: { attempt: 1 },
        },
        { returnDocument: "after" },
      );
    } catch (error) {
      if (isDuplicateKey(error)) continue;
      throw error;
    }
    if (!claimed) continue;
    await writeRefreshAuditRecord({
      workspaceId: claimed.workspaceId,
      actorUserId: claimed.actorUserId ?? "system",
      credentialId: claimed.credentialId,
      action: "refresh_job_claim",
      targetKind: "job",
      targetId: claimed._id,
      result: "ok",
    });
    return claimed;
  }
  return null;
}

export async function jobLeaseHeld(jobId: string, owner: string | null | undefined): Promise<boolean> {
  if (!owner) return false;
  const row = await (await refreshJobsV2()).findOne({ _id: jobId, status: "leased", leaseOwner: owner });
  return Boolean(row);
}

export async function extendRefreshLease(jobId: string, owner: string, now = new Date()): Promise<boolean> {
  const result = await (await refreshJobsV2()).updateOne(
    { _id: jobId, status: "leased", leaseOwner: owner },
    { $set: { leaseUntil: new Date(now.getTime() + JOB_LEASE_MS).toISOString(), updatedAt: now.toISOString() } },
  );
  return result.matchedCount === 1;
}

export async function finishRefreshJob(
  jobId: string,
  status: "succeeded" | "failed" | "cancelled",
  errorCode: string | null,
  now = new Date(),
  owner?: string | null,
  requireStatus?: "queued" | "leased",
  errorDetail: string | null = null,
  errorStage: string | null = null,
): Promise<boolean> {
  if (!owner && !requireStatus) return false;
  const filter: Record<string, unknown> = { _id: jobId };
  if (owner) {
    filter.status = "leased";
    filter.leaseOwner = owner;
  } else if (requireStatus) {
    filter.status = requireStatus;
  }
  const result = await (await refreshJobsV2()).updateOne(filter, {
    $set: {
      status,
      leaseOwner: null,
      leaseUntil: null,
      errorCode,
      errorStage,
      errorDetail,
      updatedAt: now.toISOString(),
      finishedAt: now.toISOString(),
      expireAt: daysFromNow(FINISHED_JOB_DAYS, now.getTime()),
    },
  });
  return result.matchedCount === 1;
}

/** Retry a failed attempt, or mark the job failed after the attempt cap. */
export async function retryOrFailRefreshJob(
  job: RefreshJobDoc,
  errorCode: string,
  now = new Date(),
  random: () => number = Math.random,
  errorDetail: string | null = null,
  errorStage: string | null = null,
): Promise<"queued" | "failed" | "lost"> {
  if (!job.leaseOwner) return "lost";
  if (job.attempt >= JOB_MAX_ATTEMPTS) {
    const finished = await finishRefreshJob(
      job._id,
      "failed",
      errorCode,
      now,
      job.leaseOwner,
      undefined,
      errorDetail,
      errorStage,
    );
    return finished ? "failed" : "lost";
  }
  const nextAttemptAt = new Date(now.getTime() + retryDelayMs(job.attempt, random)).toISOString();
  const filter: Record<string, unknown> = { _id: job._id, status: "leased", leaseOwner: job.leaseOwner };
  const updated = await (await refreshJobsV2()).updateOne(filter, {
    $set: {
      status: "queued",
      leaseOwner: null,
      leaseUntil: null,
      nextAttemptAt,
      errorCode,
      errorStage,
      errorDetail,
      updatedAt: now.toISOString(),
    },
  });
  return updated.matchedCount === 1 ? "queued" : "lost";
}

/** Claim is behind the fail-closed switch. */
export async function claimRefreshJob(): Promise<{ ok: false; code: "refresh_disabled"; message: string } | { ok: true }> {
  if (!(await refreshExecutionAllowed())) {
    return { ok: false, code: "refresh_disabled", message: "Refresh execution is off." };
  }
  return { ok: true };
}
