import type { Db, IndexDescription } from "mongodb";

/** The collections of the server. Only sign-in, the system area, and the registry use them. */
export const PLATFORM_COLLECTIONS = [
  "organizations",
  "accounts",
  "sessions",
  "email_tokens",
  "rate_limits",
  "oauth_clients",
  "cloud_instance",
  "system_links",
  "system_audit",
] as const;

/** The collections that hold the documents of all organizations. Each document names its organization. */
export const TENANT_COLLECTIONS = [
  "settings",
  "users",
  "api_tokens",
  "api_users",
  "agent_credentials",
  "oauth_codes",
  "invitations",
  "workspaces",
  "data_sources",
  "datasets",
  "dataset_rows",
  "dashboards",
  "widget_snapshots",
  "schema_snapshots",
  "dependency_edges",
  "refresh_policies",
  "refresh_schedules",
  "refresh_jobs_v2",
  "refresh_history",
  "refresh_audit",
] as const;

export type PlatformCollectionName = (typeof PLATFORM_COLLECTIONS)[number];
export type TenantCollectionName = (typeof TENANT_COLLECTIONS)[number];

/** One record in this collection names the layout of the database. */
export const LAYOUT_COLLECTION = "dash_layout";

type NamedIndex = [collection: string, description: IndexDescription];

function index(
  collection: PlatformCollectionName | TenantCollectionName,
  key: IndexDescription["key"],
  options: Omit<IndexDescription, "key">,
): NamedIndex {
  return [collection, { key, ...options }];
}

/** Each query of an organization starts with its id, and so does each index. A unique index is unique in one organization. */
function tenant(
  collection: TenantCollectionName,
  key: Record<string, 1 | -1>,
  options: Omit<IndexDescription, "key">,
): NamedIndex {
  return index(collection, { organizationId: 1, ...key }, options);
}

