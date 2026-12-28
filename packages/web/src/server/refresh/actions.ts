import { randomId } from "../crypto.ts";
import {
  datasets,
  nowIso,
  refreshAudit,
  refreshHistory,
  refreshJobsV2,
  refreshSchedules,
} from "../db.ts";
import { getDataSource } from "../services/data-sources.ts";
import { datasetViewer, getDataset, listVisibleWorkspaceDatasets } from "../services/datasets.ts";
import { listDashboards } from "../services/dashboards.ts";
import { listDataSources } from "../services/data-sources.ts";
import type { WorkspaceAuthContext } from "../http.ts";
import { onSourceDataChange, requestDatasetRefresh } from "./admit.ts";
import { writeRefreshAudit } from "./audit.ts";
import { DEMO_REFRESH_AUDIT_ACTION, DEMO_REFRESH_AUDIT_WORKSPACE } from "./demo-execution.ts";
import { refreshExecutionAllowed } from "./switch.ts";
import { listDependencyEdges } from "./edges.ts";
import { autoRefreshOf, getRefreshPolicies } from "./policies.ts";
import { refreshActor, refreshSettingsWriteGate, refreshToolGate } from "./permissions.ts";
import { isIanaTimeZone } from "./schedule.ts";
import { nextIntervalRun, nextScheduleRun, parseScheduleSpec } from "./schedule-math.ts";
import type { RefreshFailure, RefreshSuccess } from "./tools.ts";
import { refreshViewer } from "./tools.ts";

const NOT_FOUND: RefreshFailure = {
  ok: false,
  code: "not_found",
  message: "The id is missing or not available in this workspace.",
};

function publicAuditRow(row: {
  _id: string;
  workspaceId: string;
  actorUserId: string;
  credentialId: string | null;
  action: string;
  targetKind: string;
  targetId: string;
  result: string;
  code: string | null;
  detail?: string | null;
  createdAt: string;
}) {
  if (
    row._id === DEMO_REFRESH_AUDIT_ACTION &&
    row.workspaceId === DEMO_REFRESH_AUDIT_WORKSPACE &&
    row.actorUserId === "system" &&
    row.action === DEMO_REFRESH_AUDIT_ACTION
  ) {
    return {
      id: DEMO_REFRESH_AUDIT_ACTION,
      actorUserId: "system",
      credentialId: null,
      action: DEMO_REFRESH_AUDIT_ACTION,
      targetKind: "settings",
      targetId: "refresh_execution",
      result: "ok",
      code: null,
      detail: null,
      createdAt: row.createdAt,
    };
  }
  return {
    id: row._id,
    actorUserId: row.actorUserId,
    credentialId: row.credentialId,
    action: row.action,
    targetKind: row.targetKind,
    targetId: row.targetId,
    result: row.result,
    code: row.code,
    detail: row.detail ?? null,
    createdAt: row.createdAt,
  };
}

async function gated<T>(
  auth: WorkspaceAuthContext,
  tool: string,
  run: () => Promise<RefreshSuccess<T> | RefreshFailure>,
): Promise<RefreshSuccess<T> | RefreshFailure> {
  const denied = await refreshToolGate(auth, tool);
  if (denied) return denied;
  return run();
}

export async function listRefreshDataSources(auth: WorkspaceAuthContext) {
  return gated(auth, "list_data_sources", async () => {
    const sources = await listDataSources(refreshViewer(auth).access);
    return { ok: true as const, sources };
  });
}

export async function listRefreshDatasets(auth: WorkspaceAuthContext) {
  return gated(auth, "list_datasets", async () => {
    const datasetsForCaller = await listVisibleWorkspaceDatasets(datasetViewer(auth));
    return {
      ok: true as const,
      datasets: datasetsForCaller.map((dataset) => ({
        id: dataset._id,
        workspaceId: dataset.workspaceId,
        name: dataset.name,
        autoRefreshOnSourceUpdate: autoRefreshOf(dataset),
        rowCount: dataset.rowCount,
      })),
    };
  });
}

