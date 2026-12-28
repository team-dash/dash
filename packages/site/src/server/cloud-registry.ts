import {
  type BackupCatalog,
  type BackupStore,
  type CloudAuditRecord,
  type CloudAuditStore,
  type CloudBackupRecord,
  type CloudInstance,
  type HostnameReservation,
  HostnameTakenError,
  type InstanceRegistry,
  instanceCountsTowardLimit,
  normalizeCloudInstance,
  type ProvisionRun,
  type ProvisionRunStore,
} from "@dash/cloud";
import { Binary, type Collection, type Db, MongoServerError } from "mongodb";
import { getDb } from "./db";

type InstanceDoc = CloudInstance & { _id: string };
type RunDoc = ProvisionRun & { _id: string };
type HostnameDoc = HostnameReservation & { _id: string };
type SlotDoc = { _id: string; count: number };
type AuditDoc = CloudAuditRecord & { _id: string };
type BackupDoc = CloudBackupRecord & { _id: string };
type BackupObjectDoc = { _id: string; bytes: Binary };

const isDuplicateKey = (error: unknown): boolean =>
  error instanceof MongoServerError && error.code === 11000;

function instances(db: Db): Collection<InstanceDoc> {
  return db.collection<InstanceDoc>("cloud_instances");
}

function runs(db: Db): Collection<RunDoc> {
  return db.collection<RunDoc>("cloud_provision_runs");
}

function hostnames(db: Db): Collection<HostnameDoc> {
  return db.collection<HostnameDoc>("cloud_hostnames");
}

function slots(db: Db): Collection<SlotDoc> {
  return db.collection<SlotDoc>("cloud_org_slots");
}

function audit(db: Db): Collection<AuditDoc> {
  return db.collection<AuditDoc>("cloud_audit");
}

function backups(db: Db): Collection<BackupDoc> {
  return db.collection<BackupDoc>("cloud_backups");
}

function backupObjects(db: Db): Collection<BackupObjectDoc> {
  return db.collection<BackupObjectDoc>("cloud_backup_objects");
}

function toInstance(doc: InstanceDoc): CloudInstance {
  const { _id: _ignored, ...row } = doc;
  return normalizeCloudInstance(row);
}

function toRun(doc: RunDoc): ProvisionRun {
  const { _id: _ignored, ...row } = doc;
  return { ...row, completedSteps: [...row.completedSteps] };
}

/** Create the registry indexes. The instance id is the document id. */
export async function ensureCloudRegistryIndexes(db: Db): Promise<void> {
  await Promise.all([
    instances(db).createIndex({ hostname: 1 }, { unique: true, name: "cloud_instances_hostname" }),
    instances(db).createIndex({ organizationId: 1 }, { name: "cloud_instances_organization" }),
    hostnames(db).createIndex({ hostname: 1 }, { unique: true, name: "cloud_hostnames_hostname" }),
    runs(db).createIndex(
      { organizationId: 1, hostname: 1 },
      { unique: true, name: "cloud_provision_runs_org_host" },
    ),
    audit(db).createIndex(
      { organizationId: 1, createdAt: -1 },
      { name: "cloud_audit_organization" },
    ),
    backups(db).createIndex(
      { organizationId: 1, instanceId: 1, createdAt: -1 },
      { name: "cloud_backups_instance" },
    ),
  ]);
}

export class MongoInstanceRegistry implements InstanceRegistry, ProvisionRunStore {
  async get(instanceId: string): Promise<CloudInstance | undefined> {
    const db = await getDb();
    await ensureCloudRegistryIndexes(db);
    const doc = await instances(db).findOne({ _id: instanceId });
    return doc ? toInstance(doc) : undefined;
  }

  async getByHostname(hostname: string): Promise<CloudInstance | undefined> {
    const db = await getDb();
    await ensureCloudRegistryIndexes(db);
    const doc = await instances(db).findOne({ hostname });
    return doc ? toInstance(doc) : undefined;
  }

