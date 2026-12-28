import {
  cloudBaseDomain,
  instanceHostname,
  isAllowedInstanceSlug,
  slugFromDisplayName,
} from "./hostname.ts";
import { databaseNameForInstance, newInstanceId } from "./ids.ts";
import { hashOwnerInviteToken, newOwnerInviteToken, OWNER_INVITE_TTL_MS } from "./invite.ts";
import { cloudAppVersion, DEFAULT_MAX_INSTANCES_PER_ORG } from "./limits.ts";
import type { ComputeProvider } from "./provider.ts";
import {
  HostnameTakenError,
  type InstanceRegistry,
  type ProvisionRunStore,
} from "./registry.ts";
import { cloudInstancesEnabled } from "./switch.ts";
import type { CloudInstance, ComputeSize, ProvisionRun } from "./types.ts";

export const PROVISION_STEPS = [
  "create_record",
  "reserve_hostname",
  "allocate_database",
  "create_owner_invite",
  "record_compute",
  "start_compute",
  "health_check",
  "activate",
] as const;

export type ProvisionStep = (typeof PROVISION_STEPS)[number];

export class CloudInstancesDisabledError extends Error {
  constructor() {
    super("Cloud instances are off.");
    this.name = "CloudInstancesDisabledError";
  }
}

export class ProvisionError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.name = "ProvisionError";
    this.code = code;
  }
}

export type ProvisionInput = {
  switchValue: string | undefined;
  organizationId: string;
  displayName: string;
  /** Optional requested slug. The server builds the hostname from the base domain. */
  slug?: string;
  baseDomain: string | undefined;
  plan?: CloudInstance["plan"];
  size?: ComputeSize;
  image?: string;
  appVersion?: string;
  maxInstances?: number;
};

export type ProvisionResult = {
  instance: CloudInstance;
  /** Present only on the first successful issue. Later retries omit it. */
  ownerInviteToken: string | null;
};

export type ProvisionDeps = {
  registry: InstanceRegistry;
  runs: ProvisionRunStore;
  provider: ComputeProvider;
  now?: () => Date;
  retries?: number;
  /** Write the invite hash into the instance database. The token is not an input. */
  installOwnerInvite?: (instance: CloudInstance) => Promise<void>;
};

function stamp(now: Date): string {
  return now.toISOString();
}

function isPermanent(error: unknown): boolean {
  if (error instanceof HostnameTakenError) return true;
  if (error instanceof ProvisionError) {
    return error.code !== "unhealthy" && error.code !== "provision_failed";
  }
  return false;
}

async function withRetry<T>(times: number, work: () => Promise<T>): Promise<T> {
  let last: unknown;
  for (let attempt = 0; attempt < times; attempt += 1) {
    try {
      return await work();
    } catch (error) {
      if (isPermanent(error)) throw error;
      last = error;
    }
  }
  throw last;
}

async function chooseSlug(
  input: ProvisionInput,
  registry: InstanceRegistry,
  baseDomain: string,
  instanceId: string,
): Promise<string> {
  if (input.slug !== undefined) {
    const slug = input.slug.trim().toLowerCase();
    if (!isAllowedInstanceSlug(slug)) {
      throw new ProvisionError("invalid_slug", "The instance slug is not valid.");
    }
    const hostname = instanceHostname(slug, baseDomain);
    if (!hostname) throw new ProvisionError("invalid_slug", "The instance slug is not valid.");
    const reserved = await registry.hostnameReservation(hostname);
    if (reserved && reserved.instanceId !== instanceId) throw new HostnameTakenError();
    return slug;
  }
  const preferred = slugFromDisplayName(input.displayName);
  const candidates = [
    preferred,
    preferred ? `${preferred}-${instanceId.slice(0, 6)}` : undefined,
    `i${instanceId.slice(0, 12)}`,
  ].filter((slug): slug is string => Boolean(slug && isAllowedInstanceSlug(slug)));
  for (const slug of candidates) {
    const hostname = instanceHostname(slug, baseDomain);
    if (!hostname) continue;
    const reserved = await registry.hostnameReservation(hostname);
    if (!reserved || reserved.instanceId === instanceId) return slug;
  }
  throw new HostnameTakenError();
}

/**
 * Durable provision runner.
 * Each step is idempotent.
 * A failed run compensates started compute and marks the instance failed.
 * The hostname stays reserved so another organization cannot take it.
 */
