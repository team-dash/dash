import {
  type CloudInstance,
  type HostnameReservation,
  HostnameTakenError,
  type InstanceRegistry,
  type ProvisionRun,
  type ProvisionRunStore,
} from "@dash/cloud";
import { type Collection, type Db, MongoServerError } from "mongodb";
import { getDb } from "./db";

type InstanceDoc = CloudInstance & { _id: string };
type RunDoc = ProvisionRun & { _id: string };
type HostnameDoc = HostnameReservation & { _id: string };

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

function toInstance(doc: InstanceDoc): CloudInstance {
  const { _id: _ignored, ...row } = doc;
  return row;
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
          observedStatus: "stopped",
          desiredStatus: "stopped",
        },
      },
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
