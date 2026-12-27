import type { AdapterSchema } from "@dash/core";
import { getDashboard } from "../services/dashboards.ts";
import { dataSourceAccess, getDataSource, type DataSourceAccess } from "../services/data-sources.ts";
import { datasetViewer, getDataset, type DatasetViewer } from "../services/datasets.ts";
import { schemaForDataSource } from "../services/query.ts";
import type { WorkspaceAuthContext } from "../http.ts";
import { listDependencyEdges, loadWorkspaceGraph, type EdgeKind } from "./edges.ts";
import { recordDatasetSchema, recordSourceSchema } from "./snapshots.ts";
import { getRefreshPolicies, updateDatasetRefreshSettings } from "./policies.ts";

export { getRefreshPolicies, updateDatasetRefreshSettings };

export type RefreshFailure = { ok: false; code: string; message: string };
export type RefreshSuccess<T> = { ok: true } & T;

const NOT_FOUND: RefreshFailure = {
  ok: false,
  code: "not_found",
  message: "The id is missing or not available in this workspace.",
};

export function refreshViewer(auth: WorkspaceAuthContext): {
  access: DataSourceAccess;
  viewer: DatasetViewer;
} {
  return {
    access: dataSourceAccess(auth),
    viewer: datasetViewer(auth),
  };
}

export async function inspectSchema(
  access: DataSourceAccess,
  dataSourceId: string,
): Promise<RefreshSuccess<{ schema: AdapterSchema }> | RefreshFailure> {
  if (!(await getDataSource(access, dataSourceId))) return NOT_FOUND;
  try {
    const schema = await schemaForDataSource(access, dataSourceId);
    return { ok: true, schema };
  } catch {
    return { ok: false, code: "schema_failed", message: "Dash could not read the source schema." };
  }
}

export async function getSchemaHash(
  auth: WorkspaceAuthContext,
  input: { dataSourceId?: string; datasetId?: string },
): Promise<RefreshSuccess<Record<string, unknown>> | RefreshFailure> {
  const { access, viewer } = refreshViewer(auth);
  const sourceId = input.dataSourceId?.trim();
  const datasetId = input.datasetId?.trim();
  if ((sourceId && datasetId) || (!sourceId && !datasetId)) {
    return { ok: false, code: "invalid_request", message: "Give dataSourceId or datasetId, not both." };
  }
  if (sourceId) {
    if (!(await getDataSource(access, sourceId))) return NOT_FOUND;
    try {
      const schema = await schemaForDataSource(access, sourceId);
      const recorded = await recordSourceSchema(auth.workspace.id, sourceId, schema);
      return { ok: true, ...recorded };
    } catch {
      return { ok: false, code: "schema_failed", message: "Dash could not read the source schema." };
    }
  }
  const dataset = await getDataset(viewer, datasetId!);
  if (!dataset || dataset.workspaceId !== auth.workspace.id) return NOT_FOUND;
  const recorded = await recordDatasetSchema(auth.workspace.id, dataset.id, dataset.schema);
  return { ok: true, ...recorded };
}

export async function getDependencyMap(
  auth: WorkspaceAuthContext,
  input: { fromKind?: string; fromId?: string; toKind?: string; toId?: string },
): Promise<RefreshSuccess<{ edges: unknown[] }> | RefreshFailure> {
  const kinds = new Set(["source", "dataset", "chart", "dashboard"]);
  if (input.fromKind && !kinds.has(input.fromKind)) {
    return { ok: false, code: "invalid_request", message: "fromKind is not a known object kind." };
  }
  if (input.toKind && !kinds.has(input.toKind)) {
    return { ok: false, code: "invalid_request", message: "toKind is not a known object kind." };
  }
  if (input.fromId) {
    const visible = await objectVisible(auth, input.fromKind as EdgeKind | undefined, input.fromId);
    if (!visible) return NOT_FOUND;
  }
  if (input.toId) {
    const visible = await objectVisible(auth, input.toKind as EdgeKind | undefined, input.toId);
    if (!visible) return NOT_FOUND;
  }
  const edges = await listDependencyEdges(auth.workspace.id, {
    fromKind: input.fromKind as EdgeKind | undefined,
    fromId: input.fromId,
    toKind: input.toKind as EdgeKind | undefined,
    toId: input.toId,
  });
  return { ok: true, edges };
}

async function objectVisible(auth: WorkspaceAuthContext, kind: EdgeKind | undefined, id: string): Promise<boolean> {
  const { access, viewer } = refreshViewer(auth);
  if (!kind || kind === "source") {
    if (await getDataSource(access, id)) return true;
    if (kind === "source") return false;
  }
  if (!kind || kind === "dataset") {
    const dataset = await getDataset(viewer, id);
    if (dataset && dataset.workspaceId === auth.workspace.id) return true;
    if (kind === "dataset") return false;
  }
  if (!kind || kind === "dashboard") {
    if (await getDashboard(auth.workspace.id, id)) return true;
    if (kind === "dashboard") return false;
  }
  if (!kind || kind === "chart") {
    const graph = await loadWorkspaceGraph(auth.workspace.id);
    if (graph.widgetIds.has(id)) return true;
    if (kind === "chart") return false;
  }
  return false;
}

export async function validateDependencies(
  auth: WorkspaceAuthContext,
): Promise<RefreshSuccess<{ valid: boolean; issues: Array<{ edge: unknown; reason: string }> }>> {
  const { access, viewer } = refreshViewer(auth);
  const edges = await listDependencyEdges(auth.workspace.id);
  const graph = await loadWorkspaceGraph(auth.workspace.id);
  const checked = await Promise.all(
    edges.map(async (edge) => {
      const fromOk = await endpointExists(edge.fromKind, edge.fromId, access, viewer, graph, auth.workspace.id);
      const toOk = await endpointExists(edge.toKind, edge.toId, access, viewer, graph, auth.workspace.id);
      return fromOk && toOk ? null : { edge, reason: "An endpoint is missing or not available in this workspace." };
    }),
  );
  const issues = checked.filter((issue) => issue !== null);
  return { ok: true, valid: issues.length === 0, issues };
}

async function endpointExists(
  kind: EdgeKind,
  id: string,
  access: DataSourceAccess,
  viewer: DatasetViewer,
  graph: { datasetIds: Set<string>; dashboardIds: Set<string>; widgetIds: Set<string> },
  workspaceId: string,
): Promise<boolean> {
  if (kind === "source") return Boolean(await getDataSource(access, id));
  if (kind === "dataset") {
    const dataset = await getDataset(viewer, id);
    return Boolean(dataset && dataset.workspaceId === workspaceId);
  }
  if (kind === "dashboard") return graph.dashboardIds.has(id);
  return graph.widgetIds.has(id);
}
