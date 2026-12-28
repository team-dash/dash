import {
  activeInstanceIdForHostname,
  asFailure,
  type BackupStore,
  backupInstance,
  CloudflareContainersProvider,
  type CloudInstance,
  CloudOpError,
  type CloudOpResult,
  type ComputeProvider,
  cancelDeleteInstance,
  cloudAppVersion,
  cloudBaseDomain,
  cloudInstancesEnabled,
  deleteGraceMs,
  finalizeExpiredDeletes,
  instanceForOrganization,
  instanceSlugFromHost,
  isInstanceDatabaseName,
  maxInstancesPerOrg,
  newAuditRecord,
  type ProvisionResult,
  provisionInstance,
  RecordedContainerRuntime,
  r2BackupStoreFromEnv,
  requestDeleteInstance,
  restoreInstance,
  resumeInstance,
  rollbackInstance,
  stopInstance,
  touchInstanceActive,
  upgradeInstance,
} from "@dash/cloud";
import { MongoClient } from "mongodb";
import { MongoInstanceDatabase } from "./cloud-database";
import { LocalBackupStore } from "./cloud-local-store";
import {
  MongoBackupCatalog,
  MongoBackupStore,
  MongoCloudAuditStore,
  MongoInstanceRegistry,
} from "./cloud-registry";
import { cloudMongoUri } from "./env";

export function cloudSwitchValue(): string | undefined {
  return process.env.DASH_CLOUD_INSTANCES;
}

export function cloudBaseDomainValue(): string | undefined {
  return cloudBaseDomain(process.env.DASH_CLOUD_BASE_DOMAIN);
}

function cloudflareProvider(): ComputeProvider {
  // The site process cannot open a Durable Object.
  // The Cloudflare provider records the name on the deployed application.
  // The Worker wakes that name on the next request when the switch is on.
  return new CloudflareContainersProvider(new RecordedContainerRuntime());
}

function backupStore(): BackupStore {
  const r2 = r2BackupStoreFromEnv({
    DASH_CLOUD_R2_ACCOUNT_ID: process.env.DASH_CLOUD_R2_ACCOUNT_ID,
    DASH_CLOUD_R2_ACCESS_KEY_ID: process.env.DASH_CLOUD_R2_ACCESS_KEY_ID,
    DASH_CLOUD_R2_SECRET_ACCESS_KEY: process.env.DASH_CLOUD_R2_SECRET_ACCESS_KEY,
    DASH_CLOUD_R2_BUCKET: process.env.DASH_CLOUD_R2_BUCKET,
  });
  if (r2) return r2;
  const local = process.env.DASH_CLOUD_BACKUP_DIR?.trim();
  if (local) return new LocalBackupStore(local);
  return new MongoBackupStore();
}

function lifecycleDeps(provider: ComputeProvider = cloudflareProvider()) {
  return {
    registry: new MongoInstanceRegistry(),
    provider,
    switchValue: cloudSwitchValue(),
    graceMs: deleteGraceMs(process.env.DASH_CLOUD_DELETE_GRACE_MS),
    dropDatabase: async (databaseName: string) => {
      if (!isInstanceDatabaseName(databaseName)) {
        throw new CloudOpError("operation_failed", "The operation failed.");
      }
      await new MongoInstanceDatabase().dropDatabase(databaseName);
    },
  };
}

function backupDeps() {
  return {
    registry: new MongoInstanceRegistry(),
    store: backupStore(),
    catalog: new MongoBackupCatalog(),
    database: new MongoInstanceDatabase(),
    switchValue: cloudSwitchValue(),
  };
}

async function audit(
  organizationId: string,
  actorId: string,
  action: Parameters<typeof newAuditRecord>[0]["action"],
  result: { ok: boolean; code?: string; instanceId?: string | null },
): Promise<void> {
  await new MongoCloudAuditStore().append(
    newAuditRecord({
      organizationId,
      actorId,
      instanceId: result.instanceId ?? null,
      action,
      ok: result.ok,
      code: result.code ?? null,
    }),
  );
}

async function finalizeForOrganization(organizationId: string, actorId: string): Promise<void> {
  const finalized = await finalizeExpiredDeletes(lifecycleDeps(), organizationId);
  for (const instanceId of finalized) {
    await audit(organizationId, actorId, "finalize_delete", { ok: true, instanceId }).catch(
      () => undefined,
    );
  }
}

function auditInstanceId(instanceId: string | null, value: unknown): string | null {
  if (instanceId) return instanceId;
  if (!value || typeof value !== "object") return null;
  const instance = (value as { instance?: { instanceId?: unknown } }).instance;
  return typeof instance?.instanceId === "string" ? instance.instanceId : null;
}