  async listByOrganization(organizationId: string): Promise<CloudInstance[]> {
    const db = await getDb();
    await ensureCloudRegistryIndexes(db);
    const docs = await instances(db).find({ organizationId }).toArray();
    return docs.map(toInstance);
  }

  async insert(instance: CloudInstance): Promise<void> {
    const db = await getDb();
    await ensureCloudRegistryIndexes(db);
    try {
      await instances(db).insertOne({ ...instance, _id: instance.instanceId });
    } catch (error) {
      if (isDuplicateKey(error)) throw new HostnameTakenError();
      throw error;
    }
  }

  async update(instance: CloudInstance): Promise<void> {
    const db = await getDb();
    await ensureCloudRegistryIndexes(db);
    try {
      const result = await instances(db).updateOne(
        { _id: instance.instanceId, organizationId: instance.organizationId },
        { $set: instance },
      );
      if (result.matchedCount !== 1) throw new Error("The instance is missing.");
    } catch (error) {
      if (isDuplicateKey(error)) throw new HostnameTakenError();
      throw error;
    }
  }

  async reserveHostname(reservation: HostnameReservation): Promise<void> {
    const db = await getDb();
    await ensureCloudRegistryIndexes(db);
    const current = await hostnames(db).findOne({ hostname: reservation.hostname });
    if (current && (current.instanceId !== reservation.instanceId || current.releasedAt)) {
      throw new HostnameTakenError();
    }
    if (current) return;
    try {
      await hostnames(db).insertOne({ ...reservation, _id: reservation.hostname });
    } catch (error) {
      if (isDuplicateKey(error)) throw new HostnameTakenError();
      throw error;
    }
  }

  async hostnameReservation(hostname: string): Promise<HostnameReservation | undefined> {
    const db = await getDb();
    await ensureCloudRegistryIndexes(db);
    const doc = await hostnames(db).findOne({ hostname });
    if (!doc) return undefined;
    const { _id: _ignored, ...row } = doc;
    return row;
  }

  async releaseHostname(hostname: string, releasedAt: string): Promise<void> {
    const db = await getDb();
    await ensureCloudRegistryIndexes(db);
    const current = await hostnames(db).findOne({ hostname });
    if (!current) return;
    await hostnames(db).updateOne({ hostname }, { $set: { releasedAt } });
    await instances(db).updateOne(
      { _id: current.instanceId },
      {
        $set: {
          hostnameReleasedAt: releasedAt,
          observedStatus: "deleted",
          desiredStatus: "deleted",
        },
      },
    );
  }

  async countLive(organizationId: string): Promise<number> {
    const db = await getDb();
    await ensureCloudRegistryIndexes(db);
    const slot = await slots(db).findOne({ _id: organizationId });
    if (slot) return slot.count;
    const docs = await instances(db).find({ organizationId }).toArray();
    return docs
      .map(toInstance)
      .filter((row) => instanceCountsTowardLimit(row.observedStatus, row.hostnameReleasedAt))
      .length;
  }

  async tryReserveSlot(organizationId: string, limit: number): Promise<boolean> {
    const db = await getDb();
    await ensureCloudRegistryIndexes(db);
    const current = await this.countLive(organizationId);
    if (current >= limit) {
      await slots(db).updateOne(
        { _id: organizationId },
        { $setOnInsert: { count: current } },
        { upsert: true },
      );
      return false;
    }
    try {
      await slots(db).updateOne(
        { _id: organizationId },
        { $setOnInsert: { count: current } },
        { upsert: true },
      );
    } catch (error) {
      if (!isDuplicateKey(error)) throw error;
    }
    const updated = await slots(db).findOneAndUpdate(
      { _id: organizationId, count: { $lt: limit } },
      { $inc: { count: 1 } },
      { returnDocument: "after" },
    );
    return Boolean(updated);
  }

  async releaseSlot(organizationId: string): Promise<void> {
    const db = await getDb();
    await ensureCloudRegistryIndexes(db);
    await slots(db).updateOne({ _id: organizationId, count: { $gt: 0 } }, { $inc: { count: -1 } });
  }

