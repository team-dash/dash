import type { DashboardWidget, QueryWidget } from "@dash/core";
import { randomId } from "../crypto.ts";
import { dashboards, nowIso, widgetSnapshots } from "../db.ts";
import { queryDataSource } from "../services/query.ts";
import type { DataSourceAccess } from "../services/data-sources.ts";
import { MAX_GOOD_SNAPSHOTS } from "./snapshots-data.ts";

function isQueryWidget(widget: DashboardWidget): widget is QueryWidget {
  return "dataSourceId" in widget && Boolean(widget.dataSourceId) && "query" in widget && Boolean(widget.query);
}

/**
 * Copy the current live query into a stored snapshot.
 * A widget with no materialization keeps the live query.
 */
export async function materializeQueryWidget(input: {
  access: DataSourceAccess;
  dashboardId: string;
  widgetId: string;
}): Promise<{ ok: true; snapshotId: string } | { ok: false; code: string; message: string }> {
  const dashboard = await (await dashboards()).findOne({ _id: input.dashboardId, workspaceId: input.access.workspaceId });
  if (!dashboard) {
    return { ok: false, code: "not_found", message: "The id is missing or not available in this workspace." };
  }
  const widget = dashboard.widgets.find((item) => item.id === input.widgetId);
  if (!widget || !isQueryWidget(widget)) {
    return { ok: false, code: "not_found", message: "The id is missing or not available in this workspace." };
  }
  const result = await queryDataSource(input.access, widget.dataSourceId, widget.query);
  const snapshotId = randomId();
  const savedAt = nowIso();
  await (await widgetSnapshots()).insertOne({
    _id: randomId(),
    workspaceId: input.access.workspaceId,
    dashboardId: input.dashboardId,
    widgetId: input.widgetId,
    snapshotId,
    rows: result.rows,
    savedAt,
    createdAt: savedAt,
  });
  const versions = await (
    await widgetSnapshots()
  )
    .find({ workspaceId: input.access.workspaceId, widgetId: input.widgetId })
    .sort({ createdAt: 1 })
    .toArray();
  const dropped = versions.slice(0, Math.max(0, versions.length - MAX_GOOD_SNAPSHOTS));
  if (dropped.length > 0) {
    await (await widgetSnapshots()).deleteMany({ _id: { $in: dropped.map((item) => item._id) } });
  }
  const widgets = dashboard.widgets.map((item) => {
    if (item.id !== input.widgetId || !isQueryWidget(item)) return item;
    return {
      ...item,
      materialization: { snapshotId },
      snapshot: { rows: result.rows as never, savedAt },
    };
  });
  await (await dashboards()).updateOne(
    { _id: input.dashboardId, workspaceId: input.access.workspaceId },
    { $set: { widgets, updatedAt: savedAt } },
  );
  return { ok: true, snapshotId };
}

/** True when the widget reads stored rows. */
export function widgetReadsSnapshot(widget: DashboardWidget): boolean {
  return Boolean(widget.snapshot) || Boolean("materialization" in widget && widget.materialization);
}