export async function listRefreshCharts(auth: WorkspaceAuthContext) {
  return gated(auth, "list_charts", async () => {
    const boards = await listDashboards(auth.workspace.id);
    const charts = boards.flatMap((board) =>
      board.widgets.map((widget) => ({
        id: widget.id,
        dashboardId: board.id,
        title: widget.title,
        type: widget.type,
        live: !widget.snapshot,
      })),
    );
    return { ok: true as const, charts };
  });
}

export async function getRefreshStatus(auth: WorkspaceAuthContext, datasetId: string) {
  return gated(auth, "get_refresh_status", async () => {
    const policies = await getRefreshPolicies(auth, { datasetId });
    if (!policies.ok) return policies;
    const schedule = await (await refreshSchedules()).findOne({ workspaceId: auth.workspace.id, datasetId });
    const job = await (await refreshJobsV2()).find({ workspaceId: auth.workspace.id, datasetId }).sort({ createdAt: -1 }).limit(1).next();
    return {
      ok: true as const,
      policy: policies.policies[0] ?? null,
      schedule: schedule
        ? {
            timezone: schedule.timezone,
            cron: schedule.cron,
            enabled: schedule.enabled,
            nextRunAt: schedule.nextRunAt,
            lastRunAt: schedule.lastRunAt,
            lastRefreshAt: schedule.lastRefreshAt ?? null,
          }
        : null,
      job: job
        ? {
            id: job._id,
            status: job.status,
            trigger: job.trigger,
            kind: job.kind,
            errorCode: job.errorCode ?? null,
            errorStage: job.errorStage ?? null,
            errorDetail: job.errorDetail ?? null,
          }
        : null,
    };
  });
}

export async function getRefreshHistory(auth: WorkspaceAuthContext, datasetId?: string) {
  return gated(auth, "get_refresh_history", async () => {
    if (datasetId) {
      const dataset = await getDataset(datasetViewer(auth), datasetId);
      if (!dataset || dataset.workspaceId !== auth.workspace.id) return NOT_FOUND;
    }
    const filter: Record<string, string> = { workspaceId: auth.workspace.id };
    if (datasetId) filter.datasetId = datasetId;
    const rows = await (await refreshHistory()).find(filter).sort({ createdAt: -1 }).limit(100).toArray();
    return {
      ok: true as const,
      history: rows.map((row) => ({
        id: row._id,
        datasetId: row.datasetId,
        jobId: row.jobId,
        status: row.status,
        snapshotId: row.snapshotId,
        rowCount: row.rowCount,
        errorStage: row.errorStage ?? null,
        errorDetail: row.errorDetail ?? null,
        createdAt: row.createdAt,
      })),
    };
  });
}

export async function getRefreshAudit(
  auth: WorkspaceAuthContext,
  input: { datasetId?: string; page?: number; pageSize?: number } = {},
) {
  return gated(auth, "get_refresh_audit", async () => {
    const datasetId = input.datasetId?.trim();
    if (datasetId) {
      const dataset = await getDataset(datasetViewer(auth), datasetId);
      if (!dataset || dataset.workspaceId !== auth.workspace.id) return NOT_FOUND;
    }
    const filter: Record<string, unknown> = datasetId
      ? { workspaceId: auth.workspace.id, targetId: datasetId }
      : {
          $or: [
            { workspaceId: auth.workspace.id },
            {
              _id: DEMO_REFRESH_AUDIT_ACTION,
              workspaceId: DEMO_REFRESH_AUDIT_WORKSPACE,
              actorUserId: "system",
              action: DEMO_REFRESH_AUDIT_ACTION,
              targetKind: "settings",
              targetId: "refresh_execution",
            },
          ],
        };
    const paginate = input.page !== undefined || input.pageSize !== undefined;
    const pageSize = paginate ? Math.min(100, Math.max(1, Math.floor(input.pageSize ?? 20))) : 100;
    const page = paginate ? Math.max(1, Math.floor(input.page ?? 1)) : 1;
    const collection = await refreshAudit();
    const total = await collection.countDocuments(filter);
    const rows = await collection
      .find(filter)
      .sort({ createdAt: -1 })
      .skip((page - 1) * pageSize)
      .limit(pageSize)
      .toArray();
    return {
      ok: true as const,
      page,
      pageSize,
      total,
      audit: rows.map((row) => publicAuditRow(row)),
    };
  });
}

