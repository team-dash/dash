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
import { MongoClient, MongoServerError, type Collection, type Db, type Document } from "mongodb";
import {
  LAYOUT_COLLECTION,
  PLATFORM_COLLECTIONS,
  TENANT_COLLECTIONS,
  ensureIndexes,
  type PlatformCollectionName,
  type TenantCollectionName,
} from "./db-collections.ts";
import { getEnv } from "./env.ts";
import { explainDatabaseError } from "./mongo-error.ts";
import { ServerClosingError, isServerClosing, onServerClose } from "./shutdown.ts";
import { requireOrganization } from "./tenancy/context.ts";
import { appDatabaseLookup } from "./tenancy/egress.ts";
import { isOrganizationId } from "./tenancy/organization-id.ts";
import { tenantCollection, type TenantCollection } from "./tenancy/tenant-collection.ts";

/** A member of one organization. The account holds the password and proves the identity. */
export interface UserDoc {
  /** The id of the account. */
  _id: string;
  /** The same id. Only the list of the organizations of one account reads this copy. */
  accountId: string;
  email: string;
  name: string;
  role: PublicUser["role"];
  createdAt: string;
  /** Set while an admin removes this member, who then has no access. A started removal can still stop for the last admin. */
  removing?: "started" | "confirmed";
}

export interface SessionDoc {
  _id: string;
  userId: string;
  tokenHash: string;
  /** A Date, so that the TTL index can delete old sessions. */
  expiresAt: Date;
  createdAt: string;
}

/** A single-use link that Dash sent by email. The id is the hash of the token. */
export interface EmailTokenDoc {
  _id: string;
  kind: "verify" | "reset";
  accountId: string;
  /** A Date, so that the TTL index can delete old links. */
  expiresAt: Date;
}