const TENANT_INDEXES: NamedIndex[] = [
  tenant("workspaces", { ownerId: 1 }, {
    unique: true,
    name: "personal_workspace_owner",
    partialFilterExpression: { kind: "personal" },
  }),
  tenant("workspaces", { "members.userId": 1 }, { name: "workspace_members" }),
  tenant("agent_credentials", { secretHash: 1 }, { unique: true, name: "agent_credentials_secret" }),
  tenant("agent_credentials",
    { workspaceId: 1, userId: 1, revokedAt: 1 },
    { name: "agent_credentials_owner" },
  ),
  tenant("users", { email: 1 }, { unique: true, name: "users_email" }),
  tenant("api_tokens",
    { tokenHash: 1 },
    { unique: true, name: "api_tokens_token_hash" },
  ),
  tenant("api_tokens", { userId: 1 }, { name: "api_tokens_user" }),
  tenant("api_tokens",
    { apiUserId: 1 },
    { name: "api_tokens_api_user", partialFilterExpression: { apiUserId: { $type: "string" } } },
  ),
  tenant("api_users", { ownerId: 1, createdAt: -1 }, { name: "api_users_owner" }),
  tenant("api_tokens",
    { refreshTokenHash: 1 },
    {
      unique: true,
      name: "api_tokens_refresh_token_hash",
      partialFilterExpression: { refreshTokenHash: { $type: "string" } },
    },
  ),
  tenant("oauth_codes",
    { codeHash: 1 },
    { unique: true, name: "oauth_codes_code_hash" },
  ),
  index("oauth_codes",
    { expiresAt: 1 },
    { expireAfterSeconds: 0, name: "oauth_codes_expiry" },
  ),
  tenant("invitations",
    { tokenHash: 1 },
    { unique: true, name: "invitations_token_hash" },
  ),
  // One open invitation per email. Re-inviting replaces it instead of adding another link.
  tenant("invitations",
    { email: 1 },
    {
      unique: true,
      name: "invitations_pending_email",
      partialFilterExpression: { status: "pending" },
    },
  ),
  tenant("dashboards", { workspaceId: 1, updatedAt: -1 }, { name: "workspace_dashboards" }),
  tenant("datasets", { workspaceId: 1, createdAt: -1 }, { name: "workspace_datasets" }),
  tenant("datasets", { "visibility.kind": 1, createdAt: -1 }, { name: "dataset_visibility" }),
  tenant("datasets", { "visibility.userIds": 1 }, { name: "dataset_people" }),
  tenant("schema_snapshots",
    { workspaceId: 1, sourceId: 1, createdAt: -1 },
    { name: "schema_snapshots_source" },
  ),
  tenant("schema_snapshots",
    { workspaceId: 1, datasetId: 1, createdAt: -1 },
    { name: "schema_snapshots_dataset" },
  ),
  tenant("schema_snapshots",
    { workspaceId: 1, subjectKind: 1, sourceId: 1, datasetId: 1, schemaHash: 1 },
    { unique: true, name: "schema_snapshots_hash" },
  ),
  index("schema_snapshots",
    { expireAt: 1 },
    { expireAfterSeconds: 0, name: "schema_snapshots_ttl" },
  ),
  tenant("dependency_edges",
    { workspaceId: 1, fromKind: 1, fromId: 1, toKind: 1, toId: 1, resource: 1 },
    { unique: true, name: "dependency_edges_unique" },
  ),
  tenant("dependency_edges",
    { workspaceId: 1, fromKind: 1, fromId: 1 },
    { name: "dependency_edges_from" },
  ),
  tenant("dependency_edges",
    { workspaceId: 1, toKind: 1, toId: 1 },
    { name: "dependency_edges_to" },
  ),
  tenant("refresh_policies",
    { workspaceId: 1, datasetId: 1 },
    { unique: true, name: "refresh_policies_dataset" },
  ),
  tenant("refresh_policies",
    { workspaceId: 1, updatedAt: -1 },
    { name: "refresh_policies_updated" },
  ),
  tenant("refresh_jobs_v2",
    { idempotencyKey: 1 },
    {
      unique: true,
      name: "refresh_jobs_v2_idempotency",
      partialFilterExpression: { status: { $in: ["queued", "leased"] } },
    },
  ),
  tenant("refresh_jobs_v2",
    { status: 1, nextAttemptAt: 1, leaseUntil: 1 },
    { name: "refresh_jobs_v2_claim" },
  ),
  tenant("refresh_jobs_v2",
    { workspaceId: 1, createdAt: -1 },
    { name: "refresh_jobs_v2_workspace" },
  ),
  tenant("refresh_jobs_v2", { datasetId: 1, status: 1 }, { name: "refresh_jobs_v2_dataset" }),
  tenant("refresh_jobs_v2",
    { workspaceId: 1, datasetId: 1, trigger: 1 },
    {
      unique: true,
      name: "refresh_jobs_v2_active_target",
      partialFilterExpression: { status: { $in: ["queued", "leased"] }, datasetId: { $type: "string" } },
    },
  ),
  tenant("refresh_jobs_v2",
    { workspaceId: 1 },
    {
      unique: true,
      name: "refresh_jobs_v2_workspace_leased",
      partialFilterExpression: { status: "leased" },
    },
  ),
  tenant("refresh_jobs_v2",
    { workspaceId: 1, datasetId: 1 },
    {
      unique: true,
      name: "refresh_jobs_v2_dataset_leased",
      partialFilterExpression: { status: "leased", datasetId: { $type: "string" } },
    },
  ),
  tenant("refresh_jobs_v2",
    { workspaceId: 1, sourceId: 1 },
    {
      unique: true,
      name: "refresh_jobs_v2_source_leased",
      partialFilterExpression: { status: "leased", sourceId: { $type: "string" } },
    },
  ),
  tenant("widget_snapshots",
    { workspaceId: 1, widgetId: 1, createdAt: -1 },
    { name: "widget_snapshots_widget" },
  ),
  tenant("refresh_schedules",
    { workspaceId: 1, datasetId: 1 },
    { unique: true, name: "refresh_schedules_dataset" },
  ),
  tenant("refresh_schedules",
    { enabled: 1, nextRunAt: 1 },
    { name: "refresh_schedules_due" },
  ),
  // The timers read the due work of all organizations with these three.
  index("refresh_schedules", { enabled: 1, nextRunAt: 1, kind: 1, organizationId: 1 }, { name: "refresh_schedules_all" }),
  index("refresh_jobs_v2",
    { status: 1, nextAttemptAt: 1, organizationId: 1 },
    { name: "refresh_jobs_v2_waiting", partialFilterExpression: { status: "queued" } },
  ),
  index("refresh_jobs_v2",
    { status: 1, leaseUntil: 1, organizationId: 1 },
    { name: "refresh_jobs_v2_leases", partialFilterExpression: { status: "leased" } },
  ),
  index("refresh_jobs_v2", { expireAt: 1 }, { expireAfterSeconds: 0, name: "refresh_jobs_v2_ttl" }),
  index("refresh_history", { expireAt: 1 }, { expireAfterSeconds: 0, name: "refresh_history_ttl" }),
  index("refresh_audit", { expireAt: 1 }, { expireAfterSeconds: 0, name: "refresh_audit_ttl" }),
  tenant("refresh_history",
    { workspaceId: 1, datasetId: 1, createdAt: -1 },
    { name: "refresh_history_dataset" },
  ),
  tenant("refresh_audit", { workspaceId: 1, createdAt: -1 }, { name: "refresh_audit_workspace" }),
  tenant("dataset_rows",
    { datasetId: 1, snapshotId: 1, index: 1 },
    { unique: true, name: "dataset_row_snapshot_chunks" },
  ),
  // The removal of an organization uses these two.
  tenant("settings", {}, { name: "settings_organization" }),
  tenant("data_sources", {}, { name: "data_sources_organization" }),
  // This index finds the organizations of one account.
  index("users", { accountId: 1 }, { name: "users_account" }),
];

