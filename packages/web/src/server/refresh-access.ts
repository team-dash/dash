import {
  isMergePlan,
  type ApiTokenScope,
  type MergeFanOutGuard,
  type MergePlan,
  type MergeSpec,
} from "@dash/core";
import { findUserById, isActiveAccount } from "./auth.ts";
import {
  apiTokens,
  datasets,
  nowIso,
  refreshJobs,
  type DatasetDoc,
  type DatasetRefreshDoc,
  type RefreshJobDoc,
} from "./db.ts";
import { canAdmit, REFRESH_DISABLED, REFRESH_PAUSED } from "./refresh-control.ts";
import { getDataSource, type DataSourceAccess } from "./services/data-sources.ts";
import {
  audienceRevisionOf,
  buildRefreshRecord,
  type DatasetViewer,
  getVisibleDatasetDoc,
} from "./services/datasets.ts";
import { getWorkspace, WorkspaceError } from "./services/workspaces.ts";

/**
 * Authorize a refresh, a status read, or a cancel.
 * This module does not run a refresh. After the checks pass, the kill switches still decide.
 */

export const DATASET_NOT_FOUND = "Dataset not found";
export const JOB_NOT_FOUND = "Refresh job not found";

export class RefreshAccessError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.name = "RefreshAccessError";
    this.status = status;
    this.code = code;
  }
}

export interface RefreshCaller {
  userId: string;
  workspaceId: string;
  canEdit: boolean;
  canManage: boolean;
  via: "session" | "token";
  scopes: readonly ApiTokenScope[];
  channel: "rest" | "mcp";
  tokenId?: string;
  access: DataSourceAccess;
}

export type RefreshAction = "refresh" | "status" | "cancel" | "approve";

export interface RefreshStatusView {
  datasetId: string;
  mode: "approved" | "static";
  pause: DatasetRefreshDoc["pause"];
  publicationActive: boolean;
  job: null | { id: string; status: RefreshJobDoc["status"] };
}

function viewerOf(caller: RefreshCaller): DatasetViewer {
  return {
    userId: caller.userId,
    workspaceId: caller.workspaceId,
    canEdit: caller.canEdit,
    canManage: caller.canManage,
  };
}

function notFound(kind: "dataset" | "job"): RefreshAccessError {
  return kind === "job"
    ? new RefreshAccessError(404, "not_found", JOB_NOT_FOUND)
    : new RefreshAccessError(404, "not_found", DATASET_NOT_FOUND);
}

function forbidden(message: string, code = "forbidden"): RefreshAccessError {
  return new RefreshAccessError(403, code, message);
}

/** REST needs write. MCP needs mcp and write. The two channels stay separate. */
export function assertRefreshScopes(caller: RefreshCaller): void {
  if (caller.channel === "mcp") {
    if (!caller.scopes.includes("mcp") || !caller.scopes.includes("write")) {
      throw forbidden("Missing scope: write", "refresh_scope");
    }
    return;
  }
  if (!caller.scopes.includes("write")) {
    throw forbidden("Missing scope: write", "refresh_scope");
  }
}

async function recheckGrant(caller: RefreshCaller): Promise<void> {
  const user = await findUserById(caller.userId);
  if (!user || !isActiveAccount(user)) throw notFound("dataset");
  try {
    await getWorkspace(
      { id: user._id, email: user.email, name: user.name, role: user.role, createdAt: user.createdAt },
      caller.workspaceId,
    );
  } catch (cause) {
    if (cause instanceof WorkspaceError) throw notFound("dataset");
    throw cause;
  }
  if (caller.via === "token") {
    if (!caller.tokenId) throw new RefreshAccessError(401, "unauthenticated", "Authentication required");
    const token = await (await apiTokens()).findOne({ _id: caller.tokenId, userId: caller.userId });
    if (!token || token.revokedAt) throw new RefreshAccessError(401, "unauthenticated", "Authentication required");
    if (token.expiresAt && Date.parse(token.expiresAt) <= Date.now()) {
      throw new RefreshAccessError(401, "unauthenticated", "Authentication required");
    }
    if (token.accessTokenExpiresAt && Date.parse(token.accessTokenExpiresAt) <= Date.now()) {
      throw new RefreshAccessError(401, "unauthenticated", "Authentication required");
    }
  }
}

function canManageRefresh(row: DatasetDoc, caller: RefreshCaller): boolean {
  if (row.workspaceId !== caller.workspaceId || !caller.canEdit) return false;
  return row.createdBy === caller.userId || caller.canManage;
}

function refreshOf(row: DatasetDoc): DatasetRefreshDoc {
  if (row.refresh) return row.refresh;
  return {
    mode: "static",
    recipe: row.spec,
    schema: row.schema,
    guardPolicy: guardOf(row.spec),
    sourceRevisions: [],
    ownerWorkspaceId: row.workspaceId,
    approvingUserId: null,
    approvingTokenId: null,
    audienceRevision: audienceRevisionOf(row),
    approvedAt: null,
    pause: "static",
    sensitive: false,
    publicationActive: false,
  };
}

