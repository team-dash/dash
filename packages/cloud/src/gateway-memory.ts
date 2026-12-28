import type { CloudInstance } from "./types.ts";
import type {
  GatewayGrant,
  GatewayOAuthClient,
  GatewayOAuthCode,
  GatewayOAuthStore,
} from "./gateway-oauth.ts";

function copy<T>(value: T): T {
  return structuredClone(value);
}

/** Memory OAuth store for tests. */
export class MemoryGatewayOAuthStore implements GatewayOAuthStore {
  readonly clients = new Map<string, GatewayOAuthClient>();
  readonly codes = new Map<string, GatewayOAuthCode>();
  readonly grants = new Map<string, GatewayGrant>();

  async insertClient(client: GatewayOAuthClient): Promise<void> {
    this.clients.set(client.clientId, copy(client));
  }

  async getClient(clientId: string): Promise<GatewayOAuthClient | undefined> {
    const row = this.clients.get(clientId);
    return row ? copy(row) : undefined;
  }

  async insertCode(code: GatewayOAuthCode): Promise<void> {
    this.codes.set(code.codeId, copy(code));
  }

  async getCodeByHash(codeHash: string): Promise<GatewayOAuthCode | undefined> {
    for (const row of this.codes.values()) {
      if (row.codeHash === codeHash) return copy(row);
    }
    return undefined;
  }

  async claimCode(codeId: string, usedAt: string): Promise<boolean> {
    const row = this.codes.get(codeId);
    if (!row || row.usedAt) return false;
    row.usedAt = usedAt;
    return true;
  }

  async insertGrant(grant: GatewayGrant): Promise<void> {
    this.grants.set(grant.grantId, copy(grant));
  }

  async getGrant(grantId: string): Promise<GatewayGrant | undefined> {
    const row = this.grants.get(grantId);
    return row ? copy(row) : undefined;
  }

  async findGrantByAccessHash(accessTokenHash: string): Promise<GatewayGrant | undefined> {
    for (const row of this.grants.values()) {
      if (row.accessTokenHash === accessTokenHash) return copy(row);
    }
    return undefined;
  }

  async findGrantByRefreshHash(refreshTokenHash: string): Promise<GatewayGrant | undefined> {
    for (const row of this.grants.values()) {
      if (row.refreshTokenHash === refreshTokenHash) return copy(row);
    }
    return undefined;
  }

  async findGrantByPreviousRefreshHash(refreshTokenHash: string): Promise<GatewayGrant | undefined> {
    for (const row of this.grants.values()) {
      if (row.previousRefreshTokenHash === refreshTokenHash) return copy(row);
    }
    return undefined;
  }

  async rotateGrantTokens(input: {
    grantId: string;
    expectedRefreshHash: string | null;
    accessTokenHash: string;
    refreshTokenHash: string;
    previousRefreshTokenHash: string | null;
    accessExpiresAt: string;
    grantExpiresAt: string;
  }): Promise<boolean> {
    const row = this.grants.get(input.grantId);
    if (!row || row.revokedAt) return false;
    if (input.expectedRefreshHash === null) {
      if (row.refreshTokenHash !== null) return false;
    } else if (row.refreshTokenHash !== input.expectedRefreshHash) {
      return false;
    }
    row.accessTokenHash = input.accessTokenHash;
    row.refreshTokenHash = input.refreshTokenHash;
    row.previousRefreshTokenHash = input.previousRefreshTokenHash;
    row.accessExpiresAt = input.accessExpiresAt;
    row.grantExpiresAt = input.grantExpiresAt;
    return true;
  }

  async revokeGrant(grantId: string, revokedAt: string): Promise<void> {
    const row = this.grants.get(grantId);
    if (row && !row.revokedAt) row.revokedAt = revokedAt;
  }
}

export type MemoryWorkspace = {
  workspaceId: string;
  name: string;
  role: string;
};

export type MemoryMember = {
  email: string;
  workspaces: MemoryWorkspace[];
};

/** Memory membership for gateway tests. */
export class MemoryGatewayMembership {
  readonly owners = new Map<string, string>();
  readonly emails = new Map<string, string>();
  readonly instances = new Map<string, CloudInstance>();
  readonly members = new Map<string, MemoryMember[]>();

  setOwner(accountId: string, organizationId: string, email: string): void {
    this.owners.set(accountId, organizationId);
    this.emails.set(accountId, email.toLowerCase());
  }

  async accountEmail(accountId: string): Promise<string | undefined> {
    return this.emails.get(accountId);
  }

  setInstance(instance: CloudInstance): void {
    this.instances.set(instance.instanceId, instance);
  }

  setMember(instanceId: string, member: MemoryMember): void {
    const rows = this.members.get(instanceId) ?? [];
    rows.push(member);
    this.members.set(instanceId, rows);
  }

  async accountStillOwner(accountId: string, organizationId: string): Promise<boolean> {
    return this.owners.get(accountId) === organizationId;
  }

  async instanceForOrg(
    organizationId: string,
    instanceId: string,
  ): Promise<CloudInstance | undefined> {
    const row = this.instances.get(instanceId);
    if (!row || row.organizationId !== organizationId) return undefined;
    return row;
  }

  async workspaceAccess(
    instance: CloudInstance,
    email: string,
    workspaceId: string,
  ): Promise<{ userId: string; role: string } | undefined> {
    const member = (this.members.get(instance.instanceId) ?? []).find(
      (row) => row.email === email.toLowerCase(),
    );
    const workspace = member?.workspaces.find((row) => row.workspaceId === workspaceId);
    if (!member || !workspace) return undefined;
    return { userId: member.email, role: workspace.role };
  }

  async listWorkspaces(
    instance: CloudInstance,
    email: string,
  ): Promise<MemoryWorkspace[]> {
    const member = (this.members.get(instance.instanceId) ?? []).find(
      (row) => row.email === email.toLowerCase(),
    );
    return member ? [...member.workspaces] : [];
  }
}