  async tryClaimDeleteFinalize(
    instanceId: string,
    organizationId: string,
    claimedAt: string,
    staleBefore: string,
  ): Promise<CloudInstance | undefined> {
    const db = await getDb();
    await ensureCloudRegistryIndexes(db);
    const updated = await instances(db).findOneAndUpdate(
      {
        _id: instanceId,
        organizationId,
        observedStatus: "deleting",
        hostnameReleasedAt: null,
        $or: [
          { deleteClaimedAt: null },
          { deleteClaimedAt: { $exists: false } },
          { deleteClaimedAt: { $lte: staleBefore } },
        ],
      },
      { $set: { deleteClaimedAt: claimedAt } },
      { returnDocument: "after" },
    );
    return updated ? toInstance(updated) : undefined;
  }

  async clearDeleteClaim(instanceId: string, organizationId: string): Promise<void> {
    const db = await getDb();
    await ensureCloudRegistryIndexes(db);
    await instances(db).updateOne(
      { _id: instanceId, organizationId },
      { $set: { deleteClaimedAt: null } },
    );
  }

  async getRun(organizationId: string, hostname: string): Promise<ProvisionRun | undefined> {
    const db = await getDb();
    await ensureCloudRegistryIndexes(db);
    const doc = await runs(db).findOne({ organizationId, hostname });
    return doc ? toRun(doc) : undefined;
  }

  async putRun(run: ProvisionRun): Promise<void> {
    const db = await getDb();
    await ensureCloudRegistryIndexes(db);
    await runs(db).updateOne(
      { organizationId: run.organizationId, hostname: run.hostname },
      { $set: run, $setOnInsert: { _id: run.runId } },
      { upsert: true },
    );
  }
}

export class MongoCloudAuditStore implements CloudAuditStore {
  async append(record: CloudAuditRecord): Promise<void> {
    const db = await getDb();
    await ensureCloudRegistryIndexes(db);
    await audit(db).insertOne({ ...record, _id: record.auditId });
  }

  async listByOrganization(organizationId: string, limit = 100): Promise<CloudAuditRecord[]> {
    const db = await getDb();
    await ensureCloudRegistryIndexes(db);
    const docs = await audit(db)
      .find({ organizationId })
      .sort({ createdAt: -1 })
      .limit(limit)
      .toArray();
    return docs.map(({ _id: _ignored, ...row }) => row);
  }
}

export class MongoBackupCatalog implements BackupCatalog {
  async insert(record: CloudBackupRecord): Promise<void> {
    const db = await getDb();
    await ensureCloudRegistryIndexes(db);
    await backups(db).insertOne({ ...record, _id: record.backupId });
  }

  async get(backupId: string): Promise<CloudBackupRecord | undefined> {
    const db = await getDb();
    await ensureCloudRegistryIndexes(db);
    const doc = await backups(db).findOne({ _id: backupId });
    if (!doc) return undefined;
    const { _id: _ignored, ...row } = doc;
    return row;
  }

  async listByInstance(organizationId: string, instanceId: string): Promise<CloudBackupRecord[]> {
    const db = await getDb();
    await ensureCloudRegistryIndexes(db);
    const docs = await backups(db).find({ organizationId, instanceId }).toArray();
    return docs.map(({ _id: _ignored, ...row }) => row);
  }
}

/** Mongo-backed backup bytes for tests and a process with no R2 config. */
export class MongoBackupStore implements BackupStore {
  readonly name = "mongo" as const;

  async put(key: string, bytes: Uint8Array): Promise<void> {
    const db = await getDb();
    await ensureCloudRegistryIndexes(db);
    await backupObjects(db).updateOne(
      { _id: key },
      { $set: { bytes: new Binary(bytes) } },
      { upsert: true },
    );
  }

  async get(key: string): Promise<Uint8Array | undefined> {
    const db = await getDb();
    await ensureCloudRegistryIndexes(db);
    const doc = await backupObjects(db).findOne({ _id: key });
    if (!doc) return undefined;
    return new Uint8Array(doc.bytes.value());
  }

  async delete(key: string): Promise<void> {
    const db = await getDb();
    await backupObjects(db).deleteOne({ _id: key });
  }
}