function guardOf(spec: MergeSpec | MergePlan | null): MergeFanOutGuard | null {
  if (!spec) return null;
  if (!isMergePlan(spec)) return spec.guard ?? null;
  for (const step of spec.steps) {
    if (step.op === "join" && step.guard) return step.guard;
  }
  return null;
}

async function sourceChanged(caller: RefreshCaller, refresh: DatasetRefreshDoc): Promise<boolean> {
  if (refresh.sourceRevisions.length === 0 && refresh.recipe) return true;
  for (const recorded of refresh.sourceRevisions) {
    const source = await getDataSource(caller.access, recorded.dataSourceId);
    if (!source) return true;
    if (source.updatedAt !== recorded.revision) return true;
  }
  return false;
}

async function grantRevoked(refresh: DatasetRefreshDoc): Promise<boolean> {
  if (!refresh.approvingUserId) return false;
  const user = await findUserById(refresh.approvingUserId);
  if (!user || !isActiveAccount(user)) return true;
  if (!refresh.approvingTokenId) return false;
  const token = await (await apiTokens()).findOne({ _id: refresh.approvingTokenId });
  return !token || Boolean(token.revokedAt);
}

async function persistPause(row: DatasetDoc, pause: NonNullable<DatasetRefreshDoc["pause"]>): Promise<void> {
  const refresh = { ...refreshOf(row), pause, publicationActive: false };
  await (await datasets()).updateOne({ _id: row._id, workspaceId: row.workspaceId }, { $set: { refresh } });
}

async function loadAuthorizedDataset(caller: RefreshCaller, datasetId: string): Promise<DatasetDoc> {
  assertRefreshScopes(caller);
  if (!caller.canEdit) throw forbidden("Editor access required");
  await recheckGrant(caller);
  const row = await getVisibleDatasetDoc(viewerOf(caller), datasetId);
  if (!row) throw notFound("dataset");
  if (row.workspaceId !== caller.workspaceId) throw notFound("dataset");
  if (!canManageRefresh(row, caller)) throw forbidden("Only the creator or a workspace manager can refresh this dataset.");
  return row;
}

async function evaluateRecipe(caller: RefreshCaller, row: DatasetDoc, action: RefreshAction): Promise<DatasetRefreshDoc> {
  const refresh = refreshOf(row);
  if (refresh.sensitive) {
    await persistPause(row, "sensitive");
    throw forbidden("This dataset cannot refresh.", "refresh_sensitive");
  }
  if (await grantRevoked(refresh)) {
    await persistPause(row, "grant");
    throw forbidden("The approval grant is not valid.", "refresh_reapproval_required");
  }
  if (refresh.mode !== "approved" || refresh.pause === "static") {
    throw forbidden("Preview the dataset and approve the recipe.", "refresh_approval_required");
  }
  if (audienceRevisionOf(row) !== refresh.audienceRevision || refresh.pause === "audience_change") {
    await persistPause(row, "audience_change");
    throw forbidden("Approve the recipe after the audience change.", "refresh_reapproval_required");
  }
  if ((await sourceChanged(caller, refresh)) || refresh.pause === "source_change") {
    await persistPause(row, "source_change");
    throw forbidden("Approve the recipe after the source change.", "refresh_reapproval_required");
  }
  for (const recorded of refresh.sourceRevisions) {
    if (!(await getDataSource(caller.access, recorded.dataSourceId))) throw notFound("dataset");
  }
  if (action === "approve") return refresh;
  return refresh;
}

async function applyKillSwitch(datasetId: string): Promise<void> {
  const decision = await canAdmit(datasetId);
  if (!decision.ok) {
    throw new RefreshAccessError(403, decision.code, decision.code === REFRESH_PAUSED ? "Refresh is paused." : "Refresh is off.");
  }
}

/**
 * Recheck grant, user, workspace, source, and audience before a read or a publication.
 * Publication stays off in this change. The check is ready for a later ticket.
 */
export async function recheckRefreshAccess(caller: RefreshCaller, datasetId: string): Promise<DatasetDoc> {
  const row = await loadAuthorizedDataset(caller, datasetId);
  await evaluateRecipe(caller, row, "status");
  return row;
}

export async function authorizeRefresh(caller: RefreshCaller, datasetId: string): Promise<RefreshAccessError | { ok: true }> {
  const row = await loadAuthorizedDataset(caller, datasetId);
  await evaluateRecipe(caller, row, "refresh");
  await applyKillSwitch(datasetId);
  return { ok: true };
}