export async function reportRefreshIssue(
  auth: WorkspaceAuthContext,
  input: { targetKind?: string; targetId?: string; message?: string },
) {
  return gated(auth, "report_refresh_issue", async () => {
    const targetKind = typeof input.targetKind === "string" ? input.targetKind : "workspace";
    const targetId = typeof input.targetId === "string" ? input.targetId : auth.workspace.id;
    await writeRefreshAudit(auth, {
      action: "report_refresh_issue",
      targetKind,
      targetId,
      result: "ok",
    });
    return { ok: true as const, recorded: true };
  });
}

export async function setRefreshSchedule(
  auth: WorkspaceAuthContext,
  input: {
    datasetId?: string;
    timezone?: unknown;
    cron?: unknown;
    enabled?: unknown;
    kind?: unknown;
    intervalMinutes?: unknown;
    hour?: unknown;
    minute?: unknown;
    weekday?: unknown;
    monthDay?: unknown;
    paused?: unknown;
    groupId?: unknown;
  },
) {
  return gated(auth, "set_refresh_schedule", async () => {
    const datasetId = typeof input.datasetId === "string" ? input.datasetId.trim() : "";
    if (!datasetId) return { ok: false as const, code: "invalid_request", message: "Give datasetId." };
    if (input.timezone !== undefined && (typeof input.timezone !== "string" || !isIanaTimeZone(input.timezone))) {
      return { ok: false as const, code: "schedule_invalid", message: "Give a valid IANA time zone." };
    }
    const spec = parseScheduleSpec(input);
    if ("error" in spec) {
      return { ok: false as const, code: "schedule_invalid", message: spec.error };
    }
    const visible = await getDataset(datasetViewer(auth), datasetId);
    if (!visible || visible.workspaceId !== auth.workspace.id) return NOT_FOUND;
    const row = await (await datasets()).findOne({ _id: datasetId, workspaceId: auth.workspace.id });
    if (!row) return NOT_FOUND;
    const denied = refreshSettingsWriteGate(refreshActor(auth), row);
    if (denied) {
      if (denied.code === "role_forbidden" || denied.code === "forbidden") {
        await writeRefreshAudit(auth, {
          action: "set_refresh_schedule",
          targetKind: "dataset",
          targetId: datasetId,
          result: "denied",
          code: denied.code,
        });
      }
      return denied;
    }
    const now = nowIso();
    const paused = input.paused === true;
    const enabled = paused ? false : input.enabled === undefined ? true : input.enabled === true;
    const next =
      !enabled || spec.kind === "manual"
        ? null
        : spec.kind === "every_n_minutes" && spec.intervalMinutes
          ? nextIntervalRun(spec.intervalMinutes, new Date())
          : spec.cron
            ? nextScheduleRun(spec.cron, spec.timezone, new Date(), { clampMonthDay: spec.kind === "monthly" })
            : null;
    if (enabled && spec.kind !== "manual" && !next) {
      return { ok: false as const, code: "schedule_invalid", message: "The schedule has no next run." };
    }
    const groupId = typeof input.groupId === "string" && input.groupId.trim() ? input.groupId.trim() : null;
    await (await refreshSchedules()).updateOne(
      { workspaceId: auth.workspace.id, datasetId },
      {
        $set: {
          timezone: spec.timezone,
          cron: spec.cron ?? "",
          kind: spec.kind,
          intervalMinutes: spec.intervalMinutes,
          groupId,
          enabled,
          nextRunAt: next ? next.toISOString() : "",
          updatedAt: now,
        },
        $setOnInsert: {
          _id: randomId(),
          workspaceId: auth.workspace.id,
          datasetId,
          lastRunAt: null,
          lastRefreshAt: null,
          createdBy: auth.user.id,
          createdAt: now,
        },
      },
      { upsert: true },
    );
    await writeRefreshAudit(auth, {
      action: "set_refresh_schedule",
      targetKind: "dataset",
      targetId: datasetId,
      result: "ok",
    });
    return {
      ok: true as const,
      schedule: {
        datasetId,
        timezone: spec.timezone,
        cron: spec.cron,
        kind: spec.kind,
        enabled,
        groupId,
        nextRunAt: next ? next.toISOString() : null,
      },
    };
  });
}