export async function provisionInstance(
  input: ProvisionInput,
  deps: ProvisionDeps,
): Promise<ProvisionResult> {
  if (!cloudInstancesEnabled(input.switchValue)) {
    throw new CloudInstancesDisabledError();
  }
  const baseDomain = cloudBaseDomain(input.baseDomain);
  if (!baseDomain) {
    throw new ProvisionError("invalid_base_domain", "The base domain is not set.");
  }
  const displayName = input.displayName.trim();
  if (!displayName) {
    throw new ProvisionError("invalid_name", "The display name is required.");
  }
  const now = deps.now ?? (() => new Date());
  const retries = deps.retries ?? 3;

  const requestedSlug = input.slug?.trim().toLowerCase();
  const prior = requestedSlug
    ? (await deps.registry.listByOrganization(input.organizationId)).find(
        (row) =>
          !row.hostnameReleasedAt &&
          row.slug === requestedSlug &&
          row.observedStatus !== "deleting" &&
          row.observedStatus !== "deleted",
      )
    : undefined;
  const instanceId = prior?.instanceId ?? newInstanceId();
  const slug = prior?.slug ?? (await chooseSlug(input, deps.registry, baseDomain, instanceId));
  const hostname = instanceHostname(slug, baseDomain);
  if (!hostname) {
    throw new ProvisionError("invalid_slug", "The instance slug is not valid.");
  }

  const runForHost = (await deps.runs.getRun(input.organizationId, hostname)) ?? undefined;
  if (runForHost?.status === "succeeded") {
    const instance = await deps.registry.get(runForHost.instanceId);
    if (!instance || instance.organizationId !== input.organizationId) {
      throw new ProvisionError("not_found", "The instance is missing.");
    }
    if (instance.observedStatus === "deleting" || instance.observedStatus === "deleted") {
      throw new HostnameTakenError();
    }
    return { instance, ownerInviteToken: null };
  }

  const taken = await deps.registry.getByHostname(hostname);
  if (taken && taken.organizationId !== input.organizationId) {
    throw new HostnameTakenError();
  }
  const reserved = await deps.registry.hostnameReservation(hostname);
  if (reserved && reserved.instanceId !== (runForHost?.instanceId ?? instanceId)) {
    throw new HostnameTakenError();
  }
  if (reserved?.releasedAt) throw new HostnameTakenError();
  const retrying = Boolean(runForHost) || Boolean(prior);
  let reservedSlot = false;
  if (!retrying) {
    const limit = input.maxInstances ?? DEFAULT_MAX_INSTANCES_PER_ORG;
    reservedSlot = await deps.registry.tryReserveSlot(input.organizationId, limit);
    if (!reservedSlot) {
      throw new ProvisionError(
        "instance_limit",
        "The organization already has the maximum number of instances.",
      );
    }
  }

  const createdAt = stamp(now());
  const run: ProvisionRun = runForHost ?? {
    runId: newInstanceId(),
    organizationId: input.organizationId,
    hostname,
    instanceId,
    status: "running",
    completedSteps: [],
    ownerInviteHash: null,
    ownerInviteExpiresAt: null,
    createdAt,
    updatedAt: createdAt,
  };
  if (runForHost?.status === "failed") {
    run.completedSteps = run.completedSteps.filter(
      (step) => step !== "start_compute" && step !== "health_check" && step !== "activate",
    );
    const current = await deps.registry.get(run.instanceId);
    if (current && !current.ownerInviteUsedAt) {
      run.completedSteps = run.completedSteps.filter((step) => step !== "create_owner_invite");
      current.ownerInviteHash = null;
      current.ownerInviteExpiresAt = null;
      current.updatedAt = stamp(now());
      await deps.registry.update(current);
    }
  }
  run.status = "running";
  await deps.runs.putRun(run);

  let issuedToken: string | null = null;

  const saveRun = async () => {
    run.updatedAt = stamp(now());
    await deps.runs.putRun(run);
  };

  const mark = async (step: ProvisionStep) => {
    if (!run.completedSteps.includes(step)) run.completedSteps.push(step);
    await saveRun();
  };

  try {
    for (const step of PROVISION_STEPS) {
      if (run.completedSteps.includes(step)) continue;
      await withRetry(retries, async () => {
        if (step === "create_record") {
          const current = await deps.registry.get(run.instanceId);
          if (!current) {
            const record: CloudInstance = {
              instanceId: run.instanceId,
              organizationId: input.organizationId,
              displayName,
              slug,
              hostname,
              hostnameReleasedAt: null,
              provider: deps.provider.name,
              size: input.size ?? "basic",
              image: input.image ?? "dash-web",
              appVersion: cloudAppVersion(input.appVersion),
              previousSize: null,
              previousImage: null,
              previousAppVersion: null,
              databaseName: "",
              secretRef: `secret:${run.instanceId}`,
              desiredStatus: "provisioning",
              observedStatus: "provisioning",
              plan: input.plan ?? "free",
              upgradePolicy: "manual",
              ownerInviteHash: null,
              ownerInviteExpiresAt: null,
              ownerInviteUsedAt: null,
              lastActiveAt: null,
              deletedAt: null,
              deleteAfter: null,
              deleteClaimedAt: null,
              createdAt: stamp(now()),
              updatedAt: stamp(now()),
            };
            await deps.registry.insert(record);
          } else if (current.organizationId !== input.organizationId) {
            throw new HostnameTakenError();
          }
        }
        if (step === "reserve_hostname") {
          const current = await deps.registry.get(run.instanceId);
          if (!current) throw new ProvisionError("not_found", "The instance is missing.");
          await deps.registry.reserveHostname({
            hostname,
            instanceId: run.instanceId,
            organizationId: input.organizationId,
            releasedAt: null,
          });
          if (current.hostname !== hostname || current.slug !== slug) {
            current.hostname = hostname;
            current.slug = slug;
            current.updatedAt = stamp(now());
            await deps.registry.update(current);
          }
        }
        if (step === "allocate_database") {
          const current = await deps.registry.get(run.instanceId);
          if (!current) throw new ProvisionError("not_found", "The instance is missing.");
          if (!current.databaseName) {
            current.databaseName = databaseNameForInstance(run.instanceId);
            current.updatedAt = stamp(now());
            await deps.registry.update(current);
          }
        }
        if (step === "create_owner_invite") {
          const current = await deps.registry.get(run.instanceId);
          if (!current) throw new ProvisionError("not_found", "The instance is missing.");
          if (!current.ownerInviteHash) {
            const token = newOwnerInviteToken();
            const hash = await hashOwnerInviteToken(token);
            const expires = new Date(now().getTime() + OWNER_INVITE_TTL_MS).toISOString();
            current.ownerInviteHash = hash;
            current.ownerInviteExpiresAt = expires;
            current.updatedAt = stamp(now());
            await deps.registry.update(current);
            run.ownerInviteHash = hash;
            run.ownerInviteExpiresAt = expires;
            issuedToken = token;
          }
          const ready = await deps.registry.get(run.instanceId);
          if (ready?.ownerInviteHash && ready.ownerInviteExpiresAt && deps.installOwnerInvite) {
            await deps.installOwnerInvite(ready);
          }
        }
        if (step === "record_compute") {
          const current = await deps.registry.get(run.instanceId);
          if (!current) throw new ProvisionError("not_found", "The instance is missing.");
          current.size = input.size ?? current.size;
          current.image = input.image ?? current.image;
          current.appVersion = cloudAppVersion(input.appVersion ?? current.appVersion);
          current.provider = deps.provider.name;
          current.updatedAt = stamp(now());
          await deps.registry.update(current);
        }
        if (step === "start_compute") {
          const current = await deps.registry.get(run.instanceId);
          if (!current) throw new ProvisionError("not_found", "The instance is missing.");
          await deps.provider.start(run.instanceId, { size: current.size, image: current.image });
        }
        if (step === "health_check") {
          const health = await deps.provider.health(run.instanceId);
          if (!health.ok) throw new ProvisionError("unhealthy", "The instance is not healthy.");
        }
        if (step === "activate") {
          const current = await deps.registry.get(run.instanceId);
          if (!current) throw new ProvisionError("not_found", "The instance is missing.");
          current.desiredStatus = "active";
          current.observedStatus = "active";
          current.updatedAt = stamp(now());
          await deps.registry.update(current);
        }
      });
      await mark(step);
    }
    run.status = "succeeded";
    await saveRun();
    const instance = await deps.registry.get(run.instanceId);
    if (!instance) throw new ProvisionError("not_found", "The instance is missing.");
    return { instance, ownerInviteToken: issuedToken };
  } catch (error) {
    await compensate(run, deps, now);
    run.status = "failed";
    await saveRun();
    if (reservedSlot) {
      const created = await deps.registry.get(run.instanceId);
      if (!created) await deps.registry.releaseSlot(input.organizationId);
    }
    if (error instanceof HostnameTakenError || error instanceof ProvisionError) throw error;
    throw new ProvisionError("provision_failed", "The instance provision failed.");
  }
}

async function compensate(
  run: ProvisionRun,
  deps: ProvisionDeps,
  now: () => Date,
): Promise<void> {
  if (run.completedSteps.includes("start_compute") || run.completedSteps.includes("health_check")) {
    await deps.provider.stop(run.instanceId).catch(() => undefined);
  }
  const current = await deps.registry.get(run.instanceId);
  if (!current) return;
  if (current.organizationId !== run.organizationId) return;
  current.desiredStatus = "failed";
  current.observedStatus = "failed";
  current.updatedAt = stamp(now());
  await deps.registry.update(current);
}

/** Release a hostname. The name stays unavailable for a later instance. */
export async function releaseInstanceHostname(
  registry: InstanceRegistry,
  organizationId: string,
  instanceId: string,
  now: () => Date = () => new Date(),
): Promise<void> {
  const current = await registry.get(instanceId);
  if (!current || current.organizationId !== organizationId) {
    throw new ProvisionError("not_found", "The instance is missing.");
  }
  const releasedAt = stamp(now());
  await registry.releaseHostname(current.hostname, releasedAt);
  if (!current.hostnameReleasedAt) {
    await registry.releaseSlot(organizationId);
  }
}
