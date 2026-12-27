import { randomId } from "../crypto.ts";
import { datasets, refreshHistory, refreshPolicies, schemaSnapshots } from "../db.ts";
import { runDatasetSpec } from "../services/dataset-build.ts";
import { schemaForDataSource } from "../services/query.ts";
import { writeRefreshAuditRecord } from "./audit.ts";
import { autoRefreshOf } from "./policies.ts";
import {
  JOB_HEARTBEAT_MS,
  JOB_LEASE_MS,
  claimNextRefreshJob,
  credentialAllowsClaim,
  extendRefreshLease,
  finishRefreshJob,
  jobLeaseHeld,
  retryOrFailRefreshJob,
} from "./queue.ts";
import { hashAdapterSchema, hashDatasetSchema } from "./hash.ts";
import { recordDatasetSchema, recordSourceSchema } from "./snapshots.ts";
import { writeDatasetSnapshot, readCurrentDatasetRows } from "./snapshots-data.ts";
import { refreshExecutionAllowed } from "./switch.ts";
import type { RefreshJobDoc } from "../db.ts";

const RUNNER_OWNER = `runner:${randomId()}`;

async function latestSourceHash(workspaceId: string, sourceId: string): Promise<string | null> {
  const row = await (await schemaSnapshots())
    .find({ workspaceId, subjectKind: "source", sourceId })
    .sort({ createdAt: -1 })
    .limit(1)
    .next();
  return row?.schemaHash ?? null;
}

async function latestDatasetHash(workspaceId: string, datasetId: string): Promise<string | null> {
  const row = await (await schemaSnapshots())
    .find({ workspaceId, subjectKind: "dataset", datasetId })
    .sort({ createdAt: -1 })
    .limit(1)
    .next();
  return row?.schemaHash ?? null;
}

async function writeHistory(input: {
  workspaceId: string;
  datasetId: string;
  jobId: string;
  status: string;
  snapshotId: string | null;
  rowCount: number | null;
  schemaHash: string | null;
}): Promise<void> {
  await (await refreshHistory()).insertOne({
    _id: randomId(),
    workspaceId: input.workspaceId,
    datasetId: input.datasetId,
    jobId: input.jobId,
    schemaHash: input.schemaHash,
    dataHash: null,
    definitionHash: null,
    snapshotId: input.snapshotId,
    rowCount: input.rowCount,
    status: input.status,
    createdAt: new Date().toISOString(),
  });
}

function startLeaseHeartbeat(job: RefreshJobDoc): () => void {
  const owner = job.leaseOwner ?? RUNNER_OWNER;
  const timer = setInterval(() => {
    void extendRefreshLease(job._id, owner);
  }, JOB_HEARTBEAT_MS);
  timer.unref?.();
  return () => clearInterval(timer);
}