export async function triggerSourceRefresh(auth: WorkspaceAuthContext, sourceId: string) {
  return gated(auth, "trigger_source_refresh", async () => {
    if (!auth.scopes.includes("write") || auth.workspace.role === "viewer") {
      return { ok: false as const, code: "forbidden", message: "Write access is required." };
    }
    const source = await getDataSource(refreshViewer(auth).access, sourceId);
    if (!source) return NOT_FOUND;
    if (!(await refreshExecutionAllowed())) {
      await writeRefreshAudit(auth, {
        action: "trigger_source_refresh",
        targetKind: "source",
        targetId: sourceId,
        result: "error",
        code: "refresh_disabled",
      });
      return { ok: false as const, code: "refresh_disabled", message: "Refresh execution is off." };
    }
    const result = await onSourceDataChange({
      workspaceId: auth.workspace.id,
      sourceId,
      changed: true,
      slot: `trigger:${auth.user.id}:${Date.now()}`,
    });
    await writeRefreshAudit(auth, {
      action: "trigger_source_refresh",
      targetKind: "source",
      targetId: sourceId,
      result: "ok",
    });
    return { ok: true as const, queuedDatasetIds: result.queuedDatasetIds, skippedDatasetIds: result.skippedDatasetIds };
  });
}

export async function triggerDatasetRefresh(auth: WorkspaceAuthContext, datasetId: string) {
  return gated(auth, "trigger_dataset_refresh", async () => {
    const visible = await getDataset(datasetViewer(auth), datasetId);
    if (!visible || visible.workspaceId !== auth.workspace.id) return NOT_FOUND;
    const row = await (await datasets()).findOne({ _id: datasetId, workspaceId: auth.workspace.id });
    if (!row) return NOT_FOUND;
    const denied = refreshSettingsWriteGate(refreshActor(auth), row);
    if (denied) {
      await writeRefreshAudit(auth, {
        action: "trigger_dataset_refresh",
        targetKind: "dataset",
        targetId: datasetId,
        result: "denied",
        code: denied.code,
      });
      return denied;
    }
    const result = await requestDatasetRefresh({
      workspaceId: auth.workspace.id,
      datasetId,
      trigger: "manual",
      actorUserId: auth.user.id,
      credentialId: auth.tokenId ?? null,
      slot: `manual:${auth.user.id}:${Date.now()}`,
    });
    if (!result.ok) {
      await writeRefreshAudit(auth, {
        action: "enqueue_refresh_job",
        targetKind: "dataset",
        targetId: datasetId,
        result: "error",
        code: result.code,
      });
      return result;
    }
    await writeRefreshAudit(auth, {
      action: "trigger_dataset_refresh",
      targetKind: "dataset",
      targetId: datasetId,
      result: "ok",
    });
    return { ok: true as const, queued: true, jobId: result.jobId };
  });
}

export { listDependencyEdges };
