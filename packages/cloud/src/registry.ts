import type { CloudInstance, ProvisionRun } from "./types.ts";

export type HostnameReservation = {
  hostname: string;
  instanceId: string;
  organizationId: string;
  releasedAt: string | null;
};

export interface InstanceRegistry {
  get(instanceId: string): Promise<CloudInstance | undefined>;
  getByHostname(hostname: string): Promise<CloudInstance | undefined>;
  listByOrganization(organizationId: string): Promise<CloudInstance[]>;
  insert(instance: CloudInstance): Promise<void>;
  update(instance: CloudInstance): Promise<void>;
  /** Record a hostname. A hostname that already exists cannot be reserved again. */
  reserveHostname(reservation: HostnameReservation): Promise<void>;
  hostnameReservation(hostname: string): Promise<HostnameReservation | undefined>;
  /** Mark a hostname released. The name stays unavailable. */
  releaseHostname(hostname: string, releasedAt: string): Promise<void>;
}

export interface ProvisionRunStore {
  getRun(organizationId: string, hostname: string): Promise<ProvisionRun | undefined>;
  putRun(run: ProvisionRun): Promise<void>;
}

export class HostnameTakenError extends Error {
  constructor() {
    super("This hostname is already reserved.");
    this.name = "HostnameTakenError";
  }
}

function copyInstance(row: CloudInstance): CloudInstance {
  return { ...row };
}

function copyRun(row: ProvisionRun): ProvisionRun {
  return { ...row, completedSteps: [...row.completedSteps] };
}

/** Memory registry for tests. A released hostname stays unavailable. */
export class MemoryInstanceRegistry implements InstanceRegistry, ProvisionRunStore {
  readonly instances = new Map<string, CloudInstance>();
  readonly runs = new Map<string, ProvisionRun>();
  readonly hostnames = new Map<string, HostnameReservation>();

  async get(instanceId: string): Promise<CloudInstance | undefined> {
    const row = this.instances.get(instanceId);
    return row ? copyInstance(row) : undefined;
  }

  async getByHostname(hostname: string): Promise<CloudInstance | undefined> {
    for (const row of this.instances.values()) {
      if (row.hostname === hostname) return copyInstance(row);
    }
    return undefined;
  }

  async listByOrganization(organizationId: string): Promise<CloudInstance[]> {
    return [...this.instances.values()]
      .filter((row) => row.organizationId === organizationId)
      .map(copyInstance);
  }

  async insert(instance: CloudInstance): Promise<void> {
    if (this.instances.has(instance.instanceId)) {
      throw new Error("The instance id already exists.");
    }
    const taken = await this.getByHostname(instance.hostname);
    if (taken) throw new HostnameTakenError();
    this.instances.set(instance.instanceId, copyInstance(instance));
  }

  async update(instance: CloudInstance): Promise<void> {
    const current = this.instances.get(instance.instanceId);
    if (!current) throw new Error("The instance is missing.");
    if (current.hostname !== instance.hostname) {
      const taken = await this.getByHostname(instance.hostname);
      if (taken && taken.instanceId !== instance.instanceId) throw new HostnameTakenError();
    }
    this.instances.set(instance.instanceId, copyInstance(instance));
  }

  async reserveHostname(reservation: HostnameReservation): Promise<void> {
    const current = this.hostnames.get(reservation.hostname);
    if (current && current.instanceId !== reservation.instanceId) {
      throw new HostnameTakenError();
    }
    if (current?.releasedAt) throw new HostnameTakenError();
    this.hostnames.set(reservation.hostname, { ...reservation });
  }

  async hostnameReservation(hostname: string): Promise<HostnameReservation | undefined> {
    const row = this.hostnames.get(hostname);
    return row ? { ...row } : undefined;
  }

  async releaseHostname(hostname: string, releasedAt: string): Promise<void> {
    const current = this.hostnames.get(hostname);
    if (!current) return;
    this.hostnames.set(hostname, { ...current, releasedAt });
    const instance = this.instances.get(current.instanceId);
    if (instance) {
      instance.hostnameReleasedAt = releasedAt;
      instance.observedStatus = "stopped";
      instance.desiredStatus = "stopped";
    }
  }

  async getRun(organizationId: string, hostname: string): Promise<ProvisionRun | undefined> {
    const row = this.runs.get(`${organizationId}:${hostname}`);
    return row ? copyRun(row) : undefined;
  }

  async putRun(run: ProvisionRun): Promise<void> {
    this.runs.set(`${run.organizationId}:${run.hostname}`, copyRun(run));
  }
}
