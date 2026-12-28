import { randomBytes } from "node:crypto";
import type {
  DashboardWidget,
  DatasetSourceRef,
  DatasetVisibility,
  ExportPreference,
  MergeQuality,
  MergePlan,
  MergeSpec,
  MergedColumn,
  PublicUser,
  UserRole,
  WorkspaceMemberRole,
} from "@dash/core";
import { MongoClient, type Collection, type Db } from "mongodb";
import { getEnv } from "./env.ts";
import { explainDatabaseError } from "./mongo-error.ts";
import { ServerClosingError, isServerClosing, onServerClose } from "./shutdown.ts";

export interface UserDoc {
  _id: string;
  email: string;
  name: string;
  role: PublicUser["role"];
  passwordHash: string;
  createdAt: string;
  /** Absent on older documents. Those accounts are active. */
  accountState?: "active" | "pending";
  /** True after this account starts the first-admin claim. */
  bootstrapClaim?: boolean;
}

export interface SessionDoc {
  _id: string;
  userId: string;
  tokenHash: string;
  expiresAt: string;
  createdAt: string;
}

export interface ApiTokenDoc {
  workspaceId: string;
  _id: string;
  userId: string;
  name: string;
  tokenHash: string;
  prefix: string;
  scopes: string[];
  /** The record stops working at this time. For an OAuth agent, each refresh moves it forward. */
  expiresAt: string | null;
  lastUsedAt: string | null;
  revokedAt: string | null;
  createdAt: string;
  /** Absent on older documents. Those records are static tokens. */
  kind?: "token" | "oauth";
  /** Only a static token of an API user has this value. The token stops when that API user is deleted. */
  apiUserId?: string;
  /** OAuth agents only. The client that received the tokens. */
  clientId?: string;
  clientName?: string;
  /** Agent role. A missing value reads as Data Analyst. */
  refreshRole?: "data_analyst" | "data_management";
  /** OAuth agents only. SHA-256 of the current refresh token. */
  refreshTokenHash?: string;
  /** OAuth agents only. The current access token stops working at this time. */
  accessTokenExpiresAt?: string;
}

/**
 * A named identity for a script or service. It holds one or more `api_tokens`
 * records, so a service can rotate its token. It acts as its owner, limited to
 * its scopes and its workspace.
 */
export interface ApiUserDoc {
  /** `legacy-<token id>` for an API user adopted from an older token. */
  _id: string;
  /** Null when the adopted token had no workspace. */
  workspaceId: string | null;
  ownerId: string;
  name: string;
  scopes: Array<"read" | "write">;
  createdAt: string;
  updatedAt: string;
  /** A deleted API user stays in the collection. Its tokens stop at once. */
  deletedAt: string | null;
}

/** A client that registered through OAuth dynamic client registration (RFC 7591). */
export interface OAuthClientDoc {
  /** The `client_id`. */
  _id: string;
  name: string;
  redirectUris: string[];
  tokenEndpointAuthMethod: "none" | "client_secret_post" | "client_secret_basic";
  /** SHA-256 of the client secret. Null for a public client. */
  secretHash: string | null;
  createdAt: string;
}

/** A single-use authorization code. The code itself is never stored. */
export interface OAuthCodeDoc {
  _id: string;
  codeHash: string;
  clientId: string;
  /** The agent record that the code gives tokens for. */
  tokenId: string;
  redirectUri: string;
  codeChallenge: string;
  /** A Date, so that the TTL index can delete old codes. */
  expiresAt: Date;
  usedAt: string | null;
  createdAt: string;
}

export interface InvitationDoc {
  _id: string;
  email: string;
  role: UserRole;
  /** SHA-256 of the link token. The token itself is shown once and never stored. */
  tokenHash: string;
  status: "pending" | "accepted" | "revoked";
  invitedBy: string;
  createdAt: string;
  expiresAt: string;
  acceptedAt: string | null;
  acceptedBy: string | null;
  revokedAt: string | null;
}

export interface SettingsDoc {
  _id: "organization";
  name: string;
  allowRegistration: boolean;
  /** Older documents have no domain list. */
  allowedEmailDomains?: string[];
}

export interface DataSourceDoc {
  _id: string;
  name: string;
  kind: string;
  description: string;
  configEncrypted: string;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
  /**
   * The workspace that owns this source.
   * Older documents omit it. Dash then uses the creator personal workspace.
   */
  workspaceId?: string;
}

