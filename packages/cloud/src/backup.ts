import { instanceForOrganization } from "./access.ts";
import { CloudOpError } from "./errors.ts";
import { isInstanceDatabaseName, newInstanceId } from "./ids.ts";
import type { InstanceRegistry } from "./registry.ts";
import type { BackupStore } from "./storage.ts";
import { cloudInstancesEnabled } from "./switch.ts";
import type { CloudBackupRecord, CloudInstance } from "./types.ts";

export const BACKUP_FORMAT = "dash-instance-backup-v1";

export type BackupCollection = {
  name: string;
  documents: unknown[];
};

export type BackupPayload = {
  format: typeof BACKUP_FORMAT;
  instanceId: string;
  organizationId: string;
  databaseName: string;
  createdAt: string;
  collections: BackupCollection[];
};

export type BackupManifest = {
  format: typeof BACKUP_FORMAT;
  backupId: string;
  instanceId: string;
  organizationId: string;
  databaseName: string;
  createdAt: string;
  collections: Array<{ name: string; count: number; sha256: string }>;
  payloadSha256: string;
};

export interface InstanceDatabase {
  listCollections(databaseName: string): Promise<string[]>;
  readCollection(databaseName: string, name: string): Promise<unknown[]>;
  replaceCollections(databaseName: string, collections: BackupCollection[]): Promise<void>;
  dropDatabase(databaseName: string): Promise<void>;
}

export interface BackupCatalog {
  insert(record: CloudBackupRecord): Promise<void>;
  get(backupId: string): Promise<CloudBackupRecord | undefined>;
  listByInstance(organizationId: string, instanceId: string): Promise<CloudBackupRecord[]>;
}

export class MemoryBackupCatalog implements BackupCatalog {
  readonly records = new Map<string, CloudBackupRecord>();

  async insert(record: CloudBackupRecord): Promise<void> {
    this.records.set(record.backupId, { ...record });
  }

  async get(backupId: string): Promise<CloudBackupRecord | undefined> {
    const row = this.records.get(backupId);
    return row ? { ...row } : undefined;
  }

  async listByInstance(organizationId: string, instanceId: string): Promise<CloudBackupRecord[]> {
    return [...this.records.values()]
      .filter((row) => row.organizationId === organizationId && row.instanceId === instanceId)
      .map((row) => ({ ...row }));
  }
}

/** Memory instance database for tests. */
export class MemoryInstanceDatabase implements InstanceDatabase {
  readonly databases = new Map<string, Map<string, unknown[]>>();

  private db(name: string): Map<string, unknown[]> {
    let current = this.databases.get(name);
    if (!current) {
      current = new Map();
      this.databases.set(name, current);
    }
    return current;
  }

  async listCollections(databaseName: string): Promise<string[]> {
    return [...this.db(databaseName).keys()].sort();
  }

  async readCollection(databaseName: string, name: string): Promise<unknown[]> {
    return [...(this.db(databaseName).get(name) ?? [])];
  }

  async replaceCollections(databaseName: string, collections: BackupCollection[]): Promise<void> {
    const next = new Map<string, unknown[]>();
    for (const collection of collections) {
      next.set(collection.name, collection.documents.map((doc) => structuredClone(doc)));
    }
    this.databases.set(databaseName, next);
  }

  async dropDatabase(databaseName: string): Promise<void> {
    this.databases.delete(databaseName);
  }
}

function sortValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortValue);
  if (value && typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>).sort(([left], [right]) =>
      left.localeCompare(right),
    );
    return Object.fromEntries(entries.map(([key, item]) => [key, sortValue(item)]));
  }
  return value;
}

/** Canonical JSON with sorted object keys. */
export function canonicalJson(value: unknown): string {
  return JSON.stringify(sortValue(value));
}

