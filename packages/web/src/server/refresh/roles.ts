export const REFRESH_ROLES = ["data_analyst", "data_management"] as const;
export type RefreshRole = (typeof REFRESH_ROLES)[number];

export const REFRESH_ROLE_LABELS: Record<RefreshRole, string> = {
  data_analyst: "Data Analyst",
  data_management: "Data Management",
};

export function isRefreshRole(value: unknown): value is RefreshRole {
  return value === "data_analyst" || value === "data_management";
}

/** A missing role fails closed to Data Analyst. */
export function refreshRoleOf(value: unknown): RefreshRole {
  return value === "data_management" ? "data_management" : "data_analyst";
}

export const ANALYST_TOOLS = [
  "list_data_sources",
  "inspect_schema",
  "get_schema_hash",
  "get_dependency_map",
  "list_datasets",
  "list_charts",
  "get_refresh_policies",
  "get_refresh_status",
  "get_refresh_history",
  "get_refresh_audit",
  "validate_dependencies",
  "report_refresh_issue",
] as const;

export const MANAGEMENT_TOOLS = [
  "set_refresh_schedule",
  "update_dataset_refresh_settings",
  "trigger_source_refresh",
  "trigger_dataset_refresh",
] as const;

export function toolAllowedForRole(tool: string, role: RefreshRole): boolean {
  if ((ANALYST_TOOLS as readonly string[]).includes(tool)) return true;
  if ((MANAGEMENT_TOOLS as readonly string[]).includes(tool)) return role === "data_management";
  return false;
}
