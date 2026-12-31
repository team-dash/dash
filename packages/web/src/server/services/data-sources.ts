import { bigQueryEndpoint, isGoogleApiHost } from "@dash/adapter-bigquery";
import { cassandraPublicSummary } from "@dash/adapter-cassandra";
import { clickhousePublicSummary } from "@dash/adapter-clickhouse";
import { couchbasePublicSummary } from "@dash/adapter-couchbase";
import { db2PublicSummary } from "@dash/adapter-db2";
import { databricksPublicSummary } from "@dash/adapter-databricks";
import { cockroachPublicSummary } from "@dash/adapter-cockroachdb";
import { dynamoPublicSummary } from "@dash/adapter-dynamodb";
import { elasticsearchPublicSummary } from "@dash/adapter-elasticsearch";
import { hanaPublicSummary } from "@dash/adapter-hana";
import { neo4jPublicSummary } from "@dash/adapter-neo4j";
import { openSearchPublicSummary } from "@dash/adapter-opensearch";
import { oraclePublicSummary } from "@dash/adapter-oracle";
import { redshiftPublicSummary } from "@dash/adapter-redshift";
import { stripePublicSummary } from "@dash/adapter-stripe";
import { documentDbPublicSummary } from "@dash/adapter-documentdb";
import { mongoUsesTls, parseMongoConnectionString } from "@dash/adapter-mongodb";
import { parseMariadbConnectionString } from "@dash/adapter-mariadb";
import { parseMysqlConnectionString } from "@dash/adapter-mysql";
import {
  type ConnectionConfig,
  type DataSourceKind,
  type DataSourceRecord,
} from "@dash/core";
import { assertUserExists, findUserById, isActiveMember, toPublicUser } from "../auth.ts";
import { randomId } from "../crypto.ts";
import { assertConnectionAllowed } from "../tenancy/connections.ts";
import { assertSourceFits } from "../tenancy/quotas.ts";
import { sourceCipher, type SourceCipher } from "../tenancy/data-key.ts";
import { dataSources, nowIso, organizationCollection, type DataSourceDoc } from "../db.ts";
import { getWorkspace, listWorkspaces, personalWorkspaceId } from "./workspaces.ts";

/** The workspace a caller selected, and whether that caller may see a source with no owner. */
export interface DataSourceAccess {
  workspaceId: string;
  /**
   * True only for an organization admin browser session in that admin personal workspace.
   * A token never sets this flag.
   */
  includeUnowned: boolean;
  /**
   * Set only for a refresh job.
   * The job can also use a source that this owner can query in the owner personal workspace.
   * The job can also use a source that this owner can query in a workspace the owner can open.
   */
  ownerUserId?: string;
  /** True when the refresh owner is an organization admin. */
  ownerIsAdmin?: boolean;
}

export function dataSourceAccess(auth: {
  via: "session" | "token";
  user: { id: string; role: string };
  workspace: { id: string };
}): DataSourceAccess {
  return {
    workspaceId: auth.workspace.id,
    includeUnowned:
      auth.via === "session" && auth.user.role === "admin" && auth.workspace.id === personalWorkspaceId(auth.user.id),
  };
}

/**
 * Source access for a refresh of one dataset.
 * The job uses the source rules of the dataset workspace.
 * The job also uses the source rules of the owner personal workspace.
 * The job can also use a source that the owner can query in a workspace the owner can open.
 * That check uses the same read rule as an interactive query.
 * A token, a schedule, and a member job use those same rules.
 * A missing owner, a pending account, or a lost workspace returns no access.
 */
export async function dataSourceAccessForDataset(dataset: {
  workspaceId: string;
  createdBy: string;
}): Promise<DataSourceAccess | undefined> {
  const owner = await findUserById(dataset.createdBy);
  if (!owner || !isActiveMember(owner)) return undefined;
  const user = {
    id: owner._id,
    email: owner.email,
    name: owner.name,
    role: owner.role,
    createdAt: owner.createdAt,
  };
  try {
    await getWorkspace(user, dataset.workspaceId);
  } catch {
    return undefined;
  }
  return {
    ...dataSourceAccess({
      via: "session",
      user,
      workspace: { id: dataset.workspaceId },
    }),
    ownerUserId: owner._id,
    ownerIsAdmin: owner.role === "admin",
  };
}

function nonEmpty(value: unknown): string | null {
  if (typeof value !== "string") return null;
  return value.trim() === "" ? null : value;
}

