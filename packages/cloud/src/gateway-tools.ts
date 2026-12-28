import type { GatewayScope } from "./gateway-scopes.ts";

export type GatewayMcpTool = {
  name: string;
  description: string;
  scope: GatewayScope | "grant";
  inputSchema: {
    type: "object";
    properties: Record<string, { type: string; description: string }>;
    required?: string[];
    additionalProperties: boolean;
  };
};

const empty = {
  type: "object" as const,
  properties: {},
  additionalProperties: false as const,
};

function tool(
  name: string,
  description: string,
  scope: GatewayScope | "grant",
  properties: Record<string, { type: string; description: string }> = {},
  required?: string[],
): GatewayMcpTool {
  return {
    name,
    description,
    scope,
    inputSchema: {
      type: "object",
      properties,
      ...(required ? { required } : {}),
      additionalProperties: true,
    },
  };
}

const dataSourceId = { type: "string", description: "Id of a data source in the granted workspace." };
const dashboardId = { type: "string", description: "Id of a dashboard in the granted workspace." };
const datasetId = { type: "string", description: "Id of a dataset in the granted workspace." };

/**
 * Dash MCP tools that the gateway can forward.
 * Discovery uses this catalog. A tools/list call does not wake customer compute.
 */
export const GATEWAY_INSTANCE_TOOLS: GatewayMcpTool[] = [
  tool("list_data_sources", "List configured Dash data sources the caller can query.", "data:query"),
  tool("get_schema", "Introspect tables, collections, and columns for a data source.", "data:query", { dataSourceId }, [
    "dataSourceId",
  ]),
  tool("query_data", "Run a query on a data source.", "data:query", {
    dataSourceId,
    resource: { type: "string", description: "Table, label, or relationship type." },
    statement: { type: "string", description: "Neo4j only. Read-only Cypher." },
  }),
  tool("list_dashboards", "List dashboard pages in the granted workspace.", "dashboard:read"),
  tool("get_dashboard", "Get one dashboard and its widgets.", "dashboard:read", { dashboardId }, ["dashboardId"]),
  tool("show_dashboard", "Display a Dash dashboard or selected widgets.", "dashboard:read", {
    dashboardId,
    widgetIds: { type: "array", description: "Optional widget ids to show." },
  }, ["dashboardId"]),
  tool("show_widget", "Display exactly one existing Dash chart, table, or KPI.", "dashboard:read", {
    dashboardId,
    widgetId: { type: "string", description: "Id of one widget on the dashboard." },
  }, ["dashboardId", "widgetId"]),
  tool("list_charts", "List widgets in the granted workspace.", "dashboard:read"),
  tool("create_dashboard", "Create an empty dashboard page.", "dashboard:write", {
    name: { type: "string", description: "Dashboard name." },
    description: { type: "string", description: "Optional dashboard description." },
  }, ["name"]),
  tool("add_chart_widget", "Add a chart widget to a dashboard.", "dashboard:write", {
    dashboardId,
    title: { type: "string", description: "Chart title." },
    chartType: { type: "string", description: "Chart type." },
  }, ["dashboardId", "title", "chartType"]),
  tool("describe_sources", "List or describe Dash data sources in the granted workspace.", "data:query"),
  tool("suggest_join_keys", "Rank likely join keys for two resources.", "data:query", {
    left: { type: "object", description: "Left data source and resource." },
    right: { type: "object", description: "Right data source and resource." },
  }, ["left", "right"]),
  tool("propose_merge", "Validate a MergeSpec that the caller wrote.", "data:query", {
    spec: { type: "object", description: "A two-source join or a version 2 plan." },
  }, ["spec"]),
  tool("run_merge", "Import a proposed merge after the user confirms it.", "dashboard:write", {
    proposalId: { type: "string", description: "Id from propose_merge." },
    confirmed: { type: "boolean", description: "True only after the user confirms the preview." },
  }, ["proposalId", "confirmed"]),
  tool("export_dataset", "Export a dataset to the preferred provider of the workspace.", "dataset:export", {
    datasetId,
  }, ["datasetId"]),
  tool("inspect_schema", "Read the schema of one data source in the granted workspace.", "data:query", {
    dataSourceId,
  }, ["dataSourceId"]),
  tool("get_schema_hash", "Return the SHA-256 schema hash for one source or one dataset.", "data:query"),
  tool("get_dependency_map", "List dependency edges in the granted workspace.", "data:query"),
  tool("validate_dependencies", "Check that each dependency edge still resolves.", "data:query"),
  tool("get_refresh_policies", "Return refresh policy for datasets the caller can see.", "data:query"),
  tool("list_datasets", "List datasets the caller can see.", "data:query"),
  tool("get_refresh_status", "Return policy, schedule, and the current job for one dataset.", "data:query", {
    datasetId,
  }, ["datasetId"]),
  tool("get_refresh_history", "Return refresh history rows the caller can see.", "data:query"),
  tool("get_refresh_audit", "Return refresh audit rows for the granted workspace.", "data:query"),
  tool("report_refresh_issue", "Store an audit row for a refresh issue.", "data:query"),
  tool("update_dataset_refresh_settings", "Set auto refresh on source update for one dataset.", "dashboard:write", {
    datasetId,
  }, ["datasetId"]),
  tool("set_refresh_schedule", "Store a dataset schedule.", "dashboard:write", { datasetId }, ["datasetId"]),
  tool("trigger_source_refresh", "Queue refresh for datasets with auto refresh on.", "dashboard:write", {
    dataSourceId,
  }, ["dataSourceId"]),
  tool("trigger_dataset_refresh", "Queue a manual dataset refresh.", "dashboard:write", { datasetId }, [
    "datasetId",
  ]),
];

/** Tools that the gateway answers without a customer instance. */
export const GATEWAY_LOCAL_TOOLS: GatewayMcpTool[] = [
  {
    name: "get_connected_profile",
    description:
      "Return the stable profile id of this connection. The id stays the same after refresh. A different instance or workspace has a different id.",
    scope: "grant",
    inputSchema: empty,
  },
  {
    name: "get_instance_status",
    description:
      "Return the stored status of the granted instance. This call does not wake customer compute.",
    scope: "grant",
    inputSchema: empty,
  },
];

export const GATEWAY_MCP_TOOLS: GatewayMcpTool[] = [...GATEWAY_LOCAL_TOOLS, ...GATEWAY_INSTANCE_TOOLS];

export function gatewayMcpTool(name: string): GatewayMcpTool | undefined {
  return GATEWAY_MCP_TOOLS.find((item) => item.name === name);
}

/** Tools that a grant can list. Local tools stay available for every grant. */
export function gatewayToolsForScopes(
  scopes: readonly string[],
  workspaceRole?: string,
): GatewayMcpTool[] {
  return GATEWAY_MCP_TOOLS.filter((item) => gatewayToolAllowed(item.name, scopes, workspaceRole));
}

export function gatewayToolAllowed(
  name: string,
  scopes: readonly string[],
  workspaceRole: string | undefined,
): boolean {
  const tool = gatewayMcpTool(name);
  if (!tool) return false;
  if (tool.scope === "grant") return true;
  if (!scopes.includes(tool.scope)) return false;
  if ((tool.scope === "dashboard:write" || tool.scope === "dataset:export") && workspaceRole === "viewer") {
    return false;
  }
  return true;
}