async function statusView(caller: RefreshCaller, row: DatasetDoc, job: RefreshJobDoc | null): Promise<RefreshStatusView> {
  let refresh = refreshOf(row);
  if (refresh.sensitive) {
    await persistPause(row, "sensitive");
    refresh = { ...refresh, pause: "sensitive", publicationActive: false };
  } else if (await grantRevoked(refresh)) {
    await persistPause(row, "grant");
    refresh = { ...refresh, pause: "grant", publicationActive: false };
  } else if (refresh.mode === "approved") {
    if (audienceRevisionOf(row) !== refresh.audienceRevision) {
      await persistPause(row, "audience_change");
      refresh = { ...refresh, pause: "audience_change", publicationActive: false };
    } else if (await sourceChanged(caller, refresh)) {
      await persistPause(row, "source_change");
      refresh = { ...refresh, pause: "source_change", publicationActive: false };
    }
  }
  for (const recorded of refresh.sourceRevisions) {
    if (!(await getDataSource(caller.access, recorded.dataSourceId))) throw notFound("dataset");
  }
  return {
    datasetId: row._id,
    mode: refresh.mode,
    pause: refresh.pause,
    publicationActive: refresh.publicationActive,
    job: job ? { id: job._id, status: job.status } : null,
  };
}

export async function readRefreshStatus(
  caller: RefreshCaller,
  input: { datasetId?: string; jobId?: string },
): Promise<RefreshStatusView> {
  if (input.jobId) {
    const job = await (await refreshJobs()).findOne({ _id: input.jobId });
    if (!job) throw notFound("job");
    try {
      const row = await loadAuthorizedDataset(caller, job.datasetId);
      return statusView(caller, row, job);
    } catch (cause) {
      if (cause instanceof RefreshAccessError && cause.status === 404) throw notFound("job");
      throw cause;
    }
  }
  if (!input.datasetId) throw new RefreshAccessError(400, "invalid_body", "Give a dataset id or a job id.");
  const row = await loadAuthorizedDataset(caller, input.datasetId);
  const job = await (await refreshJobs()).find({ datasetId: row._id, workspaceId: row.workspaceId }).sort({ createdAt: -1 }).limit(1).next();
  return statusView(caller, row, job);
}

export async function cancelRefresh(
  caller: RefreshCaller,
  input: { datasetId?: string; jobId?: string },
): Promise<{ datasetId: string; jobId: string; status: "cancelled" }> {
  let job: RefreshJobDoc | null = null;
  if (input.jobId) {
    job = await (await refreshJobs()).findOne({ _id: input.jobId });
    if (!job) throw notFound("job");
    try {
      await loadAuthorizedDataset(caller, job.datasetId);
    } catch (cause) {
      if (cause instanceof RefreshAccessError && (cause.status === 404 || cause.status === 403)) throw notFound("job");
      throw cause;
    }
  } else if (input.datasetId) {
    await loadAuthorizedDataset(caller, input.datasetId);
    job = await (await refreshJobs()).find({ datasetId: input.datasetId, workspaceId: caller.workspaceId }).sort({ createdAt: -1 }).limit(1).next();
    if (!job) throw notFound("job");
  } else {
    throw new RefreshAccessError(400, "invalid_body", "Give a dataset id or a job id.");
  }
  await (await refreshJobs()).updateOne({ _id: job._id }, { $set: { status: "cancelled", updatedAt: nowIso() } });
  await (await datasets()).updateOne(
    { _id: job.datasetId },
    { $set: { "refresh.publicationActive": false } },
  );
  return { datasetId: job.datasetId, jobId: job._id, status: "cancelled" };
}

export async function approveRefreshRecipe(
  caller: RefreshCaller,
  datasetId: string,
  confirmed: boolean,
): Promise<DatasetRefreshDoc> {
  if (confirmed !== true) {
    throw new RefreshAccessError(400, "confirmation_required", "Set confirmed to true after the preview.");
  }
  const row = await loadAuthorizedDataset(caller, datasetId);
  if (!row.spec) throw new RefreshAccessError(400, "invalid_spec", "The dataset has no recipe to approve.");
  const refresh = await buildRefreshRecord({
    workspaceId: row.workspaceId,
    spec: row.spec,
    schema: row.schema,
    access: caller.access,
    approval: { userId: caller.userId, tokenId: caller.tokenId ?? null },
  });
  const next = { ...refresh, audienceRevision: audienceRevisionOf(row), sensitive: row.refresh?.sensitive === true };
  if (next.sensitive) {
    next.pause = "sensitive";
    next.mode = "static";
    next.approvingUserId = null;
    next.approvedAt = null;
  }
  await (await datasets()).updateOne({ _id: row._id, workspaceId: row.workspaceId }, { $set: { refresh: next } });
  return next;
}

/** Request a refresh. Authorization runs first. The kill switches still block the work. */
export async function requestRefresh(caller: RefreshCaller, datasetId: string): Promise<void> {
  await authorizeRefresh(caller, datasetId);
}

export function refreshCallerFromAuth(input: {
  userId: string;
  workspaceId: string;
  role: string;
  canManage: boolean;
  via: "session" | "token";
  scopes: readonly ApiTokenScope[];
  channel: "rest" | "mcp";
  tokenId?: string;
  access: DataSourceAccess;
}): RefreshCaller {
  return {
    userId: input.userId,
    workspaceId: input.workspaceId,
    canEdit: input.role !== "viewer",
    canManage: input.canManage,
    via: input.via,
    scopes: input.scopes,
    channel: input.channel,
    tokenId: input.tokenId,
    access: input.access,
  };
}

export { REFRESH_DISABLED, REFRESH_PAUSED };