/**
 * The workspace that owns a saved source.
 * A stored workspace id wins. Otherwise Dash uses the creator personal workspace.
 * Null means the document has no owner.
 */
export function ownerWorkspaceId(row: { workspaceId?: string | null; createdBy?: string | null }): string | null {
  const stored = nonEmpty(row.workspaceId);
  if (stored) return stored;
  const createdBy = nonEmpty(row.createdBy);
  if (createdBy) return personalWorkspaceId(createdBy);
  return null;
}

/** True when this caller may use the source. A sample-data record can also name the sample workspace. */
export function sourceReadable(
  row: { _id: string; workspaceId?: string | null; createdBy?: string | null },
  access: DataSourceAccess,
  sampleWorkspaceId: string | null,
): boolean {
  const owner = ownerWorkspaceId(row);
  if (owner !== null && owner === access.workspaceId) return true;
  if (sampleWorkspaceId !== null && sampleWorkspaceId === access.workspaceId) return true;
  if (owner === null && access.includeUnowned) return true;
  if (!access.ownerUserId) return false;
  const personal = personalWorkspaceId(access.ownerUserId);
  if (owner !== null && owner === personal) return true;
  return owner === null && access.ownerIsAdmin === true;
}

/**
 * True when the refresh owner can query this source in a workspace the owner can open.
 * The check uses the same read rule as an interactive query.
 * A missing membership returns false.
 */
async function ownerCanQuerySourceWorkspace(
  row: DataSourceDoc,
  access: DataSourceAccess,
  sampleWorkspace: Map<string, string>,
): Promise<boolean> {
  if (!access.ownerUserId) return false;
  const owner = await findUserById(access.ownerUserId);
  if (!owner || !isActiveMember(owner)) return false;
  const user = toPublicUser(owner);
  const workspacesForOwner = await listWorkspaces(user);
  for (const workspace of workspacesForOwner) {
    const scoped = dataSourceAccess({
      via: "session",
      user,
      workspace: { id: workspace.id },
    });
    if (canRead(row, scoped, sampleWorkspace)) return true;
  }
  return false;
}

interface SampleSeedDoc {
  _id: "dev-seed";
  workspaceId?: string | null;
  owned?: Array<{ sourceId?: string }>;
}

async function sampleWorkspaceBySource(): Promise<Map<string, string>> {
  const row = await (await organizationCollection<SampleSeedDoc>("settings")).findOne({ _id: "dev-seed" });
  const workspaceId = nonEmpty(row?.workspaceId);
  const map = new Map<string, string>();
  if (!workspaceId || !row?.owned) return map;
  for (const item of row.owned) {
    const sourceId = nonEmpty(item?.sourceId);
    if (sourceId) map.set(sourceId, workspaceId);
  }
  return map;
}

function canRead(row: DataSourceDoc, access: DataSourceAccess, sampleWorkspace: Map<string, string>): boolean {
  return sourceReadable(row, access, sampleWorkspace.get(row._id) ?? null);
}

function databaseFromMongoUri(uri: string): string {
  try {
    return parseMongoConnectionString(uri).database ?? "";
  } catch {
    return "";
  }
}

function relationalSummary(
  config: {
    connectionString?: string;
    host?: string;
    port?: number;
    database?: string;
    user?: string;
    ssl?: boolean;
  },
  parse: (value: string) => {
    host?: string;
    port?: number;
    database?: string;
    user?: string;
    ssl?: boolean;
  },
  defaultPort: number,
): DataSourceRecord["summary"] {
  const usingUri = Boolean(config.connectionString) && !config.host;
  if (usingUri && config.connectionString) {
    try {
      const parsed = parse(config.connectionString);
      const summary: DataSourceRecord["summary"] = {
        host: parsed.host ?? "(connection string)",
        database: parsed.database ?? "",
        user: parsed.user ?? "",
        ssl: Boolean(config.ssl || parsed.ssl),
      };
      if (parsed.port != null) {
        summary.port = parsed.port;
      }
      return summary;
    } catch {
      return {
        host: "(connection string)",
        database: "",
        user: "",
        ssl: Boolean(config.ssl),
      };
    }
  }
  return {
    host: config.host ?? "",
    port: config.port ?? defaultPort,
    database: config.database ?? "",
    user: config.user ?? "",
    ssl: Boolean(config.ssl),
  };
}

