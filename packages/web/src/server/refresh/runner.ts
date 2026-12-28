import { randomId } from "../crypto.ts";
import { datasets, refreshHistory, refreshPolicies, refreshSchedules, schemaSnapshots } from "../db.ts";
import { runDatasetSpec, storedSpecForRefresh } from "../services/dataset-build.ts";
import { schemaForDataSource } from "../services/query.ts";
import { writeRefreshAuditRecord } from "./audit.ts";
import { refreshFailureDetail } from "./failure.ts";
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
import { columnTypeFamily } from "@dash/merge";
import { hashAdapterSchema, hashDatasetSchema } from "./hash.ts";
import type { MergeOutputColumn } from "@dash/core";
import { recordDatasetSchema, recordSourceSchema } from "./snapshots.ts";
import { writeDatasetSnapshot } from "./snapshots-data.ts";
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

/** True when two schemas name the same columns and type families. */
function sameDatasetShape(left: readonly MergeOutputColumn[], right: readonly MergeOutputColumn[]): boolean {
  if (left.length !== right.length) return false;
  const order = (columns: readonly MergeOutputColumn[]) =>
    [...columns].sort((a, b) => a.name.localeCompare(b.name));
  const first = order(left);
  const second = order(right);
  return first.every((column, index) => {
    const other = second[index]!;
    return column.name === other.name && columnTypeFamily(column.type) === columnTypeFamily(other.type);
  });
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
  errorDetail?: string | null;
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
    errorDetail: input.errorDetail ?? null,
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
  schemaHash: string | null,
  terminal: boolean,
  detail: string,
): Promise<{ ok: false; code: string }> {
  const outcome = terminal
    ? (await finishRefreshJob(job._id, "failed", code, new Date(), job.leaseOwner, undefined, detail) ? "failed" : "lost")
    : await retryOrFailRefreshJob(job, code, new Date(), Math.random, detail);
  if (outcome === "lost") return { ok: false, code: "refresh_timeout" };
  if (job.datasetId) {
    await writeHistory({
      workspaceId: job.workspaceId,
      datasetId: job.datasetId,
      jobId: job._id,
      status: "failed",
      snapshotId: null,
      rowCount: null,
      schemaHash,
      errorDetail: detail,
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
    detail,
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
  const access = { workspaceId: job.workspaceId, includeUnowned: false };
  const stopHeartbeat = startLeaseHeartbeat(job);
  let stage = "schema";
  try {
    await extendRefreshLease(job._id, job.leaseOwner ?? RUNNER_OWNER);
    for (const source of row.sources) {
      const schema = await withJobTimeout(schemaForDataSource(access, source.dataSourceId));
      const currentHash = hashAdapterSchema(schema).hash;
      const previousHash = await latestSourceHash(job.workspaceId, source.dataSourceId);
      if (!previousHash) {
        await recordSourceSchema(job.workspaceId, source.dataSourceId, schema);
      } else if (previousHash !== currentHash) {
        return failJob(job, "schema_drift", currentHash, true, "schema: The source schema hash changed.");
      }
    }
    if (!row.spec) {
      await finishRefreshJob(job._id, "failed", "invalid_request", new Date(), job.leaseOwner, undefined, "build: The dataset has no spec.");
      return { ok: false, code: "invalid_request" };
    }
    stage = "build";
    await extendRefreshLease(job._id, job.leaseOwner ?? RUNNER_OWNER);
    const built = await withJobTimeout(runDatasetSpec(access, storedSpecForRefresh(row.spec)));
    if (built.truncated) {
      return failJob(job, "refresh_partial", null, true, "build: The refresh reached the row cap.");
    }
    const outputHash = hashDatasetSchema(built.schema);
    const storedDatasetHash = await latestDatasetHash(job.workspaceId, job.datasetId);
    const schemaChanged = storedDatasetHash
      ? storedDatasetHash !== outputHash
      : hashDatasetSchema(row.schema) !== outputHash && !sameDatasetShape(row.schema, built.schema);
    if (schemaChanged) {
      return failJob(job, "schema_drift", outputHash, true, "schema: The dataset schema hash changed.");
    }
    if (!(await credentialAllowsClaim(job.credentialId))) {
      return failJob(job, "credential_revoked", null, true, "claim: The credential is revoked.");
    }
    await extendRefreshLease(job._id, job.leaseOwner ?? RUNNER_OWNER);
    if (!(await jobLeaseHeld(job._id, job.leaseOwner))) {
      return { ok: false, code: "refresh_timeout" };
    }
    stage = "snapshot";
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
    const finishedAt = new Date();
    const finished = await finishRefreshJob(job._id, "succeeded", null, finishedAt, job.leaseOwner);
    if (!finished) return { ok: false, code: "refresh_timeout" };
    await (await refreshSchedules()).updateOne(
      { workspaceId: job.workspaceId, datasetId: job.datasetId },
      { $set: { lastRefreshAt: finishedAt.toISOString(), updatedAt: finishedAt.toISOString() } },
    );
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
    const timeout = error instanceof Error && error.message === "refresh_timeout";
    const code = timeout ? "refresh_timeout" : "refresh_failed";
    const detail = timeout ? `${stage}: The refresh timed out.` : refreshFailureDetail(stage, error);
    return failJob(job, code, null, !timeout, detail);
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
