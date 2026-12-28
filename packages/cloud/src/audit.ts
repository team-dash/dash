import { newInstanceId } from "./ids.ts";
import type { CloudAuditAction, CloudAuditRecord } from "./types.ts";

export interface CloudAuditStore {
  append(record: CloudAuditRecord): Promise<void>;
  listByOrganization(organizationId: string, limit?: number): Promise<CloudAuditRecord[]>;
}

function copy(record: CloudAuditRecord): CloudAuditRecord {
  return { ...record };
}

/** Memory audit store for tests. */
export class MemoryCloudAuditStore implements CloudAuditStore {
  readonly records: CloudAuditRecord[] = [];

  async append(record: CloudAuditRecord): Promise<void> {
    this.records.push(copy(record));
  }

  async listByOrganization(organizationId: string, limit = 100): Promise<CloudAuditRecord[]> {
    return this.records
      .filter((row) => row.organizationId === organizationId)
      .slice(-limit)
      .map(copy);
  }
}

export function newAuditRecord(input: {
  organizationId: string;
  actorId: string;
  instanceId?: string | null;
  action: CloudAuditAction;
  ok: boolean;
  code?: string | null;
  now?: Date;
}): CloudAuditRecord {
  return {
    auditId: newInstanceId(),
    organizationId: input.organizationId,
    actorId: input.actorId,
    instanceId: input.instanceId ?? null,
    action: input.action,
    ok: input.ok,
    code: input.code ?? null,
    createdAt: (input.now ?? new Date()).toISOString(),
  };
}
