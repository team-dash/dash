import type { Dashboard, DashboardWidget, DatasetRecord } from "@dash/core";
import { dashboards, datasets, dependencyEdges, nowIso, type DependencyEdgeDoc } from "../db.ts";
import { randomId } from "../crypto.ts";
import { listDashboards } from "../services/dashboards.ts";
import { listDatasets, type DatasetViewer } from "../services/datasets.ts";

export type EdgeKind = DependencyEdgeDoc["fromKind"];

export interface DependencyEdge {
  workspaceId: string;
  fromKind: EdgeKind;
  fromId: string;
  toKind: EdgeKind;
  toId: string;
  resource: string;
}

function edgeId(edge: DependencyEdge): string {
  return [edge.workspaceId, edge.fromKind, edge.fromId, edge.toKind, edge.toId, edge.resource].join(":");
}

async function upsertEdge(edge: DependencyEdge): Promise<void> {
  await (
    await dependencyEdges()
  ).updateOne(
    {
      workspaceId: edge.workspaceId,
      fromKind: edge.fromKind,
      fromId: edge.fromId,
      toKind: edge.toKind,
      toId: edge.toId,
      resource: edge.resource,
    },
    {
      $set: { updatedAt: nowIso() },
      $setOnInsert: { _id: randomId() },
    },
    { upsert: true },
  );
}

async function deleteWhere(filter: Partial<DependencyEdgeDoc>): Promise<void> {
  await (await dependencyEdges()).deleteMany(filter);
}

export function edgesForDataset(dataset: Pick<DatasetRecord, "id" | "workspaceId" | "provenance">): DependencyEdge[] {
  return dataset.provenance.sources.map((source) => ({
    workspaceId: dataset.workspaceId,
    fromKind: "source" as const,
    fromId: source.dataSourceId,
    toKind: "dataset" as const,
    toId: dataset.id,
    resource: source.resource,
  }));
}

export function edgesForDashboard(dashboard: Dashboard): DependencyEdge[] {
  const edges: DependencyEdge[] = [];
  for (const widget of dashboard.widgets) {
    edges.push({
      workspaceId: dashboard.workspaceId,
      fromKind: "chart",
      fromId: widget.id,
      toKind: "dashboard",
      toId: dashboard.id,
      resource: "",
    });
    if ("dataSourceId" in widget && widget.dataSourceId) {
      edges.push({
        workspaceId: dashboard.workspaceId,
        fromKind: "chart",
        fromId: widget.id,
        toKind: "source",
        toId: widget.dataSourceId,
        resource: widget.query?.resource ?? "",
      });
    }
    const datasetId = datasetIdOf(widget);
    if (datasetId) {
      edges.push({
        workspaceId: dashboard.workspaceId,
        fromKind: "dataset",
        fromId: datasetId,
        toKind: "chart",
        toId: widget.id,
        resource: "",
      });
    }
  }
  return edges;
}

function datasetIdOf(widget: DashboardWidget): string | null {
  if ("datasetId" in widget && typeof (widget as { datasetId?: unknown }).datasetId === "string") {
    return (widget as { datasetId: string }).datasetId;
  }
  return null;
}

export async function syncDatasetEdges(dataset: Pick<DatasetRecord, "id" | "workspaceId" | "provenance">): Promise<void> {
  await deleteWhere({ workspaceId: dataset.workspaceId, toKind: "dataset", toId: dataset.id });
  for (const edge of edgesForDataset(dataset)) await upsertEdge(edge);
}

export async function removeDatasetEdges(workspaceId: string, datasetId: string): Promise<void> {
  await deleteWhere({ workspaceId, toKind: "dataset", toId: datasetId });
  await deleteWhere({ workspaceId, fromKind: "dataset", fromId: datasetId });
}

export async function syncDashboardEdges(dashboard: Dashboard): Promise<void> {
  await deleteWhere({ workspaceId: dashboard.workspaceId, toKind: "dashboard", toId: dashboard.id });
  const widgetIds = dashboard.widgets.map((widget) => widget.id);
  if (widgetIds.length > 0) {
    await (
      await dependencyEdges()
    ).deleteMany({ workspaceId: dashboard.workspaceId, fromKind: "chart", fromId: { $in: widgetIds } });
    await (
      await dependencyEdges()
    ).deleteMany({ workspaceId: dashboard.workspaceId, toKind: "chart", toId: { $in: widgetIds } });
  }
  for (const edge of edgesForDashboard(dashboard)) await upsertEdge(edge);
}

