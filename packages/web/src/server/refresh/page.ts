import {
  agentCredentials,
  apiTokens,
  refreshHistory,
  refreshJobsV2,
  refreshSchedules,
  schemaSnapshots,
  type RefreshJobDoc,
} from "../db.ts";
import { listDashboards } from "../services/dashboards.ts";
import { dataSourceAccess, listDataSources } from "../services/data-sources.ts";
import { datasetViewer, listVisibleWorkspaceDatasets } from "../services/datasets.ts";
import type { WorkspaceAuthContext } from "../http.ts";
import { getRefreshAudit } from "./actions.ts";
import { listDependencyEdges, rebuildDependencyEdges } from "./edges.ts";
import { refreshActor, refreshToolGate } from "./permissions.ts";
import { autoRefreshOf } from "./policies.ts";
import { refreshExecutionAllowed } from "./switch.ts";
import type { RefreshFailure } from "./tools.ts";

const CREDENTIAL_CAP = 100;
const FAILURE_CAP = 200;

export interface RefreshPageCredential {
  id: string;
  name: string;
  kind: "token" | "oauth" | "agent";
  role: "data_analyst" | "data_management";
  lastUsedAt: string | null;
  expiresAt: string | null;
  revokedAt: string | null;
  state: "active" | "revoked" | "expired";
}

export interface RefreshPageFailure {
  code: string;
  createdAt: string;
  jobId: string | null;
}

export interface RefreshPageJob {
  id: string;
  status: string;
  trigger: string;
  errorCode: string | null;
  errorStage: string | null;
  errorDetail: string | null;
}

export interface RefreshPageSchema {
  schemaHash: string | null;
  previousHash: string | null;
  changed: boolean;
}

export interface RefreshPageNamedId {
  id: string;
  name: string;
}

export interface RefreshPageDependents {
  datasets: RefreshPageNamedId[];
  charts: RefreshPageNamedId[];
  dashboards: RefreshPageNamedId[];
}

function credentialState(
  revokedAt: string | null,
  expiresAt: string | null,
  now: number,
): RefreshPageCredential["state"] {
  if (revokedAt) return "revoked";
  if (expiresAt && Date.parse(expiresAt) <= now) return "expired";
  return "active";
}

async function latestHashes(
  workspaceId: string,
  subjectKind: "source" | "dataset",
  subjectId: string,
): Promise<RefreshPageSchema> {
  const filter =
    subjectKind === "source"
      ? { workspaceId, subjectKind, sourceId: subjectId }
      : { workspaceId, subjectKind, datasetId: subjectId };
  const rows = await (await schemaSnapshots()).find(filter).sort({ createdAt: -1 }).limit(2).toArray();
  const schemaHash = rows[0]?.schemaHash ?? null;
  const previousHash = rows[1]?.schemaHash ?? null;
  return {
    schemaHash,
    previousHash,
    changed: Boolean(schemaHash && previousHash && schemaHash !== previousHash),
  };
}

function named(ids: Iterable<string>, names: Map<string, string>): RefreshPageNamedId[] {
  return [...ids].flatMap((id) => {
    const name = names.get(id);
    return name ? [{ id, name }] : [];
  });
}

function dependentsOf(
  edges: Array<{ fromKind: string; fromId: string; toKind: string; toId: string }>,
  kind: "source" | "dataset",
  id: string,
  names: { datasets: Map<string, string>; charts: Map<string, string>; dashboards: Map<string, string> },
): RefreshPageDependents {
  const datasets = new Set<string>();
  const charts = new Set<string>();
  const dashboards = new Set<string>();
  const seen = new Set<string>();
  const visit = (fromKind: string, fromId: string) => {
    const key = `${fromKind}:${fromId}`;
    if (seen.has(key)) return;
    seen.add(key);
    for (const edge of edges) {
      if (edge.fromKind === fromKind && edge.fromId === fromId) {
        if (edge.toKind === "dataset") datasets.add(edge.toId);
        if (edge.toKind === "chart") charts.add(edge.toId);
        if (edge.toKind === "dashboard") dashboards.add(edge.toId);
        if (edge.toKind === "dataset" || edge.toKind === "chart") visit(edge.toKind, edge.toId);
      }
      if (edge.toKind === fromKind && edge.toId === fromId) {
        if (edge.fromKind === "chart") charts.add(edge.fromId);
        if (edge.fromKind === "dataset" && kind === "source") datasets.add(edge.fromId);
        if (edge.fromKind === "chart" || edge.fromKind === "dataset") visit(edge.fromKind, edge.fromId);
      }
    }
  };
  visit(kind, id);
  return {
    datasets: named(datasets, names.datasets),
    charts: named(charts, names.charts),
    dashboards: named(dashboards, names.dashboards),
  };
}

