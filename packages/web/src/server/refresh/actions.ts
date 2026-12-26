import { randomId } from "../crypto.ts";
import {
  datasets,
  nowIso,
  refreshHistory,
  refreshJobsV2,
  refreshSchedules,
} from "../db.ts";
import { getDataSource } from "../services/data-sources.ts";
import { datasetViewer, getDataset, listDatasets } from "../services/datasets.ts";
import { listDashboards } from "../services/dashboards.ts";
import { listDataSources } from "../services/data-sources.ts";
import type { WorkspaceAuthContext } from "../http.ts";
import { onSourceDataChange, requestDatasetRefresh } from "./admit.ts";
import { writeRefreshAudit } from "./audit.ts";
import { listDependencyEdges } from "./edges.ts";
import { getRefreshPolicies } from "./policies.ts";
import { refreshActor, refreshSettingsWriteGate, refreshToolGate } from "./permissions.ts";
import { cronMeetsMinimumInterval, isIanaTimeZone } from "./schedule.ts";
import type { RefreshFailure, RefreshSuccess } from "./tools.ts";
import { refreshViewer } from "./tools.ts";

const NOT_FOUND: RefreshFailure = {
  ok: false,
  code: "not_found",
  message: "The id is missing or not available in this workspace.",
};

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
    const datasetsForCaller = await listDatasets(datasetViewer(auth));
    return {
      ok: true as const,
      datasets: datasetsForCaller.map((dataset) => ({
        id: dataset.id,
        workspaceId: dataset.workspaceId,
        name: dataset.name,
        autoRefreshOnSourceUpdate: dataset.autoRefreshOnSourceUpdate,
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
          }
        : null,
      job: job
        ? { id: job._id, status: job.status, trigger: job.trigger, kind: job.kind }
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
        createdAt: row.createdAt,
      })),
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
  input: { datasetId?: string; timezone?: unknown; cron?: unknown; enabled?: unknown },
) {
  return gated(auth, "set_refresh_schedule", async () => {
    const datasetId = typeof input.datasetId === "string" ? input.datasetId.trim() : "";
    if (!datasetId) return { ok: false as const, code: "invalid_request", message: "Give datasetId." };
    if (typeof input.timezone !== "string" || !isIanaTimeZone(input.timezone)) {
      return { ok: false as const, code: "schedule_invalid", message: "Give a valid IANA time zone." };
    }
    if (typeof input.cron !== "string" || !cronMeetsMinimumInterval(input.cron)) {
      return { ok: false as const, code: "schedule_invalid", message: "The schedule interval must be at least 15 minutes." };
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
    const enabled = input.enabled === undefined ? true : input.enabled === true;
    await (await refreshSchedules()).updateOne(
      { workspaceId: auth.workspace.id, datasetId },
      {
        $set: {
          timezone: input.timezone,
          cron: input.cron,
          enabled,
          nextRunAt: new Date(Date.now() + 15 * 60_000).toISOString(),
          updatedAt: now,
        },
        $setOnInsert: {
          _id: randomId(),
          workspaceId: auth.workspace.id,
          datasetId,
          lastRunAt: null,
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
      schedule: { datasetId, timezone: input.timezone, cron: input.cron, enabled },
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
      slot: `manual:${auth.user.id}:${Date.now()}`,
    });
    if (!result.ok) return result;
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