/** A merged dataset. The rows live in `dataset_rows`. */
export interface DatasetDoc {
  _id: string;
  workspaceId: string;
  name: string;
  description: string;
  origin: "merged";
  schema: MergedColumn[];
  rowCount: number;
  truncated: boolean;
  prompt: string | null;
  spec: MergeSpec | MergePlan | null;
  sources: DatasetSourceRef[];
  /** Present when the merge run stored quality facts. */
  quality?: MergeQuality;
  createdBy: string;
  createdAt: string;
  /** Who can see the dataset. An older document has no value. Dash reads that as `workspace`. */
  visibility?: DatasetVisibility;
  /**
   * When true, a source-update event can queue a refresh.
   * An older document has no value. Dash reads that as false.
   */
  auto_refresh_on_source_update?: boolean;
  /** The snapshot that reads use. An older document has no value. */
  currentSnapshotId?: string;
  /** Good snapshot ids, oldest first. Dash keeps at most 3. */
  snapshotIds?: string[];
}

/** One group of rows for a dataset. `index` is the group number from zero. */
export interface DatasetRowChunkDoc {
  _id: string;
  datasetId: string;
  workspaceId: string;
  index: number;
  rows: Record<string, unknown>[];
  /** The snapshot that owns this group. An older document has no value. */
  snapshotId?: string;
}

export interface DashboardDoc {
  workspaceId: string;
  _id: string;
  name: string;
  description: string;
  widgets: DashboardWidget[];
  createdBy: string;
  createdAt: string;
  updatedAt: string;
  /** Each update raises this number. A conditional append compares it. Older documents do not have it. */
  version?: number;
}

let client: MongoClient | undefined;
let database: Db | undefined;
let connectTask: Promise<Db> | undefined;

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