async function listPageCredentials(auth: WorkspaceAuthContext): Promise<RefreshPageCredential[]> {
  const now = Date.now();
  const projection = {
    _id: 1,
    name: 1,
    role: 1,
    refreshRole: 1,
    kind: 1,
    lastUsedAt: 1,
    expiresAt: 1,
    revokedAt: 1,
  } as const;
  const agents = await (await agentCredentials())
    .find({ userId: auth.user.id, workspaceId: auth.workspace.id }, { projection })
    .sort({ createdAt: -1 })
    .limit(CREDENTIAL_CAP)
    .toArray();
  const tokens = await (await apiTokens())
    .find({ userId: auth.user.id, workspaceId: auth.workspace.id, scopes: "mcp" }, { projection })
    .sort({ createdAt: -1 })
    .limit(CREDENTIAL_CAP)
    .toArray();
  return [
    ...agents.map((row) => ({
      id: row._id,
      name: row.name,
      kind: "agent" as const,
      role: row.role,
      lastUsedAt: row.lastUsedAt,
      expiresAt: row.expiresAt,
      revokedAt: row.revokedAt,
      state: credentialState(row.revokedAt, row.expiresAt, now),
    })),
    ...tokens.map((row) => ({
      id: row._id,
      name: row.name,
      kind: (row.kind === "oauth" ? "oauth" : "token") as "oauth" | "token",
      role: row.refreshRole === "data_management" ? ("data_management" as const) : ("data_analyst" as const),
      lastUsedAt: row.lastUsedAt,
      expiresAt: row.expiresAt,
      revokedAt: row.revokedAt,
      state: credentialState(row.revokedAt, row.expiresAt, now),
    })),
  ];
}

async function latestJobs(workspaceId: string, field: "datasetId" | "sourceId"): Promise<Map<string, RefreshJobDoc>> {
  const rows = await (await refreshJobsV2())
    .aggregate<{ _id: string; doc: RefreshJobDoc }>([
      { $match: { workspaceId, [field]: { $type: "string" } } },
      { $sort: { createdAt: -1 } },
      { $group: { _id: `$${field}`, doc: { $first: "$$ROOT" } } },
    ])
    .toArray();
  return new Map(rows.map((row) => [row._id, row.doc]));
}

async function latestSucceededAt(workspaceId: string, field: "datasetId" | "sourceId"): Promise<Map<string, string>> {
  const rows = await (await refreshJobsV2())
    .aggregate<{ _id: string; finishedAt: string | null }>([
      { $match: { workspaceId, status: "succeeded", [field]: { $type: "string" } } },
      { $sort: { finishedAt: -1, createdAt: -1 } },
      { $group: { _id: `$${field}`, finishedAt: { $first: "$finishedAt" } } },
    ])
    .toArray();
  return new Map(rows.flatMap((row) => (row.finishedAt ? [[row._id, row.finishedAt]] : [])));
}

function jobView(row: RefreshJobDoc | undefined): RefreshPageJob | null {
  return row
    ? {
        id: row._id,
        status: row.status,
        trigger: row.trigger,
        errorCode: row.errorCode ?? null,
        errorStage: row.errorStage ?? null,
        errorDetail: row.errorDetail ?? null,
      }
    : null;
}

