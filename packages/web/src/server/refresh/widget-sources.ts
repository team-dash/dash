import type { DashboardWidget } from "@dash/core";
import { getDataSource, type DataSourceAccess } from "../services/data-sources.ts";

/** True when each live widget names a source this workspace can use. */
export async function widgetsUseReadableSources(
  access: DataSourceAccess,
  widgets: readonly DashboardWidget[],
): Promise<boolean> {
  for (const widget of widgets) {
    if (!("dataSourceId" in widget) || !widget.dataSourceId) continue;
    if (!(await getDataSource(access, widget.dataSourceId))) return false;
  }
  return true;
}