export async function sha256Hex(text: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

export async function buildManifest(
  backupId: string,
  payload: BackupPayload,
): Promise<BackupManifest> {
  const collections = [];
  for (const collection of payload.collections) {
    collections.push({
      name: collection.name,
      count: collection.documents.length,
      sha256: await sha256Hex(canonicalJson(collection.documents)),
    });
  }
  return {
    format: BACKUP_FORMAT,
    backupId,
    instanceId: payload.instanceId,
    organizationId: payload.organizationId,
    databaseName: payload.databaseName,
    createdAt: payload.createdAt,
    collections,
    payloadSha256: await sha256Hex(canonicalJson(payload)),
  };
}

export async function verifyBackup(
  payload: BackupPayload,
  manifest: BackupManifest,
): Promise<void> {
  if (payload.format !== BACKUP_FORMAT || manifest.format !== BACKUP_FORMAT) {
    throw new CloudOpError("integrity_failed", "The backup format is not valid.");
  }
  if (payload.instanceId !== manifest.instanceId || payload.organizationId !== manifest.organizationId) {
    throw new CloudOpError("integrity_failed", "The backup does not match the manifest.");
  }
  const expected = await buildManifest(manifest.backupId, payload);
  if (expected.payloadSha256 !== manifest.payloadSha256) {
    throw new CloudOpError("integrity_failed", "The backup integrity check failed.");
  }
  if (expected.collections.length !== manifest.collections.length) {
    throw new CloudOpError("integrity_failed", "The backup integrity check failed.");
  }
  for (let index = 0; index < expected.collections.length; index += 1) {
    const left = expected.collections[index];
    const right = manifest.collections[index];
    if (!left || !right || left.name !== right.name || left.sha256 !== right.sha256 || left.count !== right.count) {
      throw new CloudOpError("integrity_failed", "The backup integrity check failed.");
    }
  }
}

export type BackupDeps = {
  registry: InstanceRegistry;
  store: BackupStore;
  catalog: BackupCatalog;
  database: InstanceDatabase;
  switchValue: string | undefined;
  now?: () => Date;
};

async function loadOwned(
  deps: BackupDeps,
  organizationId: string,
  instanceId: string,
): Promise<CloudInstance> {
  if (!cloudInstancesEnabled(deps.switchValue)) {
    throw new CloudOpError("not_found", "Not found.");
  }
  const row = await instanceForOrganization(deps.registry, organizationId, instanceId);
  if (!row || row.observedStatus === "deleted" || row.hostnameReleasedAt) {
    throw new CloudOpError("not_found", "Not found.");
  }
  if (!row.databaseName) {
    throw new CloudOpError("invalid_state", "The instance database is not ready.");
  }
  if (!isInstanceDatabaseName(row.databaseName)) {
    throw new CloudOpError("operation_failed", "The operation failed.");
  }
  return row;
}

function assertCollectionName(name: string): void {
  if (!name || name.startsWith("system.") || name.includes("$") || name.includes("\0")) {
    throw new CloudOpError("integrity_failed", "The backup integrity check failed.");
  }
}

async function snapshotDatabase(
  database: InstanceDatabase,
  databaseName: string,
): Promise<BackupCollection[]> {
  const names = (await database.listCollections(databaseName)).filter(
    (name) => !name.startsWith("system."),
  );
  const collections: BackupCollection[] = [];
  for (const name of names) {
    collections.push({
      name,
      documents: await database.readCollection(databaseName, name),
    });
  }
  return collections;
}

function storageKey(organizationId: string, instanceId: string, backupId: string): string {
  return `${organizationId}/${instanceId}/${backupId}.json`;
}

/** Export one instance database and store the payload with a manifest. */
export async function backupInstance(
  deps: BackupDeps,
  organizationId: string,
  instanceId: string,
): Promise<{ backup: CloudBackupRecord; manifest: BackupManifest }> {
  const instance = await loadOwned(deps, organizationId, instanceId);
  const now = deps.now ?? (() => new Date());
  const names = (await deps.database.listCollections(instance.databaseName)).filter(
    (name) => !name.startsWith("system."),
  );
  const collections: BackupCollection[] = [];
  for (const name of names) {
    collections.push({
      name,
      documents: await deps.database.readCollection(instance.databaseName, name),
    });
  }
  const createdAt = now().toISOString();
  const payload: BackupPayload = {
    format: BACKUP_FORMAT,
    instanceId: instance.instanceId,
    organizationId,
    databaseName: instance.databaseName,
    createdAt,
    collections,
  };
  const backupId = newInstanceId();
  const manifest = await buildManifest(backupId, payload);
  await verifyBackup(payload, manifest);
  const key = storageKey(organizationId, instance.instanceId, backupId);
  const envelope = canonicalJson({ manifest, payload });
  await deps.store.put(key, new TextEncoder().encode(envelope));
  const stored = await deps.store.get(key);
  if (!stored) throw new CloudOpError("backup_failed", "The backup write failed.");
  const roundTrip = JSON.parse(new TextDecoder().decode(stored)) as {
    manifest: BackupManifest;
    payload: BackupPayload;
  };
  await verifyBackup(roundTrip.payload, roundTrip.manifest);
  const backup: CloudBackupRecord = {
    backupId,
    organizationId,
    instanceId: instance.instanceId,
    storageKey: key,
    payloadSha256: manifest.payloadSha256,
    createdAt,
  };
  await deps.catalog.insert(backup);
  return { backup, manifest };
}

async function readEnvelope(
  store: BackupStore,
  key: string,
): Promise<{ manifest: BackupManifest; payload: BackupPayload }> {
  const bytes = await store.get(key);
  if (!bytes) throw new CloudOpError("not_found", "Not found.");
  try {
    return JSON.parse(new TextDecoder().decode(bytes)) as {
      manifest: BackupManifest;
      payload: BackupPayload;
    };
  } catch {
    throw new CloudOpError("integrity_failed", "The backup integrity check failed.");
  }
}

/**
 * Restore a backup into the same instance or into another instance of the same organization.
 * The restore checks integrity before it writes.
 */
export async function restoreInstance(
  deps: BackupDeps,
  organizationId: string,
  input: { backupId: string; targetInstanceId: string },
): Promise<{ instance: CloudInstance; manifest: BackupManifest }> {
  if (!cloudInstancesEnabled(deps.switchValue)) {
    throw new CloudOpError("not_found", "Not found.");
  }
  const record = await deps.catalog.get(input.backupId);
  if (!record || record.organizationId !== organizationId) {
    throw new CloudOpError("not_found", "Not found.");
  }
  const target = await loadOwned(deps, organizationId, input.targetInstanceId);
  const envelope = await readEnvelope(deps.store, record.storageKey);
  await verifyBackup(envelope.payload, envelope.manifest);
  if (envelope.manifest.payloadSha256 !== record.payloadSha256) {
    throw new CloudOpError("integrity_failed", "The backup integrity check failed.");
  }
  if (envelope.payload.organizationId !== organizationId) {
    throw new CloudOpError("not_found", "Not found.");
  }
  for (const collection of envelope.payload.collections) {
    assertCollectionName(collection.name);
  }
  const before = await snapshotDatabase(deps.database, target.databaseName);
  try {
    await deps.database.replaceCollections(target.databaseName, envelope.payload.collections);
    const restoredNames = await deps.database.listCollections(target.databaseName);
    for (const collection of envelope.manifest.collections) {
      if (!restoredNames.includes(collection.name)) {
        throw new CloudOpError("restore_failed", "The restore did not write each collection.");
      }
      const documents = await deps.database.readCollection(target.databaseName, collection.name);
      const hash = await sha256Hex(canonicalJson(documents));
      if (hash !== collection.sha256 || documents.length !== collection.count) {
        throw new CloudOpError("integrity_failed", "The restore integrity check failed.");
      }
    }
  } catch (error) {
    await deps.database.replaceCollections(target.databaseName, before).catch(() => undefined);
    throw error;
  }
  return { instance: target, manifest: envelope.manifest };
}
