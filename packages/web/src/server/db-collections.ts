import type { Db } from "mongodb";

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
  await Promise.all([
    db.collection("workspaces").createIndex({ ownerId: 1 }, {
      unique: true,
      name: "personal_workspace_owner",
      partialFilterExpression: { kind: "personal" },
    }),
    db.collection("workspaces").createIndex({ "members.userId": 1 }, { name: "workspace_members" }),
    db.collection("agent_credentials").createIndex({ secretHash: 1 }, { unique: true, name: "agent_credentials_secret" }),
    db.collection("agent_credentials").createIndex(
      { workspaceId: 1, userId: 1, revokedAt: 1 },
      { name: "agent_credentials_owner" },
    ),
    db.collection("users").createIndex({ email: 1 }, { unique: true, name: "users_email" }),
    db.collection("sessions").createIndex(
      { tokenHash: 1 },
      { unique: true, name: "sessions_token_hash" },
    ),
    db.collection("sessions").createIndex({ userId: 1 }, { name: "sessions_user" }),
    db.collection("api_tokens").createIndex(
      { tokenHash: 1 },
      { unique: true, name: "api_tokens_token_hash" },
    ),
    db.collection("api_tokens").createIndex({ userId: 1 }, { name: "api_tokens_user" }),
    db.collection("api_tokens").createIndex(
      { apiUserId: 1 },
      { name: "api_tokens_api_user", partialFilterExpression: { apiUserId: { $type: "string" } } },
    ),
    db.collection("api_users").createIndex({ ownerId: 1, createdAt: -1 }, { name: "api_users_owner" }),
    db.collection("api_tokens").createIndex(
      { refreshTokenHash: 1 },
      {
        unique: true,
        name: "api_tokens_refresh_token_hash",
        partialFilterExpression: { refreshTokenHash: { $type: "string" } },
      },
    ),
    db.collection("oauth_codes").createIndex(
      { codeHash: 1 },
      { unique: true, name: "oauth_codes_code_hash" },
    ),
    db.collection("oauth_codes").createIndex(
      { expiresAt: 1 },
      { expireAfterSeconds: 0, name: "oauth_codes_expiry" },
    ),
    db.collection("invitations").createIndex(
      { tokenHash: 1 },
      { unique: true, name: "invitations_token_hash" },
    ),
    // One open invitation per email. Re-inviting replaces it instead of adding another link.
    db.collection("invitations").createIndex(
      { email: 1 },
      {
        unique: true,
        name: "invitations_pending_email",
        partialFilterExpression: { status: "pending" },
      },
    ),
    db.collection("owner_invites").createIndex({ tokenHash: 1 }, { unique: true, name: "owner_invites_hash" }),
  ]);
}