const PLATFORM_INDEXES: NamedIndex[] = [
  index("organizations", { nameKey: 1 }, { unique: true, name: "organizations_name" }),
  index("system_links", { expiresAt: 1 }, { expireAfterSeconds: 0, name: "system_links_expiry" }),
  index("system_audit", { at: -1, _id: -1 }, { name: "system_audit_time" }),
  index("system_audit", { organizationId: 1, at: -1, _id: -1 }, { name: "system_audit_organization" }),
  index("accounts", { email: 1 }, { unique: true, name: "accounts_email" }),
  index("accounts", { systemAdmin: 1 }, { sparse: true, name: "accounts_system_admin" }),
  index("sessions", { tokenHash: 1 }, { unique: true, name: "sessions_token_hash" }),
  index("sessions", { userId: 1 }, { name: "sessions_user" }),
  index("sessions", { expiresAt: 1 }, { expireAfterSeconds: 0, name: "sessions_expiry" }),
  index("oauth_clients", { unusedUntil: 1 }, { expireAfterSeconds: 0, name: "oauth_clients_unused" }),
  index("email_tokens", { accountId: 1 }, { name: "email_tokens_account" }),
  index("email_tokens", { expiresAt: 1 }, { expireAfterSeconds: 0, name: "email_tokens_expiry" }),
  index("rate_limits", { expiresAt: 1 }, { expireAfterSeconds: 0, name: "rate_limits_expiry" }),
];

/**
 * Create the indexes with one command for each collection. MongoDB builds only
 * three indexes at a time, so one command for each index makes a slow queue.
 */
export async function ensureIndexes(db: Db): Promise<void> {
  const groups = Map.groupBy([...TENANT_INDEXES, ...PLATFORM_INDEXES], ([collection]) => collection);
  await Promise.all(
    [...groups].map(([collection, rows]) => db.collection(collection).createIndexes(rows.map(([, row]) => row))),
  );
}