function summarize(config: ConnectionConfig): DataSourceRecord["summary"] {
  if (config.kind === "snowflake") {
    return {
      account: config.account ?? (config.connectionString ? "(connection string)" : ""),
      warehouse: config.warehouse ?? "",
      database: config.database ?? "",
      schema: config.schema ?? "",
      role: config.role ?? "",
    };
  }
  if (config.kind === "databricks") {
    return databricksPublicSummary(config);
  }
  if (config.kind === "bigquery") {
    let endpoint = "bigquery.googleapis.com";
    let auth = config.credentials ? "service-account" : "adc";
    if (config.apiEndpoint) {
      try {
        const url = bigQueryEndpoint(config.apiEndpoint);
        endpoint = url.host;
        if (!config.credentials) {
          auth = isGoogleApiHost(url) ? "adc" : "anonymous";
        }
      } catch {
        endpoint = "";
        if (!config.credentials) {
          auth = "";
        }
      }
    }
    return {
      project: config.projectId,
      dataset: config.dataset ?? "",
      location: config.location ?? "",
      endpoint,
      auth,
    };
  }
  if (config.kind === "db2") {
    return db2PublicSummary(config);
  }
  if (config.kind === "mysql") {
    const summary = relationalSummary(config, parseMysqlConnectionString, 3306);
    return {
      ...summary,
      customCa: Boolean(config.sslCa?.trim()),
      acceptSelfSigned: config.sslAcceptSelfSigned === true,
    };
  }
  if (config.kind === "mariadb") {
    return relationalSummary(config, parseMariadbConnectionString, 3306);
  }
  if (config.kind === "hana") {
    return hanaPublicSummary(config);
  }
  if (config.kind === "redshift") {
    return redshiftPublicSummary(config);
  }
  if (config.kind === "cockroachdb") {
    return cockroachPublicSummary(config);
  }
  if (config.kind === "oracle") {
    return oraclePublicSummary(config);
  }
  if (config.kind === "stripe") {
    return stripePublicSummary(config);
  }
  if (config.kind === "opensearch") {
    return openSearchPublicSummary(config);
  }
  if (config.kind === "documentdb") {
    return documentDbPublicSummary(config);
  }
  if (config.kind === "couchbase") {
    return couchbasePublicSummary(config);
  }
  if (config.kind === "neo4j") {
    return neo4jPublicSummary(config);
  }
  if (config.kind === "cassandra") {
    return cassandraPublicSummary(config);
  }
  if (config.kind === "clickhouse") {
    return clickhousePublicSummary(config);
  }
  if (config.kind === "dynamodb") {
    return dynamoPublicSummary(config);
  }
  if (config.kind === "elasticsearch") {
    return elasticsearchPublicSummary(config);
  }
  if (config.kind === "mongodb") {
    const usingUri = Boolean(config.connectionString) && !config.host;
    const summary: DataSourceRecord["summary"] = {
      host: config.host ?? (usingUri ? "(connection string)" : ""),
      database: config.database || (config.connectionString ? databaseFromMongoUri(config.connectionString) : ""),
      user: config.user ?? "",
      tls: mongoUsesTls(config),
    };
    if (config.port != null) {
      summary.port = config.port;
    } else if (!usingUri) {
      summary.port = 27017;
    }
    return summary;
  }
  return {
    host: config.host ?? (config.connectionString ? "(connection string)" : ""),
    port: config.port ?? 5432,
    database: config.database ?? "",
    user: config.user ?? "",
    ssl: Boolean(config.ssl),
  };
}

function toRecord(row: DataSourceDoc, cipher: SourceCipher): DataSourceRecord {
  const config = cipher.decrypt<ConnectionConfig>(row._id, row.configEncrypted);
  return {
    id: row._id,
    name: row.name,
    kind: row.kind as DataSourceKind,
    description: row.description,
    summary: summarize(config),
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    createdBy: row.createdBy,
  };
}

async function visibleRow(access: DataSourceAccess, id: unknown): Promise<DataSourceDoc | null> {
  if (id == null) return null;
  const row = await (await dataSources()).findOne({ _id: id } as { _id: string });
  if (!row) return null;
  const sampleWorkspace = await sampleWorkspaceBySource();
  if (canRead(row, access, sampleWorkspace)) return row;
  if (await ownerCanQuerySourceWorkspace(row, access, sampleWorkspace)) return row;
  return null;
}

