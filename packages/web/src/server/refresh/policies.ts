import { randomId } from "../crypto.ts";
import { datasets, nowIso, refreshPolicies, refreshSchedules, type DatasetDoc, type RefreshPolicyDoc } from "../db.ts";
import { datasetViewer, getDataset, listVisibleWorkspaceDatasetIds, type DatasetViewer } from "../services/datasets.ts";
import { refreshActor, refreshSettingsWriteGate, refreshToolGate, type RefreshActor } from "./permissions.ts";
import { writeRefreshAudit } from "./audit.ts";
import type { RefreshFailure, RefreshSuccess } from "./tools.ts";
import type { WorkspaceAuthContext } from "../http.ts";

const NOT_FOUND: RefreshFailure = {
  ok: false,
  code: "not_found",
  message: "The id is missing or not available in this workspace.",
};

export interface RefreshPolicyView {
  workspaceId: string;
  datasetId: string;
  autoRefreshOnSourceUpdate: boolean;
  watermarkColumn: string | null;
  schemaHash: string | null;
  dataHash: string | null;
  definitionHash: string | null;
  currentSnapshotId: string | null;
  schedule: {
    kind: string | null;
    timezone: string;
    cron: string | null;
    enabled: boolean;
    groupId: string | null;
    nextRunAt: string | null;
  } | null;
}

export function autoRefreshOf(row: Pick<DatasetDoc, "auto_refresh_on_source_update">): boolean {
  return row.auto_refresh_on_source_update === true;
}

function viewOf(
  dataset: DatasetDoc,
  policy: RefreshPolicyDoc | null,
  schedule: { kind?: string; timezone: string; cron: string; enabled: boolean; groupId?: string | null; nextRunAt: string } | null = null,
): RefreshPolicyView {
  return {
    workspaceId: dataset.workspaceId,
    datasetId: dataset._id,
    autoRefreshOnSourceUpdate: autoRefreshOf(dataset),
    watermarkColumn: policy?.watermarkColumn ?? null,
    schemaHash: policy?.schemaHash ?? null,
    dataHash: policy?.dataHash ?? null,
    definitionHash: policy?.definitionHash ?? null,
    currentSnapshotId: dataset.currentSnapshotId ?? policy?.currentSnapshotId ?? null,
    schedule: schedule
      ? {
          kind: schedule.kind ?? null,
          timezone: schedule.timezone,
          cron: schedule.cron || null,
          enabled: schedule.enabled,
          groupId: schedule.groupId ?? null,
          nextRunAt: schedule.nextRunAt || null,
        }
      : null,
  };
}

async function loadSchedule(workspaceId: string, datasetId: string) {
  return (await refreshSchedules()).findOne({ workspaceId, datasetId });
}

async function loadPolicy(workspaceId: string, datasetId: string): Promise<RefreshPolicyDoc | null> {
  return (await refreshPolicies()).findOne({ workspaceId, datasetId });
}

async function upsertPolicy(
  dataset: DatasetDoc,
  patch: Partial<Pick<RefreshPolicyDoc, "autoRefreshOnSourceUpdate" | "watermarkColumn" | "currentSnapshotId">>,
  actorUserId: string,
): Promise<RefreshPolicyDoc> {
  const now = nowIso();
  const collection = await refreshPolicies();
  const current = await collection.findOne({ workspaceId: dataset.workspaceId, datasetId: dataset._id });
  if (!current) {
    const created: RefreshPolicyDoc = {
      _id: randomId(),
      workspaceId: dataset.workspaceId,
      datasetId: dataset._id,
      autoRefreshOnSourceUpdate: patch.autoRefreshOnSourceUpdate ?? autoRefreshOf(dataset),
      watermarkColumn: patch.watermarkColumn ?? null,
      schemaHash: null,
      dataHash: null,
      definitionHash: null,
      chartHashes: {},
      currentSnapshotId: patch.currentSnapshotId ?? dataset.currentSnapshotId ?? null,
      createdAt: now,
      updatedAt: now,
      updatedBy: actorUserId,
    };
    await collection.insertOne(created);
    return created;
  }
  const next = {
    autoRefreshOnSourceUpdate: patch.autoRefreshOnSourceUpdate ?? current.autoRefreshOnSourceUpdate,
    watermarkColumn: patch.watermarkColumn === undefined ? current.watermarkColumn : patch.watermarkColumn,
    currentSnapshotId: patch.currentSnapshotId ?? current.currentSnapshotId,
    updatedAt: now,
    updatedBy: actorUserId,
  };
  await collection.updateOne({ _id: current._id }, { $set: next });
  return { ...current, ...next };
}