/** Create the indexes of the data database. */
export async function ensureDataIndexes(db: Db): Promise<void> {
  await migrateRefreshJobIndexes(db);
  await Promise.all([
    db.collection("dashboards").createIndex({ workspaceId: 1, updatedAt: -1 }, { name: "workspace_dashboards" }),
    db.collection("datasets").createIndex({ workspaceId: 1, createdAt: -1 }, { name: "workspace_datasets" }),
    db.collection("datasets").createIndex({ "visibility.kind": 1, createdAt: -1 }, { name: "dataset_visibility" }),
    db.collection("datasets").createIndex({ "visibility.userIds": 1 }, { name: "dataset_people" }),
    migrateDatasetRowIndex(db),
    db.collection("schema_snapshots").createIndex(
      { workspaceId: 1, sourceId: 1, createdAt: -1 },
      { name: "schema_snapshots_source" },
    ),
    db.collection("schema_snapshots").createIndex(
      { workspaceId: 1, datasetId: 1, createdAt: -1 },
      { name: "schema_snapshots_dataset" },
    ),
    db.collection("schema_snapshots").createIndex(
      { workspaceId: 1, subjectKind: 1, sourceId: 1, datasetId: 1, schemaHash: 1 },
      { unique: true, name: "schema_snapshots_hash" },
    ),
    db.collection("schema_snapshots").createIndex(
      { expireAt: 1 },
      { expireAfterSeconds: 0, name: "schema_snapshots_ttl" },
    ),
    db.collection("dependency_edges").createIndex(
      { workspaceId: 1, fromKind: 1, fromId: 1, toKind: 1, toId: 1, resource: 1 },
      { unique: true, name: "dependency_edges_unique" },
    ),
    db.collection("dependency_edges").createIndex(
      { workspaceId: 1, fromKind: 1, fromId: 1 },
      { name: "dependency_edges_from" },
    ),
    db.collection("dependency_edges").createIndex(
      { workspaceId: 1, toKind: 1, toId: 1 },
      { name: "dependency_edges_to" },
    ),
    db.collection("refresh_policies").createIndex(
      { workspaceId: 1, datasetId: 1 },
      { unique: true, name: "refresh_policies_dataset" },
    ),
    db.collection("refresh_policies").createIndex(
      { workspaceId: 1, updatedAt: -1 },
      { name: "refresh_policies_updated" },
    ),
    db.collection("refresh_jobs_v2").createIndex(
      { idempotencyKey: 1 },
      {
        unique: true,
        name: "refresh_jobs_v2_idempotency",
        partialFilterExpression: { status: { $in: ["queued", "leased"] } },
      },
    ),
    db.collection("refresh_jobs_v2").createIndex(
      { status: 1, nextAttemptAt: 1, leaseUntil: 1 },
      { name: "refresh_jobs_v2_claim" },
    ),
    db.collection("refresh_jobs_v2").createIndex(
      { workspaceId: 1, createdAt: -1 },
      { name: "refresh_jobs_v2_workspace" },
    ),
    db.collection("refresh_jobs_v2").createIndex({ datasetId: 1, status: 1 }, { name: "refresh_jobs_v2_dataset" }),
    db.collection("refresh_jobs_v2").createIndex(
      { workspaceId: 1, datasetId: 1, trigger: 1 },
      {
        unique: true,
        name: "refresh_jobs_v2_active_target",
        partialFilterExpression: { status: { $in: ["queued", "leased"] }, datasetId: { $type: "string" } },
      },
    ),
    db.collection("refresh_jobs_v2").createIndex(
      { workspaceId: 1 },
      {
        unique: true,
        name: "refresh_jobs_v2_workspace_leased",
        partialFilterExpression: { status: "leased" },
      },
    ),
    db.collection("refresh_jobs_v2").createIndex(
      { workspaceId: 1, datasetId: 1 },
      {
        unique: true,
        name: "refresh_jobs_v2_dataset_leased",
        partialFilterExpression: { status: "leased", datasetId: { $type: "string" } },
      },
    ),
    db.collection("refresh_jobs_v2").createIndex(
      { workspaceId: 1, sourceId: 1 },
      {
        unique: true,
        name: "refresh_jobs_v2_source_leased",
        partialFilterExpression: { status: "leased", sourceId: { $type: "string" } },
      },
    ),
    db.collection("widget_snapshots").createIndex(
      { workspaceId: 1, widgetId: 1, createdAt: -1 },
      { name: "widget_snapshots_widget" },
    ),
    db.collection("refresh_schedules").createIndex(
      { workspaceId: 1, datasetId: 1 },
      { unique: true, name: "refresh_schedules_dataset" },
    ),
    db.collection("refresh_schedules").createIndex(
      { enabled: 1, nextRunAt: 1 },
      { name: "refresh_schedules_due" },
    ),
    db.collection("refresh_history").createIndex(
      { workspaceId: 1, datasetId: 1, createdAt: -1 },
      { name: "refresh_history_dataset" },
    ),
    db.collection("refresh_audit").createIndex({ workspaceId: 1, createdAt: -1 }, { name: "refresh_audit_workspace" }),
  ]);
}

/** Create the indexes of the organization registry. */
export async function ensureControlIndexes(db: Db): Promise<void> {
  await Promise.all([
    db.collection("organizations").createIndex({ nameKey: 1 }, { unique: true, name: "organizations_name" }),
    // One index over both names. No database can belong to two organizations.
    db.collection("organizations").createIndex({ databases: 1 }, { unique: true, name: "organizations_databases" }),
    db.collection("organizations").createIndex(
      { main: 1 },
      { unique: true, name: "organizations_main", partialFilterExpression: { main: true } },
    ),
  ]);
}

/** Create the indexes of the accounts database. */
export async function ensureAccountsIndexes(db: Db): Promise<void> {
  await Promise.all([
    db.collection("accounts").createIndex({ email: 1 }, { unique: true, name: "accounts_email" }),
    db.collection("sessions").createIndex({ tokenHash: 1 }, { unique: true, name: "sessions_token_hash" }),
    db.collection("sessions").createIndex({ userId: 1 }, { name: "sessions_user" }),
    db.collection("memberships").createIndex({ accountId: 1 }, { name: "memberships_account" }),
  ]);
}