/** One read model for the Refresh page. The call uses the caller workspace. */
export async function getRefreshPage(
  auth: WorkspaceAuthContext,
  input: { auditPage?: number; auditPageSize?: number } = {},
) {
  const denied = await refreshToolGate(auth, "get_refresh_status");
  if (denied) return denied;
  await rebuildDependencyEdges(datasetViewer(auth));
  const actor = refreshActor(auth);
  const canWrite = actor.scopes.includes("write") && actor.canEdit && actor.refreshRole === "data_management";
  const sources = await listDataSources(dataSourceAccess(auth));
  const datasets = await listVisibleWorkspaceDatasets(datasetViewer(auth));
  const dashboards = await listDashboards(auth.workspace.id);
  const edges = await listDependencyEdges(auth.workspace.id);
  const names = {
    datasets: new Map(datasets.map((row) => [row._id, row.name])),
    charts: new Map(dashboards.flatMap((board) => board.widgets.map((widget) => [widget.id, widget.title]))),
    dashboards: new Map(dashboards.map((board) => [board.id, board.name])),
  };
  const schedules = await (await refreshSchedules())
    .find({ workspaceId: auth.workspace.id, datasetId: { $in: datasets.map((row) => row._id) } })
    .toArray();
  const scheduleByDataset = new Map(schedules.map((row) => [row.datasetId, row]));
  const datasetJobs = await latestJobs(auth.workspace.id, "datasetId");
  const sourceJobs = await latestJobs(auth.workspace.id, "sourceId");
  const datasetSuccess = await latestSucceededAt(auth.workspace.id, "datasetId");
  const sourceSuccess = await latestSucceededAt(auth.workspace.id, "sourceId");
  const failedJobs = await (await refreshJobsV2())
    .find({ workspaceId: auth.workspace.id, status: "failed" })
    .sort({ createdAt: -1 })
    .limit(FAILURE_CAP)
    .toArray();
  const history = await (await refreshHistory())
    .find({ workspaceId: auth.workspace.id, status: "failed" })
    .sort({ createdAt: -1 })
    .limit(FAILURE_CAP)
    .toArray();
  const failedById = new Map(failedJobs.map((job) => [job._id, job]));
  const audit = await getRefreshAudit(auth, {
    page: input.auditPage ?? 1,
    pageSize: input.auditPageSize ?? 20,
  });
  if (!audit.ok) return audit as RefreshFailure;

  const failuresForDataset = (datasetId: string): RefreshPageFailure[] =>
    history
      .filter((row) => row.datasetId === datasetId)
      .slice(0, 5)
      .map((row) => ({
        code: failedById.get(row.jobId)?.errorCode ?? "refresh_failed",
        createdAt: row.createdAt,
        jobId: row.jobId,
      }));

  return {
    ok: true as const,
    executionAllowed: await refreshExecutionAllowed(),
    canWrite,
    workspaceRole: auth.workspace.role,
    credentials: await listPageCredentials(auth),
    sources: await Promise.all(
      sources.map(async (source) => ({
        id: source.id,
        name: source.name,
        kind: source.kind,
        canEdit: canWrite,
        schema: await latestHashes(auth.workspace.id, "source", source.id),
        dependents: dependentsOf(edges, "source", source.id, names),
        job: jobView(sourceJobs.get(source.id)),
        lastRefreshAt: sourceSuccess.get(source.id) ?? null,
        recentFailures: failedJobs
          .filter((job) => job.sourceId === source.id)
          .slice(0, 5)
          .map((job) => ({
            code: job.errorCode ?? "refresh_failed",
            createdAt: job.updatedAt,
            jobId: job._id,
          })),
      })),
    ),
    datasets: await Promise.all(
      datasets.map(async (dataset) => {
        const schedule = scheduleByDataset.get(dataset._id) ?? null;
        const canEdit = canWrite && (dataset.createdBy === auth.user.id || auth.workspace.canManage);
        return {
          id: dataset._id,
          name: dataset.name,
          createdBy: dataset.createdBy,
          canEdit,
          autoRefreshOnSourceUpdate: autoRefreshOf(dataset),
          schedule: schedule
            ? {
                kind: schedule.kind ?? "custom",
                timezone: schedule.timezone,
                cron: schedule.cron || null,
                enabled: schedule.enabled,
                intervalMinutes: schedule.intervalMinutes ?? null,
                nextRunAt: schedule.nextRunAt || null,
                lastRunAt: schedule.lastRunAt,
              }
            : null,
          lastRefreshAt: schedule?.lastRefreshAt ?? datasetSuccess.get(dataset._id) ?? null,
          nextRefreshAt: schedule?.enabled ? schedule.nextRunAt || null : null,
          job: jobView(datasetJobs.get(dataset._id)),
          schema: await latestHashes(auth.workspace.id, "dataset", dataset._id),
          dependents: dependentsOf(edges, "dataset", dataset._id, names),
          recentFailures: failuresForDataset(dataset._id),
        };
      }),
    ),
    audit: {
      rows: audit.audit,
      page: audit.page,
      pageSize: audit.pageSize,
      total: audit.total,
    },
  };
}