export async function getRefreshPolicies(
  auth: WorkspaceAuthContext,
  input: { datasetId?: string },
): Promise<RefreshSuccess<{ policies: RefreshPolicyView[] }> | RefreshFailure> {
  const denied = await refreshToolGate(auth, "get_refresh_policies");
  if (denied) return denied;
  const viewer = datasetViewer(auth);
  const datasetId = input.datasetId?.trim();
  if (datasetId) {
    const dataset = await getDataset(viewer, datasetId);
    if (!dataset || dataset.workspaceId !== auth.workspace.id) return NOT_FOUND;
    const row = await (await datasets()).findOne({ _id: datasetId, workspaceId: auth.workspace.id });
    if (!row) return NOT_FOUND;
    return { ok: true, policies: [viewOf(row, await loadPolicy(auth.workspace.id, datasetId), await loadSchedule(auth.workspace.id, datasetId))] };
  }
  const rows = await (await datasets()).find({ workspaceId: auth.workspace.id }).sort({ createdAt: -1 }).toArray();
  const policies = await (await refreshPolicies()).find({ workspaceId: auth.workspace.id }).toArray();
  const schedules = await (await refreshSchedules()).find({ workspaceId: auth.workspace.id }).toArray();
  const policyByDataset = new Map(policies.map((policy) => [policy.datasetId, policy]));
  const scheduleByDataset = new Map(schedules.map((schedule) => [schedule.datasetId, schedule]));
  const visibleIds = await listVisibleWorkspaceDatasetIds(viewer);
  const visible: RefreshPolicyView[] = [];
  for (const row of rows) {
    if (!visibleIds.has(row._id)) continue;
    visible.push(viewOf(row, policyByDataset.get(row._id) ?? null, scheduleByDataset.get(row._id) ?? null));
  }
  return { ok: true, policies: visible };
}

export async function updateDatasetRefreshSettings(
  auth: WorkspaceAuthContext,
  input: { datasetId?: string; autoRefreshOnSourceUpdate?: unknown; watermarkColumn?: unknown },
): Promise<RefreshSuccess<{ policy: RefreshPolicyView }> | RefreshFailure> {
  const datasetId = typeof input.datasetId === "string" ? input.datasetId.trim() : "";
  if (!datasetId) {
    return { ok: false, code: "invalid_request", message: "Give datasetId." };
  }
  if (input.autoRefreshOnSourceUpdate !== undefined && typeof input.autoRefreshOnSourceUpdate !== "boolean") {
    return { ok: false, code: "invalid_request", message: "autoRefreshOnSourceUpdate must be a boolean." };
  }
  if (
    input.watermarkColumn !== undefined &&
    input.watermarkColumn !== null &&
    typeof input.watermarkColumn !== "string"
  ) {
    return { ok: false, code: "invalid_request", message: "watermarkColumn must be text or null." };
  }
  if (input.autoRefreshOnSourceUpdate === undefined && input.watermarkColumn === undefined) {
    return { ok: false, code: "invalid_request", message: "Give autoRefreshOnSourceUpdate or watermarkColumn." };
  }
  const viewer: DatasetViewer = datasetViewer(auth);
  const visible = await getDataset(viewer, datasetId);
  if (!visible || visible.workspaceId !== auth.workspace.id) return NOT_FOUND;
  const row = await (await datasets()).findOne({ _id: datasetId, workspaceId: auth.workspace.id });
  if (!row) return NOT_FOUND;
  const roleDenied = await refreshToolGate(auth, "update_dataset_refresh_settings");
  if (roleDenied) return roleDenied;
  const actor: RefreshActor = refreshActor(auth);
  const denied = refreshSettingsWriteGate(actor, row);
  if (denied) {
    await writeRefreshAudit(auth, {
      action: "update_dataset_refresh_settings",
      targetKind: "dataset",
      targetId: datasetId,
      result: "denied",
      code: denied.code,
    });
    return denied;
  }
  const flag =
    typeof input.autoRefreshOnSourceUpdate === "boolean" ? input.autoRefreshOnSourceUpdate : autoRefreshOf(row);
  const watermark =
    input.watermarkColumn === undefined
      ? undefined
      : input.watermarkColumn === null
        ? null
        : input.watermarkColumn.trim() || null;
  await (await datasets()).updateOne(
    { _id: datasetId, workspaceId: auth.workspace.id },
    { $set: { auto_refresh_on_source_update: flag } },
  );
  const policy = await upsertPolicy(
    { ...row, auto_refresh_on_source_update: flag },
    {
      autoRefreshOnSourceUpdate: flag,
      ...(watermark !== undefined ? { watermarkColumn: watermark } : {}),
    },
    auth.user.id,
  );
  await writeRefreshAudit(auth, {
    action: "update_dataset_refresh_settings",
    targetKind: "dataset",
    targetId: datasetId,
    result: "ok",
  });
  return { ok: true, policy: viewOf({ ...row, auto_refresh_on_source_update: flag }, policy, await loadSchedule(auth.workspace.id, datasetId)) };
}