async function withJobTimeout<T>(work: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      work,
      new Promise<T>((_, reject) => {
        timer = setTimeout(() => reject(new Error("refresh_timeout")), JOB_LEASE_MS);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

async function failJob(
  job: RefreshJobDoc,
  code: string,
  before: Record<string, unknown>[],
  snapshotId: string | null,
  schemaHash: string | null,
  terminal: boolean,
): Promise<{ ok: false; code: string }> {
  const outcome = terminal
    ? (await finishRefreshJob(job._id, "failed", code, new Date(), job.leaseOwner) ? "failed" : "lost")
    : await retryOrFailRefreshJob(job, code);
  if (outcome === "lost") return { ok: false, code: "refresh_timeout" };
  if (job.datasetId) {
    await writeHistory({
      workspaceId: job.workspaceId,
      datasetId: job.datasetId,
      jobId: job._id,
      status: outcome === "failed" ? "failed" : "queued",
      snapshotId,
      rowCount: before.length,
      schemaHash,
    });
  }
  await writeRefreshAuditRecord({
    workspaceId: job.workspaceId,
    actorUserId: job.actorUserId ?? "system",
    credentialId: job.credentialId,
    action: "refresh_job_result",
    targetKind: "dataset",
    targetId: job.datasetId ?? job._id,
    result: "error",
    code,
  });
  return { ok: false, code };
}

/**
 * Run one claimed dataset job.
 * A schema hash mismatch or a failed write leaves the last good snapshot in place.
 */
export async function runClaimedRefreshJob(job: RefreshJobDoc): Promise<{ ok: true } | { ok: false; code: string }> {
  if (!(await jobLeaseHeld(job._id, job.leaseOwner))) {
    return { ok: false, code: "refresh_timeout" };
  }
  if (!(await refreshExecutionAllowed())) {
    await retryOrFailRefreshJob(job, "refresh_disabled");
    return { ok: false, code: "refresh_disabled" };
  }
  if (!(await credentialAllowsClaim(job.credentialId))) {
    await finishRefreshJob(job._id, "failed", "credential_revoked", new Date(), job.leaseOwner);
    return { ok: false, code: "credential_revoked" };
  }
  if (!job.datasetId) {
    await finishRefreshJob(job._id, "failed", "invalid_request", new Date(), job.leaseOwner);
    return { ok: false, code: "invalid_request" };
  }
  const row = await (await datasets()).findOne({ _id: job.datasetId, workspaceId: job.workspaceId });
  if (!row) {
    await finishRefreshJob(job._id, "failed", "not_found", new Date(), job.leaseOwner);
    return { ok: false, code: "not_found" };
  }
  if (job.trigger === "source_update" && !autoRefreshOf(row)) {
    await finishRefreshJob(job._id, "cancelled", "refresh_disabled", new Date(), job.leaseOwner);
    return { ok: false, code: "refresh_disabled" };
  }
  const before = await readCurrentDatasetRows(job.workspaceId, job.datasetId);
  const access = { workspaceId: job.workspaceId, includeUnowned: false };
  const stopHeartbeat = startLeaseHeartbeat(job);
  try {
    await extendRefreshLease(job._id, job.leaseOwner ?? RUNNER_OWNER);
    for (const source of row.sources) {
      const schema = await withJobTimeout(schemaForDataSource(access, source.dataSourceId));
      const currentHash = hashAdapterSchema(schema).hash;
      const previousHash = await latestSourceHash(job.workspaceId, source.dataSourceId);
      if (!previousHash) {
        await recordSourceSchema(job.workspaceId, source.dataSourceId, schema);
      } else if (previousHash !== currentHash) {
        return failJob(job, "schema_drift", before, row.currentSnapshotId ?? null, currentHash, true);
      }
    }
    if (!row.spec) {
      await finishRefreshJob(job._id, "failed", "invalid_request", new Date(), job.leaseOwner);
      return { ok: false, code: "invalid_request" };
    }
    await extendRefreshLease(job._id, job.leaseOwner ?? RUNNER_OWNER);
    const built = await withJobTimeout(runDatasetSpec(access, row.spec));
    if (built.truncated) {
      return failJob(job, "refresh_partial", before, row.currentSnapshotId ?? null, null, false);
    }
    const outputHash = hashDatasetSchema(built.schema);
    const previousDatasetHash = (await latestDatasetHash(job.workspaceId, job.datasetId)) ?? hashDatasetSchema(row.schema);
    if (previousDatasetHash !== outputHash) {
      return failJob(job, "schema_drift", before, row.currentSnapshotId ?? null, outputHash, true);
    }
    if (!(await credentialAllowsClaim(job.credentialId))) {
      return failJob(job, "credential_revoked", before, row.currentSnapshotId ?? null, null, true);
    }
    await extendRefreshLease(job._id, job.leaseOwner ?? RUNNER_OWNER);
    if (!(await jobLeaseHeld(job._id, job.leaseOwner))) {
      return { ok: false, code: "refresh_timeout" };
    }
    const written = await writeDatasetSnapshot({
      workspaceId: job.workspaceId,
      datasetId: job.datasetId,
      rows: built.rows,
      schema: built.schema,
      truncated: built.truncated,
    });
    await recordDatasetSchema(job.workspaceId, job.datasetId, built.schema);
    await (await refreshPolicies()).updateOne(
      { workspaceId: job.workspaceId, datasetId: job.datasetId },
      { $set: { currentSnapshotId: written.snapshotId, schemaHash: outputHash, updatedAt: new Date().toISOString() } },
    );
    const finished = await finishRefreshJob(job._id, "succeeded", null, new Date(), job.leaseOwner);
    if (!finished) return { ok: false, code: "refresh_timeout" };
    await writeHistory({
      workspaceId: job.workspaceId,
      datasetId: job.datasetId,
      jobId: job._id,
      status: "succeeded",
      snapshotId: written.snapshotId,
      rowCount: built.rows.length,
      schemaHash: outputHash,
    });
    await writeRefreshAuditRecord({
      workspaceId: job.workspaceId,
      actorUserId: job.actorUserId ?? "system",
      credentialId: job.credentialId,
      action: "refresh_job_result",
      targetKind: "dataset",
      targetId: job.datasetId,
      result: "ok",
    });
    return { ok: true };
  } catch (error) {
    const code = error instanceof Error && error.message === "refresh_timeout" ? "refresh_timeout" : "refresh_failed";
    return failJob(job, code, before, row.currentSnapshotId ?? null, null, false);
  } finally {
    stopHeartbeat();
  }
}

/** Claim and run due jobs. The switch must be on. */
export async function drainRefreshJobs(workspaceId?: string, limit = 5): Promise<number> {
  if (!(await refreshExecutionAllowed())) return 0;
  let ran = 0;
  for (let index = 0; index < limit; index += 1) {
    const job = await claimNextRefreshJob(RUNNER_OWNER, workspaceId);
    if (!job) break;
    await runClaimedRefreshJob(job);
    ran += 1;
  }
  return ran;
}

let jobTimer: ReturnType<typeof setInterval> | undefined;

/** In-process job runner while the container is awake. */
export function startJobRunner(): void {
  if (jobTimer) return;
  jobTimer = setInterval(() => {
    void drainRefreshJobs().catch((error: unknown) => {
      console.error("The refresh job runner failed.", error);
    });
  }, 15_000);
  jobTimer.unref?.();
}

export function stopJobRunner(): void {
  if (!jobTimer) return;
  clearInterval(jobTimer);
  jobTimer = undefined;
}