async function runOp<T>(
  organizationId: string,
  actorId: string,
  action: Parameters<typeof newAuditRecord>[0]["action"],
  instanceId: string | null,
  work: () => Promise<T>,
): Promise<CloudOpResult<T>> {
  if (!cloudInstancesEnabled(cloudSwitchValue())) {
    return { ok: false, code: "not_found", message: "Not found." };
  }
  try {
    await finalizeForOrganization(organizationId, actorId);
    const value = await work();
    await audit(organizationId, actorId, action, {
      ok: true,
      instanceId: auditInstanceId(instanceId, value),
    }).catch(() => undefined);
    return { ok: true, ...value };
  } catch (error) {
    const failure = asFailure(error);
    await audit(organizationId, actorId, action, {
      ok: false,
      code: failure.code,
      instanceId,
    }).catch(() => undefined);
    return failure;
  }
}

/** Write the invite hash into the instance database. The token is not stored. */
export async function installOwnerInviteOnInstance(instance: CloudInstance): Promise<void> {
  if (!instance.ownerInviteHash || !instance.ownerInviteExpiresAt || !instance.databaseName) {
    throw new Error("The owner invite is not ready.");
  }
  const client = new MongoClient(cloudMongoUri(), { serverSelectionTimeoutMS: 5000 });
  try {
    await client.connect();
    await client
      .db(instance.databaseName)
      .collection<{ _id: string; tokenHash: string; expiresAt: string; usedAt: string | null }>(
        "owner_invites",
      )
      .updateOne(
        { _id: "current" },
        {
          $set: {
            tokenHash: instance.ownerInviteHash,
            expiresAt: instance.ownerInviteExpiresAt,
            usedAt: null,
          },
        },
        { upsert: true },
      );
    await client
      .db(instance.databaseName)
      .collection<{ _id: string; instanceId: string }>("settings")
      .updateOne(
        { _id: "cloud_instance" },
        { $set: { instanceId: instance.instanceId } },
        { upsert: true },
      );
  } finally {
    await client.close();
  }
}

export async function provisionForOrganization(
  input: {
    organizationId: string;
    displayName: string;
    slug?: string;
  },
  provider: ComputeProvider = cloudflareProvider(),
): Promise<ProvisionResult> {
  const registry = new MongoInstanceRegistry();
  return provisionInstance(
    {
      switchValue: cloudSwitchValue(),
      organizationId: input.organizationId,
      displayName: input.displayName,
      slug: input.slug,
      baseDomain: process.env.DASH_CLOUD_BASE_DOMAIN,
      appVersion: cloudAppVersion(process.env.DASH_CLOUD_APP_VERSION),
      maxInstances: maxInstancesPerOrg(process.env.DASH_CLOUD_MAX_INSTANCES_PER_ORG),
    },
    {
      registry,
      runs: registry,
      provider,
      installOwnerInvite: installOwnerInviteOnInstance,
    },
  );
}

export async function instanceForSession(
  organizationId: string,
  instanceId: string,
  actorId = "system",
): Promise<CloudInstance | undefined> {
  if (!cloudInstancesEnabled(cloudSwitchValue())) return undefined;
  await finalizeForOrganization(organizationId, actorId);
  return instanceForOrganization(new MongoInstanceRegistry(), organizationId, instanceId);
}

export async function listInstancesForSession(
  organizationId: string,
  actorId = "system",
): Promise<CloudInstance[]> {
  if (!cloudInstancesEnabled(cloudSwitchValue())) return [];
  await finalizeForOrganization(organizationId, actorId);
  const rows = await new MongoInstanceRegistry().listByOrganization(organizationId);
  return rows.filter((row) => row.observedStatus !== "deleted" && !row.hostnameReleasedAt);
}

export async function resolveActiveHostname(hostname: string): Promise<string | undefined> {
  if (!cloudInstancesEnabled(cloudSwitchValue())) return undefined;
  const baseDomain = cloudBaseDomainValue();
  if (!baseDomain || !instanceSlugFromHost(hostname, baseDomain)) return undefined;
  const registry = new MongoInstanceRegistry();
  const instanceId = await activeInstanceIdForHostname(registry, hostname);
  if (instanceId) await touchInstanceActive(registry, instanceId).catch(() => undefined);
  return instanceId;
}

/** Public fields for an organization owner. The invite hash stays private. */
export function publicInstance(instance: CloudInstance) {
  return {
    instanceId: instance.instanceId,
    displayName: instance.displayName,
    slug: instance.slug,
    hostname: instance.hostname,
    subdomain: instance.hostname,
    observedStatus: instance.observedStatus,
    plan: instance.plan,
    size: instance.size,
    appVersion: instance.appVersion,
    image: instance.image,
    createdAt: instance.createdAt,
    lastActiveAt: instance.lastActiveAt,
    deleteAfter: instance.deleteAfter,
  };
}