/** The number of attempts in one time window. The id is a hash, so it shows no address. */
export interface RateLimitDoc {
  _id: string;
  count: number;
  expiresAt: Date;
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
  /** A client that no person approved stops at this time. A Date, for the TTL index. */
  unusedUntil?: Date;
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
  /** SHA-256 of the link token. The token itself is never stored. */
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
  allowedEmailDomains: string[];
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

interface ConnectionState {
  generation: number;
  client?: MongoClient;
  database?: Promise<Db>;
}

const STATE = Symbol.for("dash.server.connections");

/** The state is on `globalThis`, so the plugin bundle and the route bundle share one client. */
function state(): ConnectionState {
  const store = globalThis as typeof globalThis & { [STATE]?: ConnectionState };
  store[STATE] ??= { generation: 0 };
  return store[STATE];
}

/** The layout of the database. A server that needs a different layout must not start on it. */
const LAYOUT = 1;

interface LayoutDoc {
  _id: "layout";
  version: number;
  startedAt: string;
}

export class DatabaseLayoutError extends Error {
  constructor(databaseName: string) {
    super(
      `The "${databaseName}" database has data from a different version of Dash. This version does not change it. ` +
        "Use an empty database in MONGODB_URI.",
    );
    this.name = "DatabaseLayoutError";
  }
}

/**
 * Refuse a database with a different layout, and leave it unchanged. The write
 * of the record also rejects a role such as dbAdmin, which cannot insert.
 */
async function confirmLayout(db: Db): Promise<void> {
  await db.createCollection(LAYOUT_COLLECTION).catch((error: unknown) => {
    // The collection stays after the first start.
    if (!(error instanceof MongoServerError) || error.codeName !== "NamespaceExists") throw error;
  });
  // The list comes first. A server that starts at the same time writes the record before its collections.
  const names = new Set((await db.listCollections({}, { nameOnly: true }).toArray()).map(({ name }) => name));
  const layouts = db.collection<LayoutDoc>(LAYOUT_COLLECTION);
  const current = await layouts.findOne({ _id: "layout" });
  // The control plane of Dash Cloud writes `cloud_instance` before the first start.
  const used = [...TENANT_COLLECTIONS, ...PLATFORM_COLLECTIONS].some((name) => name !== "cloud_instance" && names.has(name));
  if (current ? current.version !== LAYOUT : used) throw new DatabaseLayoutError(db.databaseName);
  const record = { version: LAYOUT, startedAt: nowIso() };
  await layouts.updateOne({ _id: "layout" }, { $set: record }, { upsert: true }).catch((error: unknown) => {
    // Two servers can make the record at the same time.
    if (!(error instanceof MongoServerError) || error.code !== 11000) throw error;
  });
}

async function connect(generation: number): Promise<Db> {
  const { mongoUri, databaseName, authSource } = getEnv();
  const client = new MongoClient(mongoUri, {
    serverSelectionTimeoutMS: 5_000,
    appName: "dash",
    // The connection guard recognizes the client of Dash by this function.
    lookup: appDatabaseLookup(),
    ...(authSource ? { authSource } : {}),
  });
  try {
    await client.connect();
    const db = client.db(databaseName);
    await confirmLayout(db);
    await ensureIndexes(db);
    if (state().generation !== generation) throw new Error("Database connection closed");
    state().client = client;
    return db;
  } catch (error) {
    await client.close().catch(() => undefined);
    if (error instanceof DatabaseLayoutError) throw error;
    throw explainDatabaseError(error, databaseName);
  }
}

/**
 * The database of all organizations. This function stays private to this file.
 * A service gets only the documents of its organization from `organizationCollection`.
 */
async function database(): Promise<Db> {
  if (isServerClosing()) throw new ServerClosingError();
  const current = state();
  const { generation } = current;
  current.database ??= connect(generation).catch((error: unknown) => {
    if (current.generation === generation) delete current.database;
    throw error;
  });
  return current.database;
}

/** The documents of the current organization in one collection. With no organization, this is an error. */
export async function organizationCollection<T extends Document>(
  name: TenantCollectionName,
): Promise<TenantCollection<T>> {
  const { id } = requireOrganization();
  return tenantCollection<T>((await database()).collection(name), id);
}

/** A collection that belongs to the server, and not to one organization. */
export async function platformCollection<T extends Document>(name: PlatformCollectionName): Promise<Collection<T>> {
  return (await database()).collection<T>(name);
}

/** The organizations that have this account as a member. */
export async function membershipsOfAccount(
  accountId: string,
): Promise<{ organizationId: string; role: UserRole; active: boolean }[]> {
  const rows = await (await database())
    .collection<UserDoc & { organizationId: string }>("users")
    .find({ accountId })
    .toArray();
  return rows.map(({ organizationId, role, removing }) => ({ organizationId, role, active: removing === undefined }));
}

/** The admins of each organization, or of one organization. */
export async function adminsByOrganization(organizationId?: string): Promise<Map<string, string[]>> {
  if (organizationId !== undefined && !isOrganizationId(organizationId)) throw new Error("The organization id is not valid");
  const rows = await (await database())
    .collection<UserDoc & { organizationId: string }>("users")
    .find({ role: "admin", removing: { $exists: false }, ...(organizationId ? { organizationId } : {}) })
    .project<{ organizationId: string; accountId: string }>({ organizationId: 1, accountId: 1 })
    .toArray();
  const admins = new Map<string, string[]>();
  for (const { organizationId: id, accountId } of rows) admins.set(id, [...(admins.get(id) ?? []), accountId]);
  return admins;
}

/** The earliest value of a time field for each organization. The indexes hold all these fields. */
async function earliest(
  collection: TenantCollectionName,
  filter: Document,
  field: string,
  until?: string,
): Promise<[organizationId: string, time: string][]> {
  const rows = await (await database())
    .collection(collection)
    .aggregate<{ _id: string; time: string }>([
      { $match: { ...filter, [field]: { $gt: "", ...(until ? { $lte: until } : {}) } } },
      { $group: { _id: "$organizationId", time: { $min: `$${field}` } } },
    ])
    .toArray();
  return rows.map(({ _id, time }) => [_id, time]);
}

/**
 * The organizations with a schedule, and the time of the next one. With
 * `until`, only the organizations with a schedule that is due by then. The
 * timers use this, so an organization with no work costs nothing.
 */
export async function scheduleTimes(until?: string): Promise<Map<string, string>> {
  return new Map(await earliest("refresh_schedules", { enabled: true, kind: { $ne: "manual" } }, "nextRunAt", until));
}

/** The same for jobs. A job of a server that stopped runs again after its lease ends. */
export async function jobTimes(until?: string): Promise<Map<string, string>> {
  const [queued, leased] = await Promise.all([
    earliest("refresh_jobs_v2", { status: "queued" }, "nextAttemptAt", until),
    earliest("refresh_jobs_v2", { status: "leased" }, "leaseUntil", until),
  ]);
  const times = new Map(queued);
  for (const [id, time] of leased) if (time < (times.get(id) ?? "~")) times.set(id, time);
  return times;
}

/**
 * Remove the accounts of the people who are only in this organization. Without
 * an organization, an account has no use. A System Admin stays.
 */
async function removeAccountsOnlyIn(db: Db, organizationId: string): Promise<void> {
  const users = db.collection<UserDoc & { organizationId: string }>("users");
  const members = await users.distinct("accountId", { organizationId });
  const elsewhere = await users.distinct("accountId", { accountId: { $in: members }, organizationId: { $ne: organizationId } });
  const ids = await db
    .collection<{ _id: string }>("accounts")
    .distinct("_id", { _id: { $in: members, $nin: elsewhere }, systemAdmin: { $exists: false } });
  await db.collection("sessions").deleteMany({ userId: { $in: ids } });
  await db.collection("email_tokens").deleteMany({ accountId: { $in: ids } });
  await db.collection<{ _id: string }>("accounts").deleteMany({ _id: { $in: ids } });
}

/**
 * Remove all data of one organization. The key goes first, so that the saved
 * connections cannot open again, also when a later step fails. A second call continues.
 */
export async function removeOrganizationData(organizationId: string): Promise<void> {
  if (!isOrganizationId(organizationId)) throw new Error("The organization id is not valid");
  const db = await database();
  await tenantCollection<{ _id: string }>(db.collection("settings"), organizationId).deleteOne({ _id: "data_key" });
  // This step reads the members, so it comes before their removal.
  await removeAccountsOnlyIn(db, organizationId);
  for (const name of TENANT_COLLECTIONS) await db.collection(name).deleteMany({ organizationId });
}

/** Drop the open database. Tests use this, so one cluster can host isolated app databases. */
export async function dropDb(): Promise<void> {
  const db = await state().database?.catch(() => undefined);
  await db?.dropDatabase();
}

export async function closeDb(): Promise<void> {
  const current = state();
  const { client } = current;
  current.generation += 1;
  delete current.client;
  delete current.database;
  await client?.close();
}

onServerClose(closeDb);

export type DatabaseCheck =
  | { ok: true }
  | { ok: false; message: string };

/** Confirm that the database accepts commands. A failed check keeps the client open, and the driver connects again. */
export async function checkDatabase(): Promise<DatabaseCheck> {
  try {
    await (await database()).command({ ping: 1 });
    return { ok: true };
  } catch (error) {
    return { ok: false, message: error instanceof Error ? error.message : "Database unavailable" };
  }
}

/** The time to delete a record that Dash keeps for a number of days. */
export function daysFromNow(days: number, now = Date.now()): Date {
  return new Date(now + days * 24 * 60 * 60 * 1000);
}

export function nowIso(): string {
  return new Date().toISOString();
}

export function users(): Promise<TenantCollection<UserDoc>> {
  return organizationCollection<UserDoc>("users");
}

/** A session belongs to an account, and not to one organization. */
export function sessions(): Promise<Collection<SessionDoc>> {
  return platformCollection<SessionDoc>("sessions");
}

export function emailTokens(): Promise<Collection<EmailTokenDoc>> {
  return platformCollection<EmailTokenDoc>("email_tokens");
}

export function rateLimits(): Promise<Collection<RateLimitDoc>> {
  return platformCollection<RateLimitDoc>("rate_limits");
}

export function apiTokens(): Promise<TenantCollection<ApiTokenDoc>> {
  return organizationCollection<ApiTokenDoc>("api_tokens");
}

export function apiUsers(): Promise<TenantCollection<ApiUserDoc>> {
  return organizationCollection<ApiUserDoc>("api_users");
}

/** A client registers before the person selects an organization. */
export function oauthClients(): Promise<Collection<OAuthClientDoc>> {
  return platformCollection<OAuthClientDoc>("oauth_clients");
}

export function oauthCodes(): Promise<TenantCollection<OAuthCodeDoc>> {
  return organizationCollection<OAuthCodeDoc>("oauth_codes");
}

export function invitations(): Promise<TenantCollection<InvitationDoc>> {
  return organizationCollection<InvitationDoc>("invitations");
}

export function organizationSettings(): Promise<TenantCollection<SettingsDoc>> {
  return organizationCollection<SettingsDoc>("settings");
}

export function dataSources(): Promise<TenantCollection<DataSourceDoc>> {
  return organizationCollection<DataSourceDoc>("data_sources");
}

export function dashboards(): Promise<TenantCollection<DashboardDoc>> {
  return organizationCollection<DashboardDoc>("dashboards");
}

export function datasets(): Promise<TenantCollection<DatasetDoc>> {
  return organizationCollection<DatasetDoc>("datasets");
}

export function datasetRows(): Promise<TenantCollection<DatasetRowChunkDoc>> {
  return organizationCollection<DatasetRowChunkDoc>("dataset_rows");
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

export function schemaSnapshots(): Promise<TenantCollection<SchemaSnapshotDoc>> {
  return organizationCollection<SchemaSnapshotDoc>("schema_snapshots");
}

export function dependencyEdges(): Promise<TenantCollection<DependencyEdgeDoc>> {
  return organizationCollection<DependencyEdgeDoc>("dependency_edges");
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
  /** Set when the job ends. A TTL index then deletes it. */
  expireAt?: Date;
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

export function refreshPolicies(): Promise<TenantCollection<RefreshPolicyDoc>> {
  return organizationCollection<RefreshPolicyDoc>("refresh_policies");
}

export function refreshJobsV2(): Promise<TenantCollection<RefreshJobDoc>> {
  return organizationCollection<RefreshJobDoc>("refresh_jobs_v2");
}

export function refreshExecutionControl(): Promise<TenantCollection<RefreshExecutionDoc>> {
  return organizationCollection<RefreshExecutionDoc>("settings");
}

export function widgetSnapshots(): Promise<TenantCollection<WidgetSnapshotDoc>> {
  return organizationCollection<WidgetSnapshotDoc>("widget_snapshots");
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
  expireAt: Date;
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
  expireAt: Date;
  detail?: string | null;
}

export function agentCredentials(): Promise<TenantCollection<AgentCredentialDoc>> {
  return organizationCollection<AgentCredentialDoc>("agent_credentials");
}

export function refreshSchedules(): Promise<TenantCollection<RefreshScheduleDoc>> {
  return organizationCollection<RefreshScheduleDoc>("refresh_schedules");
}

export function refreshHistory(): Promise<TenantCollection<RefreshHistoryDoc>> {
  return organizationCollection<RefreshHistoryDoc>("refresh_history");
}

export function refreshAudit(): Promise<TenantCollection<RefreshAuditDoc>> {
  return organizationCollection<RefreshAuditDoc>("refresh_audit");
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

export function workspaces(): Promise<TenantCollection<WorkspaceDoc>> {
  return organizationCollection<WorkspaceDoc>("workspaces");
}
