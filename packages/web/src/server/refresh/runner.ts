import { randomId } from "../crypto.ts";
import { daysFromNow, datasets, jobTimes, nowIso, refreshHistory, refreshPolicies, refreshSchedules, schemaSnapshots } from "../db.ts";
import { runDatasetSpec, storedSpecForRefresh } from "../services/dataset-build.ts";
import { dataSourceAccessForDataset } from "../services/data-sources.ts";
import { schemaForDataSource } from "../services/query.ts";
import { writeRefreshAuditRecord } from "./audit.ts";
import { refreshFailureDetail, safeRefreshStage, sanitizeRefreshMessage } from "./failure.ts";
import {
  firstUnreadableDatasetSource,
  refreshSourceLookupDetail,
  refreshSourceReadable,
} from "./source-lookup.ts";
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
import { organizationJob, organizationStillActive } from "../tenancy/jobs.ts";

const HISTORY_DAYS = 90;
const RUNNER_OWNER = `runner:${randomId()}`;

async function latestSourceHash(workspaceId: string, sourceId: string): Promise<string | null> {
  const row = await (await schemaSnapshots())
    .find({ workspaceId, subjectKind: "source", sourceId })
    .sort({ createdAt: -1 })
    .limit(1)
    .next();
  return row?.schemaHash ?? null;
}

/** Return true when the rebuilt columns differ from the stored dataset contract. */
function datasetContractChanged(stored: readonly MergeOutputColumn[], built: readonly MergeOutputColumn[]): boolean {
  if (stored.length !== built.length) return true;
  return stored.some((column, index) => {
    const other = built[index];
    return !other || column.name !== other.name || columnTypeFamily(column.type) !== columnTypeFamily(other.type);
  });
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
  errorStage?: string | null;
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
    errorStage: input.errorStage ?? null,
    errorDetail: input.errorDetail ?? null,
    createdAt: new Date().toISOString(),
    expireAt: daysFromNow(HISTORY_DAYS),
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
  stage: string,
): Promise<{ ok: false; code: string }> {
  const safeStage = safeRefreshStage(stage);
  const safeDetail = detail.startsWith(`${safeStage}:`)
    ? `${safeStage}: ${sanitizeRefreshMessage(detail.slice(safeStage.length + 1))}`
    : `${safeStage}: ${sanitizeRefreshMessage(detail)}`;
  const outcome = terminal
    ? (await finishRefreshJob(job._id, "failed", code, new Date(), job.leaseOwner, undefined, safeDetail, safeStage) ? "failed" : "lost")
    : await retryOrFailRefreshJob(job, code, new Date(), Math.random, safeDetail, safeStage);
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
      errorStage: safeStage,
      errorDetail: safeDetail,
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
    detail: safeDetail,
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
  const access = await dataSourceAccessForDataset({ workspaceId: row.workspaceId, createdBy: row.createdBy });
  if (!access) {
    return failJob(job, "not_found", null, true, "schema: The dataset owner cannot use this workspace.", "schema");
  }
  const stopHeartbeat = startLeaseHeartbeat(job);
  let stage = "schema";
  try {
    await extendRefreshLease(job._id, job.leaseOwner ?? RUNNER_OWNER);
    for (const source of row.sources) {
      if (!(await refreshSourceReadable(access, source.dataSourceId))) {
        const detail = await refreshSourceLookupDetail({
          access,
          createdBy: row.createdBy,
          sourceId: source.dataSourceId,
          field: "sources dataSourceId",
        });
        return failJob(job, "refresh_failed", null, true, `schema: ${detail}`, "schema");
      }
      const schema = await withJobTimeout(schemaForDataSource(access, source.dataSourceId));
      const currentHash = hashAdapterSchema(schema).hash;
      const previousHash = await latestSourceHash(job.workspaceId, source.dataSourceId);
      if (!previousHash) {
        await recordSourceSchema(job.workspaceId, source.dataSourceId, schema);
      } else if (previousHash !== currentHash) {
        return failJob(job, "schema_drift", currentHash, true, "schema: The source schema hash changed.", "schema");
      }
    }
    if (!row.spec) {
      await finishRefreshJob(
        job._id,
        "failed",
        "invalid_request",
        new Date(),
        job.leaseOwner,
        undefined,
        "build: The dataset has no spec.",
        "build",
      );
      return { ok: false, code: "invalid_request" };
    }
    stage = "build";
    await extendRefreshLease(job._id, job.leaseOwner ?? RUNNER_OWNER);
    const unread = await firstUnreadableDatasetSource(access, { spec: row.spec });
    if (unread) {
      const detail = await refreshSourceLookupDetail({
        access,
        createdBy: row.createdBy,
        sourceId: unread.id,
        field: unread.field,
      });
      return failJob(job, "refresh_failed", null, true, `build: ${detail}`, "build");
    }
    const built = await withJobTimeout(runDatasetSpec(access, storedSpecForRefresh(row.spec)));
    if (built.truncated) {
      return failJob(job, "refresh_partial", null, true, "build: The refresh reached the row cap.", "build");
    }
    const outputHash = hashDatasetSchema(built.schema);
    if (datasetContractChanged(row.schema, built.schema)) {
      return failJob(job, "schema_drift", outputHash, true, "schema: The dataset schema changed.", "schema");
    }
    if (!(await credentialAllowsClaim(job.credentialId))) {
      return failJob(job, "credential_revoked", null, true, "claim: The credential is revoked.", "claim");
    }
    await extendRefreshLease(job._id, job.leaseOwner ?? RUNNER_OWNER);
    if (!(await jobLeaseHeld(job._id, job.leaseOwner))) {
      return { ok: false, code: "refresh_timeout" };
    }
    if (!(await organizationStillActive())) {
      return failJob(job, "refresh_disabled", null, false, "snapshot: The organization is not active.", "snapshot");
    }
    stage = "snapshot";
    const written = await writeDatasetSnapshot({
      workspaceId: job.workspaceId,
      datasetId: job.datasetId,
      rows: built.rows,
      schema: row.schema,
      truncated: built.truncated,
    });
    await recordDatasetSchema(job.workspaceId, job.datasetId, row.schema);
    await (await refreshPolicies()).updateOne(
      { workspaceId: job.workspaceId, datasetId: job.datasetId },
      { $set: { currentSnapshotId: written.snapshotId, schemaHash: hashDatasetSchema(row.schema), updatedAt: new Date().toISOString() } },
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
      schemaHash: hashDatasetSchema(row.schema),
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
    let detail = timeout ? `${stage}: The refresh timed out.` : refreshFailureDetail(stage, error);
    if (!timeout && error instanceof Error && /data source not found/i.test(error.message)) {
      const unread = await firstUnreadableDatasetSource(access, row);
      if (unread) {
        const lookup = await refreshSourceLookupDetail({
          access,
          createdBy: row.createdBy,
          sourceId: unread.id,
          field: unread.field,
        });
        detail = `${safeRefreshStage(stage)}: ${lookup}`;
      }
    }
    return failJob(job, code, null, !timeout, detail, stage);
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
  // One job for each turn, so that an organization with many jobs does not delay the others.
  const due = async () => (await jobTimes(nowIso())).keys();
  const drain = organizationJob("refresh job runner", due, async () => (await drainRefreshJobs(undefined, 1)) > 0);
  jobTimer = setInterval(() => {
    void drain().catch((error: unknown) => {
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