/** The sample workspace that the seed record names for this source id. */
export async function sampleWorkspaceIdForSource(id: unknown): Promise<string | null> {
  if (typeof id !== "string") return null;
  return (await sampleWorkspaceBySource()).get(id) ?? null;
}

/**
 * The lookup result for one stored source id.
 * The result uses the same read rule as a schema query.
 */
export async function inspectDataSourceLookup(
  access: DataSourceAccess,
  id: unknown,
): Promise<"readable" | "unread" | "missing"> {
  if (id == null) return "missing";
  if (await visibleRow(access, id)) return "readable";
  const row = await (await dataSources()).findOne({ _id: id } as { _id: string });
  return row ? "unread" : "missing";
}

/** The workspace that owns this stored source, or null when the document is absent. */
export async function sourceWorkspaceIdForLookup(id: unknown): Promise<string | null> {
  if (id == null) return null;
  const row = await (await dataSources()).findOne({ _id: id } as { _id: string });
  if (!row) return null;
  return ownerWorkspaceId(row) ?? (await sampleWorkspaceIdForSource(row._id));
}

export async function listDataSources(access: DataSourceAccess): Promise<DataSourceRecord[]> {
  const sampleWorkspace = await sampleWorkspaceBySource();
  const rows = await (await dataSources()).find({}).sort({ createdAt: -1 }).toArray();
  const cipher = await sourceCipher();
  return rows.filter((row) => canRead(row, access, sampleWorkspace)).map((row) => toRecord(row, cipher));
}

export async function getDataSource(access: DataSourceAccess, id: string): Promise<DataSourceRecord | undefined> {
  const row = await visibleRow(access, id);
  return row ? toRecord(row, await sourceCipher()) : undefined;
}

/** The settings to connect with. A connection that is not allowed in this mode is an error. */
export async function getDataSourceConfig(access: DataSourceAccess, id: string): Promise<ConnectionConfig | undefined> {
  const row = await visibleRow(access, id);
  if (!row) return undefined;
  const config = (await sourceCipher()).decrypt<ConnectionConfig>(row._id, row.configEncrypted);
  assertConnectionAllowed(config);
  return config;
}

export async function createDataSource(input: {
  name: string;
  description: string;
  config: ConnectionConfig;
  createdBy: string;
  /** Omit this to store the creator personal workspace. */
  workspaceId?: string;
}): Promise<DataSourceRecord> {
  await assertUserExists(input.createdBy);
  assertConnectionAllowed(input.config);
  await assertSourceFits();
  const id = randomId();
  const createdAt = nowIso();
  const workspaceId = nonEmpty(input.workspaceId) ?? personalWorkspaceId(input.createdBy);
  await (
    await dataSources()
  ).insertOne({
    _id: id,
    name: input.name,
    kind: input.config.kind,
    description: input.description,
    configEncrypted: (await sourceCipher()).encrypt(id, input.config),
    createdBy: input.createdBy,
    workspaceId,
    createdAt,
    updatedAt: createdAt,
  });
  return (await getDataSource({ workspaceId, includeUnowned: false }, id))!;
}

export async function updateDataSource(
  access: DataSourceAccess,
  id: string,
  patch: {
    name?: string;
    description?: string;
    config?: ConnectionConfig;
  },
): Promise<DataSourceRecord | undefined> {
  const row = await visibleRow(access, id);
  if (!row) return undefined;
  if (patch.config) assertConnectionAllowed(patch.config);
  const cipher = await sourceCipher();
  const config = patch.config ?? cipher.decrypt<ConnectionConfig>(row._id, row.configEncrypted);
  const name = patch.name ?? row.name;
  const description = patch.description ?? row.description;
  const updatedAt = nowIso();
  await (
    await dataSources()
  ).updateOne(
    { _id: id },
    {
      $set: {
        name,
        kind: config.kind,
        description,
        configEncrypted: cipher.encrypt(id, config),
        updatedAt,
      },
    },
  );
  return getDataSource(access, id);
}

export async function deleteDataSource(access: DataSourceAccess, id: string): Promise<boolean> {
  const row = await visibleRow(access, id);
  if (!row) return false;
  const result = await (await dataSources()).deleteOne({ _id: id });
  if (result.deletedCount === 1) {
    const owner = ownerWorkspaceId(row) ?? access.workspaceId;
    const { removeSourceEdges } = await import("../refresh/edges.ts");
    await removeSourceEdges(owner, id);
  }
  return result.deletedCount === 1;
}