async function ensureIndexes(db: Db): Promise<void> {
  await migrateRefreshJobIndexes(db);
  await Promise.all([
    db.collection("workspaces").createIndex({ ownerId: 1 }, {
      unique: true,
      name: "personal_workspace_owner",
      partialFilterExpression: { kind: "personal" },
    }),
    db.collection("workspaces").createIndex({ "members.userId": 1 }, { name: "workspace_members" }),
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
    db.collection("agent_credentials").createIndex({ secretHash: 1 }, { unique: true, name: "agent_credentials_secret" }),
    db.collection("agent_credentials").createIndex(
      { workspaceId: 1, userId: 1, revokedAt: 1 },
      { name: "agent_credentials_owner" },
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

let generation = 0;

/** Indexes create the database. A write probe rejects roles such as dbAdmin that cannot insert. */
async function assertWritable(db: Db): Promise<void> {
  const users = db.collection<{
    _id: string;
    email: string;
    name: string;
    role: string;
    passwordHash: string;
    createdAt: string;
  }>("users");
  const id = `dash-probe-${randomBytes(8).toString("hex")}`;
  let inserted = false;
  try {
    await users.insertOne({
      _id: id,
      email: `${id}@probe.invalid`,
      name: "probe",
      role: "member",
      passwordHash: "probe",
      createdAt: new Date().toISOString(),
    });
    inserted = true;
  } finally {
    if (inserted) {
      await users.deleteOne({ _id: id }).catch(() => undefined);
    }
  }
}

async function open(gen: number): Promise<Db> {
  const { mongoUri, databaseName, authSource } = getEnv();
  const next = new MongoClient(mongoUri, {
    serverSelectionTimeoutMS: 5_000,
    appName: "dash",
    ...(authSource ? { authSource } : {}),
  });
  let published = false;
  try {
    await next.connect();
    const db = next.db(databaseName);
    await ensureIndexes(db);
    await assertWritable(db);
    if (generation !== gen) {
      throw new Error("Database connection closed");
    }
    client = next;
    database = db;
    if (generation !== gen) {
      client = undefined;
      database = undefined;
      throw new Error("Database connection closed");
    }
    published = true;
    return db;
  } catch (error) {
    if (!published) {
      await next.close().catch(() => undefined);
    }
    throw explainDatabaseError(error, databaseName);
  }
}

export function getDb(): Promise<Db> {
  if (isServerClosing()) {
    return Promise.reject(new ServerClosingError());
  }
  if (database) {
    return Promise.resolve(database);
  }
  if (!connectTask) {
    const gen = generation;
    connectTask = open(gen).catch((error: unknown) => {
      if (generation === gen) {
        connectTask = undefined;
      }
      throw error;
    });
  }
  return connectTask;
}

/** Drop the current database. Used by tests so one cluster can host isolated app databases. */
export async function dropDb(): Promise<void> {
  if (!database) {
    return;
  }
  await database.dropDatabase();
}

export async function closeDb(): Promise<void> {
  generation += 1;
  const current = client;
  client = undefined;
  database = undefined;
  connectTask = undefined;
  await current?.close();
}

onServerClose(closeDb);

export type DatabaseCheck =
  | { ok: true }
  | { ok: false; message: string };

/** Confirm the cached app database accepts commands. Drops a failed client so the next check reconnects. */
export async function checkDatabase(): Promise<DatabaseCheck> {
  try {
    const db = await getDb();
    const result = await db.command({ ping: 1 });
    if (result.ok !== 1) {
      await closeDb();
      return {
        ok: false,
        message: "Database probe returned an unexpected result",
      };
    }
    return { ok: true };
  } catch (error) {
    await closeDb().catch(() => undefined);
    const message =
      error instanceof Error ? error.message : "Database unavailable";
    return { ok: false, message };
  }
}

export function nowIso(): string {
  return new Date().toISOString();
}

export async function users(): Promise<Collection<UserDoc>> {
  return (await getDb()).collection<UserDoc>("users");
}

export async function sessions(): Promise<Collection<SessionDoc>> {
  return (await getDb()).collection<SessionDoc>("sessions");
}

export async function apiTokens(): Promise<Collection<ApiTokenDoc>> {
  return (await getDb()).collection<ApiTokenDoc>("api_tokens");
}

export async function apiUsers(): Promise<Collection<ApiUserDoc>> {
  return (await getDb()).collection<ApiUserDoc>("api_users");
}

export async function oauthClients(): Promise<Collection<OAuthClientDoc>> {
  return (await getDb()).collection<OAuthClientDoc>("oauth_clients");
}

export async function oauthCodes(): Promise<Collection<OAuthCodeDoc>> {
  return (await getDb()).collection<OAuthCodeDoc>("oauth_codes");
}

export async function invitations(): Promise<Collection<InvitationDoc>> {
  return (await getDb()).collection<InvitationDoc>("invitations");
}

export async function organizationSettings(): Promise<Collection<SettingsDoc>> {
  return (await getDb()).collection<SettingsDoc>("settings");
}

export async function dataSources(): Promise<Collection<DataSourceDoc>> {
  return (await getDb()).collection<DataSourceDoc>("data_sources");
}

export async function dashboards(): Promise<Collection<DashboardDoc>> {
  return (await getDb()).collection<DashboardDoc>("dashboards");
}

export async function datasets(): Promise<Collection<DatasetDoc>> {
  return (await getDb()).collection<DatasetDoc>("datasets");
}

export async function datasetRows(): Promise<Collection<DatasetRowChunkDoc>> {
  return (await getDb()).collection<DatasetRowChunkDoc>("dataset_rows");
}

export interface SchemaSnapshotDoc {
  _id: string;
  workspaceId: string;
  subjectKind: "source" | "dataset";
  sourceId?: string;
  datasetId?: string;
  schemaHash: string;
  sampleBased: boolean;
  truncated: boolean;
  canonical: string;
  createdAt: string;
  expireAt: Date;
}

export interface DependencyEdgeDoc {
  _id: string;
  workspaceId: string;
  fromKind: "source" | "dataset" | "chart" | "dashboard";
  fromId: string;
  toKind: "source" | "dataset" | "chart" | "dashboard";
  toId: string;
  resource: string;
  updatedAt: string;
}

export async function schemaSnapshots(): Promise<Collection<SchemaSnapshotDoc>> {
  return (await getDb()).collection<SchemaSnapshotDoc>("schema_snapshots");
}

export async function dependencyEdges(): Promise<Collection<DependencyEdgeDoc>> {
  return (await getDb()).collection<DependencyEdgeDoc>("dependency_edges");
}

export interface RefreshPolicyDoc {
  _id: string;
  workspaceId: string;
  datasetId: string;
  autoRefreshOnSourceUpdate: boolean;
  watermarkColumn: string | null;
  schemaHash: string | null;
  dataHash: string | null;
  definitionHash: string | null;
  chartHashes: Record<string, string>;
  currentSnapshotId: string | null;
  createdAt: string;
  updatedAt: string;
  updatedBy: string;
}

export type RefreshJobKind = "detect_source" | "refresh_dataset" | "refresh_widget";
export type RefreshJobStatus = "queued" | "leased" | "succeeded" | "failed" | "cancelled";
export type RefreshTrigger = "manual" | "schedule" | "source_update" | "tick";

export interface RefreshJobDoc {
  _id: string;
  workspaceId: string;
  datasetId: string | null;
  sourceId: string | null;
  widgetId: string | null;
  kind: RefreshJobKind;
  status: RefreshJobStatus;
  idempotencyKey: string;
  leaseOwner: string | null;
  leaseUntil: string | null;
  attempt: number;
  nextAttemptAt: string;
  trigger: RefreshTrigger;
  actorUserId: string | null;
  credentialId: string | null;
  createdAt: string;
  updatedAt: string;
  finishedAt: string | null;
  errorCode?: string | null;
  /** Failure stage. An older document has no value. */
  errorStage?: string | null;
  /** Safe stage and message. The text has no host, URI, credential, or row value. */
  errorDetail?: string | null;
}

export interface RefreshExecutionDoc {
  _id: "refresh_execution";
  enabled?: boolean;
}

export interface WidgetSnapshotDoc {
  _id: string;
  workspaceId: string;
  dashboardId: string;
  widgetId: string;
  snapshotId: string;
  rows: Record<string, unknown>[];
  savedAt: string;
  createdAt: string;
}

export async function refreshPolicies(): Promise<Collection<RefreshPolicyDoc>> {
  return (await getDb()).collection<RefreshPolicyDoc>("refresh_policies");
}

export async function refreshJobsV2(): Promise<Collection<RefreshJobDoc>> {
  return (await getDb()).collection<RefreshJobDoc>("refresh_jobs_v2");
}

export async function refreshExecutionControl(): Promise<Collection<RefreshExecutionDoc>> {
  return (await getDb()).collection<RefreshExecutionDoc>("settings");
}

export async function widgetSnapshots(): Promise<Collection<WidgetSnapshotDoc>> {
  return (await getDb()).collection<WidgetSnapshotDoc>("widget_snapshots");
}

export interface AgentCredentialDoc {
  _id: string;
  workspaceId: string;
  userId: string;
  name: string;
  secretHash: string;
  prefix: string;
  toolScopes: string[];
  role: "data_analyst" | "data_management";
  expiresAt: string | null;
  revokedAt: string | null;
  lastUsedAt: string | null;
  createdAt: string;
}

export interface RefreshScheduleDoc {
  _id: string;
  workspaceId: string;
  datasetId: string;
  timezone: string;
  cron: string;
  enabled: boolean;
  nextRunAt: string;
  lastRunAt: string | null;
  /** Set only after a successful refresh. An older document has no value. */
  lastRefreshAt?: string | null;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
  kind?: string;
  intervalMinutes?: number | null;
  groupId?: string | null;
  lastDueAt?: string | null;
}

export interface RefreshHistoryDoc {
  _id: string;
  workspaceId: string;
  datasetId: string;
  jobId: string;
  schemaHash: string | null;
  dataHash: string | null;
  definitionHash: string | null;
  snapshotId: string | null;
  rowCount: number | null;
  status: string;
  createdAt: string;
  /** Failure stage. An older document has no value. */
  errorStage?: string | null;
  errorDetail?: string | null;
}

export interface RefreshAuditDoc {
  _id: string;
  workspaceId: string;
  actorUserId: string;
  credentialId: string | null;
  action: string;
  targetKind: string;
  targetId: string;
  result: string;
  code: string | null;
  createdAt: string;
  detail?: string | null;
}

export async function agentCredentials(): Promise<Collection<AgentCredentialDoc>> {
  return (await getDb()).collection<AgentCredentialDoc>("agent_credentials");
}

export async function refreshSchedules(): Promise<Collection<RefreshScheduleDoc>> {
  return (await getDb()).collection<RefreshScheduleDoc>("refresh_schedules");
}

export async function refreshHistory(): Promise<Collection<RefreshHistoryDoc>> {
  return (await getDb()).collection<RefreshHistoryDoc>("refresh_history");
}

export async function refreshAudit(): Promise<Collection<RefreshAuditDoc>> {
  return (await getDb()).collection<RefreshAuditDoc>("refresh_audit");
}

export interface WorkspaceDoc {
  _id: string;
  name: string;
  kind: "personal" | "shared";
  ownerId: string | null;
  members: Array<{ userId: string; role: WorkspaceMemberRole }>;
  createdAt: string;
  /** The export destination for each member of the workspace. Older documents omit it. */
  exportPreference?: ExportPreference | null;
}

export async function workspaces(): Promise<Collection<WorkspaceDoc>> {
  return (await getDb()).collection<WorkspaceDoc>("workspaces");
}