export async function removeDashboardEdges(workspaceId: string, dashboardId: string, widgetIds: readonly string[]): Promise<void> {
  await deleteWhere({ workspaceId, toKind: "dashboard", toId: dashboardId });
  if (widgetIds.length === 0) return;
  await (await dependencyEdges()).deleteMany({ workspaceId, fromKind: "chart", fromId: { $in: [...widgetIds] } });
  await (await dependencyEdges()).deleteMany({ workspaceId, toKind: "chart", toId: { $in: [...widgetIds] } });
}

export async function removeSourceEdges(workspaceId: string, sourceId: string): Promise<void> {
  await deleteWhere({ workspaceId, fromKind: "source", fromId: sourceId });
  await deleteWhere({ workspaceId, toKind: "source", toId: sourceId });
}

/** Read current datasets and dashboards. Insert missing edges. Do not delete. */
export async function rebuildDependencyEdges(viewer: DatasetViewer): Promise<number> {
  let inserted = 0;
  const collection = await dependencyEdges();
  const datasetsForWorkspace = (await listDatasets(viewer)).filter((dataset) => dataset.workspaceId === viewer.workspaceId);
  for (const dataset of datasetsForWorkspace) {
    for (const edge of edgesForDataset(dataset)) {
      const result = await collection.updateOne(
        {
          workspaceId: edge.workspaceId,
          fromKind: edge.fromKind,
          fromId: edge.fromId,
          toKind: edge.toKind,
          toId: edge.toId,
          resource: edge.resource,
        },
        { $setOnInsert: { _id: edgeId(edge), updatedAt: nowIso() } },
        { upsert: true },
      );
      if (result.upsertedCount === 1) inserted += 1;
    }
  }
  for (const dashboard of await listDashboards(viewer.workspaceId)) {
    for (const edge of edgesForDashboard(dashboard)) {
      const result = await collection.updateOne(
        {
          workspaceId: edge.workspaceId,
          fromKind: edge.fromKind,
          fromId: edge.fromId,
          toKind: edge.toKind,
          toId: edge.toId,
          resource: edge.resource,
        },
        { $setOnInsert: { _id: edgeId(edge), updatedAt: nowIso() } },
        { upsert: true },
      );
      if (result.upsertedCount === 1) inserted += 1;
    }
  }
  return inserted;
}

export async function listDependencyEdges(
  workspaceId: string,
  filter: { fromKind?: EdgeKind; fromId?: string; toKind?: EdgeKind; toId?: string } = {},
): Promise<DependencyEdge[]> {
  const query: Record<string, string> = { workspaceId };
  if (filter.fromKind) query.fromKind = filter.fromKind;
  if (filter.fromId) query.fromId = filter.fromId;
  if (filter.toKind) query.toKind = filter.toKind;
  if (filter.toId) query.toId = filter.toId;
  const rows = await (await dependencyEdges()).find(query).sort({ fromKind: 1, fromId: 1, toKind: 1, toId: 1 }).toArray();
  return rows.map((row) => ({
    workspaceId: row.workspaceId,
    fromKind: row.fromKind,
    fromId: row.fromId,
    toKind: row.toKind,
    toId: row.toId,
    resource: row.resource,
  }));
}

export async function loadWorkspaceGraph(workspaceId: string): Promise<{
  datasetIds: Set<string>;
  dashboardIds: Set<string>;
  widgetIds: Set<string>;
}> {
  const datasetIds = new Set(
    (await (await datasets()).find({ workspaceId }).project({ _id: 1 }).toArray()).map((row) => row._id),
  );
  const boards = await (await dashboards()).find({ workspaceId }).toArray();
  const dashboardIds = new Set(boards.map((row) => row._id));
  const widgetIds = new Set(boards.flatMap((row) => row.widgets.map((widget) => widget.id)));
  return { datasetIds, dashboardIds, widgetIds };
}
