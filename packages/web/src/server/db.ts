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
import { MongoClient, MongoServerError, type Collection, type Db, type Document } from "mongodb";
import { assertDataLocation, confirmDataLocation, markDataRemoved } from "./data-location.ts";
import {
  IDENTITY_COLLECTION,
  ensureAccountsIndexes,
  ensureControlIndexes,
  ensureDataIndexes,
  ensureSettingsIndexes,
  type DataCollection,
  type SettingsCollection,
} from "./db-collections.ts";
import { getEnv, multiTenancyEnabled, type DatabaseTarget } from "./env.ts";
import { explainDatabaseError } from "./mongo-error.ts";
import { ServerClosingError, isServerClosing, onServerClose } from "./shutdown.ts";
import { requireOrganization, type OrganizationRef } from "./tenancy/context.ts";
import { appDatabaseLookup } from "./tenancy/egress.ts";
import { assertSingleInstall } from "./tenancy/install-mode.ts";
import { platformDatabaseName, type PlatformDatabase } from "./tenancy/names.ts";

export interface UserDoc {
  _id: string;
  email: string;
  name: string;
  role: PublicUser["role"];
  passwordHash: string;
  createdAt: string;
  /** Set when the person opened a link that Dash sent to this email. */
  emailVerifiedAt?: string | null;
  /** Set for a person whose account an operator disabled before the return to one organization. */
  disabledAt?: string | null;
  /** Absent on older documents. Those accounts are active. */
  accountState?: "active" | "pending";
  /** Set while an admin removes this member. A started removal can still stop for the last admin. */
  removing?: "started" | "confirmed";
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
  /** True when only the email contained the link. The link then proves the address. */
  emailed?: boolean;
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

type ClientRole = "settings" | "data";

interface OpenDatabases {
  settings: Db;
  data: Db;
}

interface ConnectionState {
  generation: number;
  clients: Partial<Record<ClientRole, Promise<MongoClient>>>;
  connected: Set<MongoClient>;
  /** One entry for each organization, or one entry for a single-organization install. */
  databases: Map<string, Promise<OpenDatabases>>;
  /** The registry database and the accounts database. */
  platform: Map<PlatformDatabase, Promise<Db>>;
}

const STATE = Symbol.for("dash.server.connections");
const SINGLE = "single";

/** The state is on `globalThis`, so the plugin bundle and the route bundle share one client. */
function state(): ConnectionState {
  const store = globalThis as typeof globalThis & { [STATE]?: ConnectionState };
  store[STATE] ??= { generation: 0, clients: {}, connected: new Set(), databases: new Map(), platform: new Map() };
  return store[STATE];
}

/** The first collection creates the database. A write probe rejects roles such as dbAdmin that cannot insert. */
async function assertWritable(db: Db): Promise<void> {
  await db.createCollection(IDENTITY_COLLECTION).catch((error: unknown) => {
    // The collection stays after the first start.
    if (!(error instanceof MongoServerError) || error.codeName !== "NamespaceExists") throw error;
  });
  const probes = db.collection<{ _id: string }>(IDENTITY_COLLECTION);
  const _id = `dash-probe-${randomBytes(8).toString("hex")}`;
  await probes.insertOne({ _id });
  await probes.deleteOne({ _id }).catch(() => undefined);
}

async function connect(role: ClientRole, generation: number): Promise<MongoClient> {
  const { mongoUri, databaseName, authSource, dataDatabase } = getEnv();
  const target: DatabaseTarget =
    role === "data" && dataDatabase ? dataDatabase : { uri: mongoUri, name: databaseName, authSource };
  const client = new MongoClient(target.uri, {
    serverSelectionTimeoutMS: 5_000,
    appName: "dash",
    // The connection guard recognizes the client of Dash by this function.
    lookup: appDatabaseLookup(),
    ...(target.authSource ? { authSource: target.authSource } : {}),
  });
  try {
    await client.connect();
    if (state().generation !== generation) throw new Error("Database connection closed");
    state().connected.add(client);
    return client;
  } catch (error) {
    await client.close().catch(() => undefined);
    throw explainDatabaseError(error, target.name);
  }
}

function clientFor(role: ClientRole): Promise<MongoClient> {
  const current = state();
  const generation = current.generation;
  current.clients[role] ??= connect(role, generation).catch((error: unknown) => {
    if (current.generation === generation) delete current.clients[role];
    throw error;
  });
  return current.clients[role];
}

async function prepare(settings: Db, data: Db): Promise<void> {
  const separate = settings !== data;
  await Promise.all([assertWritable(settings), ...(separate ? [assertWritable(data)] : [])]);
  // Both checks come before the indexes. A wrong database must stay unchanged.
  if (!getEnv().multiTenancy) await assertSingleInstall(settings);
  await confirmDataLocation(settings, data, separate);
  await Promise.all([ensureSettingsIndexes(settings), ensureDataIndexes(data)]);
}

async function openSingle(): Promise<OpenDatabases> {
  const { databaseName, dataDatabase } = getEnv();
  const settings = (await clientFor("settings")).db(databaseName);
  const data = dataDatabase ? (await clientFor("data")).db(dataDatabase.name) : settings;
  await prepare(settings, data);
  return { settings, data };
}

async function organizationHandles(organization: OrganizationRef): Promise<OpenDatabases> {
  const settings = (await clientFor("settings")).db(organization.settingsDatabase);
  const ownCluster = getEnv().dataDatabase !== undefined;
  const separate = ownCluster || organization.dataDatabase !== organization.settingsDatabase;
  const data = separate
    ? (await clientFor(ownCluster ? "data" : "settings")).db(organization.dataDatabase)
    : settings;
  return { settings, data };
}

interface OrganizationIdentityDoc {
  _id: "organization";
  organizationId: string;
}

function identities(db: Db): Collection<OrganizationIdentityDoc> {
  return db.collection<OrganizationIdentityDoc>(IDENTITY_COLLECTION);
}

/** The database in `MONGODB_URI`. In multi-tenant mode, only the move of an existing install uses it. */
export async function baseDatabase(): Promise<Db> {
  return (await clientFor("settings")).db(getEnv().databaseName);
}

export async function readOrganizationIdentity(db: Db): Promise<string | undefined> {
  return (await identities(db).findOne({ _id: "organization" }))?.organizationId;
}

/** Write the organization id into both databases. A database of a different organization is an error. */
export async function claimOrganizationDatabases(organization: OrganizationRef): Promise<void> {
  const { settings, data } = await organizationHandles(organization);
  for (const db of settings === data ? [settings] : [settings, data]) {
    await identities(db)
      .updateOne({ _id: "organization" }, { $setOnInsert: { organizationId: organization.id } }, { upsert: true })
      .catch((error: unknown) => {
        if (!(error instanceof MongoServerError) || error.code !== 11000) throw error;
      });
  }
  await confirmIdentity(organization, settings, data);
}

/** A bad restore or a wrong registry row can point at a database of a different organization. */
async function confirmIdentity(organization: OrganizationRef, settings: Db, data: Db): Promise<void> {
  const rows = await Promise.all([settings, data].map((db) => identities(db).findOne({ _id: "organization" })));
  if (rows.some((row) => row?.organizationId !== organization.id)) {
    throw new Error("A database does not belong to this organization");
  }
}

/**
 * Remove all data of one organization. The key goes first, so that the saved
 * connections cannot open again, also when a later step fails. The identity
 * record goes last, so that a second call can continue.
 */
export async function dropOrganizationData(organization: OrganizationRef): Promise<void> {
  const { settings, data } = await organizationHandles(organization);
  // The settings go last, because they hold the location of the data.
  const dbs = settings === data ? [settings] : [data, settings];
  await assertDataLocation(settings, data);
  for (const db of dbs) {
    const owner = await readOrganizationIdentity(db);
    const empty = (await db.listCollections({}, { nameOnly: true }).toArray()).length === 0;
    if (owner !== organization.id && !empty) throw new Error("A database does not belong to this organization");
  }
  await settings.collection<{ _id: string }>("settings").deleteOne({ _id: "data_key" });
  for (const db of dbs) {
    // Dash needs only the `readWrite` role for these commands. A view or a system collection is not from Dash.
    const names = (await db.listCollections({ type: "collection" }, { nameOnly: true }).toArray())
      .map(({ name }) => name)
      .filter((name) => name !== IDENTITY_COLLECTION && !name.startsWith("system."));
    for (const name of names) await db.dropCollection(name);
    if (db !== settings) await markDataRemoved(settings);
    await db.dropCollection(IDENTITY_COLLECTION);
  }
  state().databases.delete(organization.id);
}

async function openOrganization(organization: OrganizationRef): Promise<OpenDatabases> {
  const { settings, data } = await organizationHandles(organization);
  await confirmIdentity(organization, settings, data);
  await prepare(settings, data);
  return { settings, data };
}

/**
 * The registry or the accounts database. Only the tenancy modules and the two
 * accessors for sessions and OAuth clients use this function.
 */
export async function platformCollection<T extends Document>(
  kind: PlatformDatabase,
  name: string,
): Promise<Collection<T>> {
  if (isServerClosing()) throw new ServerClosingError();
  const { platform } = state();
  let open = platform.get(kind);
  if (!open) {
    open = (async () => {
      const db = (await clientFor("settings")).db(platformDatabaseName(kind));
      await (kind === "control" ? ensureControlIndexes(db) : ensureAccountsIndexes(db));
      return db;
    })().catch((error: unknown) => {
      platform.delete(kind);
      throw explainDatabaseError(error, platformDatabaseName(kind));
    });
    platform.set(kind, open);
  }
  return (await open).collection<T>(name);
}

function openDatabases(): Promise<OpenDatabases> {
  if (isServerClosing()) {
    return Promise.reject(new ServerClosingError());
  }
  let organization: OrganizationRef | undefined;
  try {
    // With more than one organization there is no default. A missing context is an error.
    organization = getEnv().multiTenancy ? requireOrganization() : undefined;
  } catch (error) {
    return Promise.reject(error);
  }
  const { databases, generation } = state();
  const key = organization?.id ?? SINGLE;
  const existing = databases.get(key);
  if (existing) return existing;
  const open = (organization ? openOrganization(organization) : openSingle()).then(
    (opened) => {
      if (state().generation !== generation) throw new Error("Database connection closed");
      return opened;
    },
    (error: unknown) => {
      if (databases.get(key) === open) databases.delete(key);
      throw explainDatabaseError(error, organization?.settingsDatabase ?? getEnv().databaseName);
    },
  );
  databases.set(key, open);
  return open;
}

/** The settings database of the current organization. */
export async function getDb(): Promise<Db> {
  return (await openDatabases()).settings;
}

/** The data database of the current organization. It can be on a different cluster. */
export async function getDataDb(): Promise<Db> {
  return (await openDatabases()).data;
}

export async function settingsCollection<T extends Document>(name: SettingsCollection): Promise<Collection<T>> {
  return (await getDb()).collection<T>(name);
}

export async function dataCollection<T extends Document>(name: DataCollection): Promise<Collection<T>> {
  return (await getDataDb()).collection<T>(name);
}

/** Drop the open databases. Tests use this, so one cluster can host isolated app databases. */
export async function dropDb(): Promise<void> {
  const opened = await Promise.allSettled(state().databases.values());
  for (const result of opened) {
    if (result.status !== "fulfilled") continue;
    await result.value.settings.dropDatabase();
    if (result.value.data !== result.value.settings) await result.value.data.dropDatabase();
  }
  for (const result of await Promise.allSettled(state().platform.values())) {
    if (result.status === "fulfilled") await result.value.dropDatabase();
  }
}

export async function closeDb(): Promise<void> {
  const current = state();
  current.generation += 1;
  const clients = [...current.connected];
  current.clients = {};
  current.connected = new Set();
  current.databases = new Map();
  current.platform = new Map();
  await Promise.all(clients.map((client) => client.close()));
}

onServerClose(closeDb);

export type DatabaseCheck =
  | { ok: true }
  | { ok: false; message: string };

/** Confirm the cached app database accepts commands. Drops a failed client so the next check reconnects. */
/**
 * Check the registry, the accounts, and the data cluster. A failed check keeps
 * the clients open, because each organization uses them. The driver connects again.
 */
async function checkPlatform(): Promise<DatabaseCheck> {
  try {
    const [control, accounts] = await Promise.all([
      platformCollection("control", "organizations"),
      platformCollection("accounts", "accounts"),
    ]);
    const data = getEnv().dataDatabase ? [(await clientFor("data")).db("admin")] : [];
    await Promise.all([
      control.findOne({}, { projection: { _id: 1 } }),
      accounts.findOne({}, { projection: { _id: 1 } }),
      ...data.map((db) => db.command({ ping: 1 })),
    ]);
    return { ok: true };
  } catch (error) {
    return { ok: false, message: error instanceof Error ? error.message : "Database unavailable" };
  }
}

export async function checkDatabase(): Promise<DatabaseCheck> {
  if (multiTenancyEnabled()) return checkPlatform();
  try {
    const { settings, data } = await openDatabases();
    const results = await Promise.all(
      (settings === data ? [settings] : [settings, data]).map((db) => db.command({ ping: 1 })),
    );
    if (results.some((result) => result.ok !== 1)) {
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

export function users(): Promise<Collection<UserDoc>> {
  return settingsCollection<UserDoc>("users");
}

/** In multi-tenant mode, one session belongs to the account and not to one organization. */
export function sessions(): Promise<Collection<SessionDoc>> {
  return multiTenancyEnabled()
    ? platformCollection<SessionDoc>("accounts", "sessions")
    : settingsCollection<SessionDoc>("sessions");
}

export function emailTokens(): Promise<Collection<EmailTokenDoc>> {
  return multiTenancyEnabled()
    ? platformCollection<EmailTokenDoc>("accounts", "email_tokens")
    : settingsCollection<EmailTokenDoc>("email_tokens");
}

export function rateLimits(): Promise<Collection<RateLimitDoc>> {
  return multiTenancyEnabled()
    ? platformCollection<RateLimitDoc>("accounts", "rate_limits")
    : settingsCollection<RateLimitDoc>("rate_limits");
}

export function apiTokens(): Promise<Collection<ApiTokenDoc>> {
  return settingsCollection<ApiTokenDoc>("api_tokens");
}

export function apiUsers(): Promise<Collection<ApiUserDoc>> {
  return settingsCollection<ApiUserDoc>("api_users");
}

/** In multi-tenant mode, a client registers before the person selects an organization. */
export function oauthClients(): Promise<Collection<OAuthClientDoc>> {
  return multiTenancyEnabled()
    ? platformCollection<OAuthClientDoc>("accounts", "oauth_clients")
    : settingsCollection<OAuthClientDoc>("oauth_clients");
}

export function oauthCodes(): Promise<Collection<OAuthCodeDoc>> {
  return settingsCollection<OAuthCodeDoc>("oauth_codes");
}

export function invitations(): Promise<Collection<InvitationDoc>> {
  return settingsCollection<InvitationDoc>("invitations");
}

export function organizationSettings(): Promise<Collection<SettingsDoc>> {
  return settingsCollection<SettingsDoc>("settings");
}

export function dataSources(): Promise<Collection<DataSourceDoc>> {
  return settingsCollection<DataSourceDoc>("data_sources");
}

export function dashboards(): Promise<Collection<DashboardDoc>> {
  return dataCollection<DashboardDoc>("dashboards");
}

export function datasets(): Promise<Collection<DatasetDoc>> {
  return dataCollection<DatasetDoc>("datasets");
}

export function datasetRows(): Promise<Collection<DatasetRowChunkDoc>> {
  return dataCollection<DatasetRowChunkDoc>("dataset_rows");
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

export function schemaSnapshots(): Promise<Collection<SchemaSnapshotDoc>> {
  return dataCollection<SchemaSnapshotDoc>("schema_snapshots");
}

export function dependencyEdges(): Promise<Collection<DependencyEdgeDoc>> {
  return dataCollection<DependencyEdgeDoc>("dependency_edges");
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

export function refreshPolicies(): Promise<Collection<RefreshPolicyDoc>> {
  return dataCollection<RefreshPolicyDoc>("refresh_policies");
}

export function refreshJobsV2(): Promise<Collection<RefreshJobDoc>> {
  return dataCollection<RefreshJobDoc>("refresh_jobs_v2");
}

export function refreshExecutionControl(): Promise<Collection<RefreshExecutionDoc>> {
  return settingsCollection<RefreshExecutionDoc>("settings");
}

export function widgetSnapshots(): Promise<Collection<WidgetSnapshotDoc>> {
  return dataCollection<WidgetSnapshotDoc>("widget_snapshots");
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

export function agentCredentials(): Promise<Collection<AgentCredentialDoc>> {
  return settingsCollection<AgentCredentialDoc>("agent_credentials");
}

export function refreshSchedules(): Promise<Collection<RefreshScheduleDoc>> {
  return dataCollection<RefreshScheduleDoc>("refresh_schedules");
}

export function refreshHistory(): Promise<Collection<RefreshHistoryDoc>> {
  return dataCollection<RefreshHistoryDoc>("refresh_history");
}

export function refreshAudit(): Promise<Collection<RefreshAuditDoc>> {
  return dataCollection<RefreshAuditDoc>("refresh_audit");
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

export function workspaces(): Promise<Collection<WorkspaceDoc>> {
  return settingsCollection<WorkspaceDoc>("workspaces");
}
