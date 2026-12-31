import type { Db, IndexDescription } from "mongodb";

/** The collections of the settings database: access, credentials, and organization settings. */
export const SETTINGS_COLLECTIONS = [
  "settings",
  "users",
  "sessions",
  "api_tokens",
  "api_users",
  "agent_credentials",
  "oauth_clients",
  "oauth_codes",
  "invitations",
  "owner_invites",
  "email_tokens",
  "rate_limits",
  "workspaces",
  "data_sources",
] as const;

/** The collections of the data database. A dashboard is data, because a widget can store result rows. */
export const DATA_COLLECTIONS = [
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

export type SettingsCollection = (typeof SETTINGS_COLLECTIONS)[number];
export type DataCollection = (typeof DATA_COLLECTIONS)[number];

/** Each database holds its identity here. The record stops a start on the wrong database. */
export const IDENTITY_COLLECTION = "dash_identity";

async function migrateRefreshJobIndexes(db: Db): Promise<void> {
  const collection = db.collection("refresh_jobs_v2");
  const indexes = await collection.indexes().catch(() => []);
  const idempotency = indexes.find((index) => index.name === "refresh_jobs_v2_idempotency");
  if (idempotency && !idempotency.partialFilterExpression) {
    await collection.dropIndex("refresh_jobs_v2_idempotency");
  }
  const datasetLeased = indexes.find((index) => index.name === "refresh_jobs_v2_dataset_leased");
  if (datasetLeased && datasetLeased.key && !("workspaceId" in datasetLeased.key)) {
    await collection.dropIndex("refresh_jobs_v2_dataset_leased");
  }
  const sourceLeased = indexes.find((index) => index.name === "refresh_jobs_v2_source_leased");
  if (sourceLeased && sourceLeased.key && !("workspaceId" in sourceLeased.key)) {
    await collection.dropIndex("refresh_jobs_v2_source_leased");
  }
}

async function migrateDatasetRowIndex(db: Db): Promise<void> {
  const collection = db.collection("dataset_rows");
  const indexes = await collection.indexes().catch(() => []);
  if (indexes.some((index) => index.name === "dataset_row_chunks")) {
    await collection.dropIndex("dataset_row_chunks");
  }
  await collection.createIndex(
    { datasetId: 1, snapshotId: 1, index: 1 },
    { unique: true, name: "dataset_row_snapshot_chunks" },
  );
}

/** Create the indexes of the settings database. */
export async function ensureSettingsIndexes(db: Db): Promise<void> {
  await createIndexes(db, [
    index("workspaces", { ownerId: 1 }, {
      unique: true,
      name: "personal_workspace_owner",
      partialFilterExpression: { kind: "personal" },
    }),
    index("workspaces", { "members.userId": 1 }, { name: "workspace_members" }),
    index("agent_credentials", { secretHash: 1 }, { unique: true, name: "agent_credentials_secret" }),
    index("agent_credentials",
      { workspaceId: 1, userId: 1, revokedAt: 1 },
      { name: "agent_credentials_owner" },
    ),
    index("users", { email: 1 }, { unique: true, name: "users_email" }),
    index("sessions",
      { tokenHash: 1 },
      { unique: true, name: "sessions_token_hash" },
    ),
    index("sessions", { userId: 1 }, { name: "sessions_user" }),
    index("api_tokens",
      { tokenHash: 1 },
      { unique: true, name: "api_tokens_token_hash" },
    ),
    index("api_tokens", { userId: 1 }, { name: "api_tokens_user" }),
    index("api_tokens",
      { apiUserId: 1 },
      { name: "api_tokens_api_user", partialFilterExpression: { apiUserId: { $type: "string" } } },
    ),
    index("api_users", { ownerId: 1, createdAt: -1 }, { name: "api_users_owner" }),
    index("api_tokens",
      { refreshTokenHash: 1 },
      {
        unique: true,
        name: "api_tokens_refresh_token_hash",
        partialFilterExpression: { refreshTokenHash: { $type: "string" } },
      },
    ),
    index("oauth_codes",
      { codeHash: 1 },
      { unique: true, name: "oauth_codes_code_hash" },
    ),
    index("oauth_codes",
      { expiresAt: 1 },
      { expireAfterSeconds: 0, name: "oauth_codes_expiry" },
    ),
    index("invitations",
      { tokenHash: 1 },
      { unique: true, name: "invitations_token_hash" },
    ),
    // One open invitation per email. Re-inviting replaces it instead of adding another link.
    index("invitations",
      { email: 1 },
      {
        unique: true,
        name: "invitations_pending_email",
        partialFilterExpression: { status: "pending" },
      },
    ),
    index("owner_invites", { tokenHash: 1 }, { unique: true, name: "owner_invites_hash" }),
    ...EMAIL_INDEXES,
  ]);
}

/** Create the indexes of the data database. */
export async function ensureDataIndexes(db: Db): Promise<void> {
  await migrateRefreshJobIndexes(db);
  await migrateDatasetRowIndex(db);
  await createIndexes(db, [
    index("dashboards", { workspaceId: 1, updatedAt: -1 }, { name: "workspace_dashboards" }),
    index("datasets", { workspaceId: 1, createdAt: -1 }, { name: "workspace_datasets" }),
    index("datasets", { "visibility.kind": 1, createdAt: -1 }, { name: "dataset_visibility" }),
    index("datasets", { "visibility.userIds": 1 }, { name: "dataset_people" }),
    index("schema_snapshots",
      { workspaceId: 1, sourceId: 1, createdAt: -1 },
      { name: "schema_snapshots_source" },
    ),
    index("schema_snapshots",
      { workspaceId: 1, datasetId: 1, createdAt: -1 },
      { name: "schema_snapshots_dataset" },
    ),
    index("schema_snapshots",
      { workspaceId: 1, subjectKind: 1, sourceId: 1, datasetId: 1, schemaHash: 1 },
      { unique: true, name: "schema_snapshots_hash" },
    ),
    index("schema_snapshots",
      { expireAt: 1 },
      { expireAfterSeconds: 0, name: "schema_snapshots_ttl" },
    ),
    index("dependency_edges",
      { workspaceId: 1, fromKind: 1, fromId: 1, toKind: 1, toId: 1, resource: 1 },
      { unique: true, name: "dependency_edges_unique" },
    ),
    index("dependency_edges",
      { workspaceId: 1, fromKind: 1, fromId: 1 },
      { name: "dependency_edges_from" },
    ),
    index("dependency_edges",
      { workspaceId: 1, toKind: 1, toId: 1 },
      { name: "dependency_edges_to" },
    ),
    index("refresh_policies",
      { workspaceId: 1, datasetId: 1 },
      { unique: true, name: "refresh_policies_dataset" },
    ),
    index("refresh_policies",
      { workspaceId: 1, updatedAt: -1 },
      { name: "refresh_policies_updated" },
    ),
    index("refresh_jobs_v2",
      { idempotencyKey: 1 },
      {
        unique: true,
        name: "refresh_jobs_v2_idempotency",
        partialFilterExpression: { status: { $in: ["queued", "leased"] } },
      },
    ),
    index("refresh_jobs_v2",
      { status: 1, nextAttemptAt: 1, leaseUntil: 1 },
      { name: "refresh_jobs_v2_claim" },
    ),
    index("refresh_jobs_v2",
      { workspaceId: 1, createdAt: -1 },
      { name: "refresh_jobs_v2_workspace" },
    ),
    index("refresh_jobs_v2", { datasetId: 1, status: 1 }, { name: "refresh_jobs_v2_dataset" }),
    index("refresh_jobs_v2",
      { workspaceId: 1, datasetId: 1, trigger: 1 },
      {
        unique: true,
        name: "refresh_jobs_v2_active_target",
        partialFilterExpression: { status: { $in: ["queued", "leased"] }, datasetId: { $type: "string" } },
      },
    ),
    index("refresh_jobs_v2",
      { workspaceId: 1 },
      {
        unique: true,
        name: "refresh_jobs_v2_workspace_leased",
        partialFilterExpression: { status: "leased" },
      },
    ),
    index("refresh_jobs_v2",
      { workspaceId: 1, datasetId: 1 },
      {
        unique: true,
        name: "refresh_jobs_v2_dataset_leased",
        partialFilterExpression: { status: "leased", datasetId: { $type: "string" } },
      },
    ),
    index("refresh_jobs_v2",
      { workspaceId: 1, sourceId: 1 },
      {
        unique: true,
        name: "refresh_jobs_v2_source_leased",
        partialFilterExpression: { status: "leased", sourceId: { $type: "string" } },
      },
    ),
    index("widget_snapshots",
      { workspaceId: 1, widgetId: 1, createdAt: -1 },
      { name: "widget_snapshots_widget" },
    ),
    index("refresh_schedules",
      { workspaceId: 1, datasetId: 1 },
      { unique: true, name: "refresh_schedules_dataset" },
    ),
    index("refresh_schedules",
      { enabled: 1, nextRunAt: 1 },
      { name: "refresh_schedules_due" },
    ),
    index("refresh_history",
      { workspaceId: 1, datasetId: 1, createdAt: -1 },
      { name: "refresh_history_dataset" },
    ),
    index("refresh_audit", { workspaceId: 1, createdAt: -1 }, { name: "refresh_audit_workspace" }),
  ]);
}

/** Create the indexes of the organization registry and the operator area. */
export async function ensureControlIndexes(db: Db): Promise<void> {
  await createIndexes(db, [
    index("organizations", { nameKey: 1 }, { unique: true, name: "organizations_name" }),
    // One index over both names. No database can belong to two organizations.
    index("organizations", { databases: 1 }, { unique: true, name: "organizations_databases" }),
    index("organizations",
      { main: 1 },
      { unique: true, name: "organizations_main", partialFilterExpression: { main: true } },
    ),
    index("operators", { email: 1 }, { unique: true, name: "operators_email" }),
    index("operator_sessions", { expiresAt: 1 }, { expireAfterSeconds: 0, name: "operator_sessions_expiry" }),
    index("operator_invites", { expiresAt: 1 }, { expireAfterSeconds: 0, name: "operator_invites_expiry" }),
    index("operator_audit", { at: -1 }, { name: "operator_audit_time" }),
  ]);
}

/** Create the indexes of the accounts database. */
export async function ensureAccountsIndexes(db: Db): Promise<void> {
  await createIndexes(db, [
    index("accounts", { email: 1 }, { unique: true, name: "accounts_email" }),
    index("sessions", { tokenHash: 1 }, { unique: true, name: "sessions_token_hash" }),
    index("sessions", { userId: 1 }, { name: "sessions_user" }),
    index("oauth_clients", { unusedUntil: 1 }, { expireAfterSeconds: 0, name: "oauth_clients_unused" }),
    index("memberships", { accountId: 1 }, { name: "memberships_account" }),
    ...EMAIL_INDEXES,
  ]);
}

type NamedIndex = [collection: string, description: IndexDescription];

function index(collection: string, key: IndexDescription["key"], options: Omit<IndexDescription, "key">): NamedIndex {
  return [collection, { key, ...options }];
}

/** The settings database of one organization and the accounts database both have these collections. */
const EMAIL_INDEXES: NamedIndex[] = [
  index("email_tokens", { accountId: 1 }, { name: "email_tokens_account" }),
  index("email_tokens", { expiresAt: 1 }, { expireAfterSeconds: 0, name: "email_tokens_expiry" }),
  index("rate_limits", { expiresAt: 1 }, { expireAfterSeconds: 0, name: "rate_limits_expiry" }),
];

/**
 * Create the indexes with one command for each collection. MongoDB builds only
 * three indexes at a time, so one command for each index makes a slow queue.
 */
async function createIndexes(db: Db, indexes: NamedIndex[]): Promise<void> {
  const groups = Map.groupBy(indexes, ([collection]) => collection);
  await Promise.all(
    [...groups].map(([collection, rows]) => db.collection(collection).createIndexes(rows.map(([, row]) => row))),
  );
}