export async function createInstanceOp(
  organizationId: string,
  actorId: string,
  input: { displayName: string; slug: string },
  provider?: ComputeProvider,
) {
  return runOp(organizationId, actorId, "create", null, async () => {
    const result = await provisionForOrganization(
      { organizationId, displayName: input.displayName, slug: input.slug },
      provider,
    );
    return {
      instance: publicInstance(result.instance),
      ownerInviteToken: result.ownerInviteToken,
    };
  });
}

export async function listInstancesOp(organizationId: string, actorId: string) {
  return runOp(organizationId, actorId, "list", null, async () => {
    const rows = await listInstancesForSession(organizationId);
    return { instances: rows.map(publicInstance) };
  });
}

export async function getInstanceOp(organizationId: string, actorId: string, instanceId: string) {
  return runOp(organizationId, actorId, "get", instanceId, async () => {
    const instance = await instanceForSession(organizationId, instanceId);
    if (!instance || instance.observedStatus === "deleted") {
      throw new CloudOpError("not_found", "Not found.");
    }
    return { instance: publicInstance(instance) };
  });
}

export async function stopInstanceOp(
  organizationId: string,
  actorId: string,
  instanceId: string,
  provider?: ComputeProvider,
) {
  return runOp(organizationId, actorId, "stop", instanceId, async () => {
    const instance = await stopInstance(lifecycleDeps(provider), organizationId, instanceId);
    return { instance: publicInstance(instance) };
  });
}

export async function resumeInstanceOp(
  organizationId: string,
  actorId: string,
  instanceId: string,
  provider?: ComputeProvider,
) {
  return runOp(organizationId, actorId, "resume", instanceId, async () => {
    const instance = await resumeInstance(lifecycleDeps(provider), organizationId, instanceId);
    return { instance: publicInstance(instance) };
  });
}

export async function deleteInstanceOp(
  organizationId: string,
  actorId: string,
  instanceId: string,
  confirmText: string,
  provider?: ComputeProvider,
) {
  return runOp(organizationId, actorId, "delete", instanceId, async () => {
    const instance = await requestDeleteInstance(
      lifecycleDeps(provider),
      organizationId,
      instanceId,
      confirmText,
    );
    return { instance: publicInstance(instance) };
  });
}

export async function cancelDeleteInstanceOp(
  organizationId: string,
  actorId: string,
  instanceId: string,
) {
  return runOp(organizationId, actorId, "cancel_delete", instanceId, async () => {
    const instance = await cancelDeleteInstance(lifecycleDeps(), organizationId, instanceId);
    return { instance: publicInstance(instance) };
  });
}

export async function backupInstanceOp(
  organizationId: string,
  actorId: string,
  instanceId: string,
) {
  return runOp(organizationId, actorId, "backup", instanceId, async () => {
    const result = await backupInstance(backupDeps(), organizationId, instanceId);
    return {
      backup: {
        backupId: result.backup.backupId,
        instanceId: result.backup.instanceId,
        payloadSha256: result.backup.payloadSha256,
        createdAt: result.backup.createdAt,
      },
    };
  });
}

export async function restoreInstanceOp(
  organizationId: string,
  actorId: string,
  backupId: string,
  targetInstanceId: string,
) {
  return runOp(organizationId, actorId, "restore", targetInstanceId, async () => {
    const result = await restoreInstance(backupDeps(), organizationId, {
      backupId,
      targetInstanceId,
    });
    return {
      instance: publicInstance(result.instance),
      payloadSha256: result.manifest.payloadSha256,
    };
  });
}

export async function upgradeInstanceOp(
  organizationId: string,
  actorId: string,
  instanceId: string,
  input: { appVersion?: string; image?: string; size?: string },
  provider?: ComputeProvider,
) {
  return runOp(organizationId, actorId, "upgrade", instanceId, async () => {
    const instance = await upgradeInstance(
      lifecycleDeps(provider),
      organizationId,
      instanceId,
      input,
    );
    return { instance: publicInstance(instance) };
  });
}

export async function rollbackInstanceOp(
  organizationId: string,
  actorId: string,
  instanceId: string,
  provider?: ComputeProvider,
) {
  return runOp(organizationId, actorId, "rollback", instanceId, async () => {
    const instance = await rollbackInstance(lifecycleDeps(provider), organizationId, instanceId);
    return { instance: publicInstance(instance) };
  });
}

export async function listAuditOp(organizationId: string, actorId: string) {
  return runOp(organizationId, actorId, "list", null, async () => {
    const rows = await new MongoCloudAuditStore().listByOrganization(organizationId);
    return { audit: rows };
  });
}
