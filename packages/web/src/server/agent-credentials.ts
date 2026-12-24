import { randomBytes } from "node:crypto";
import type { ApiTokenScope } from "@dash/core";
import { agentCredentials, nowIso, type AgentCredentialDoc } from "./db.ts";
import { hashSecret, safeEqualHex } from "./crypto.ts";
import { randomId } from "./crypto.ts";
import { findUserById, toPublicUser } from "./auth.ts";
import { isRefreshRole, type RefreshRole } from "./refresh/roles.ts";
import type { AuthContext } from "./http.ts";

export const AGENT_CREDENTIAL_PREFIX = "dash_agent_";

export function isAgentCredentialFormat(token: string): boolean {
  if (!token.startsWith(AGENT_CREDENTIAL_PREFIX)) return false;
  const body = token.slice(AGENT_CREDENTIAL_PREFIX.length);
  return body.length >= 32 && /^[A-Za-z0-9_-]+$/.test(body);
}

function generateAgentSecret(): string {
  return `${AGENT_CREDENTIAL_PREFIX}${randomBytes(32).toString("base64url")}`;
}

export interface PublicAgentCredential {
  id: string;
  workspaceId: string;
  name: string;
  prefix: string;
  scopes: ApiTokenScope[];
  role: RefreshRole;
  createdAt: string;
  lastUsedAt: string | null;
  expiresAt: string | null;
}

function toPublic(row: AgentCredentialDoc): PublicAgentCredential {
  return {
    id: row._id,
    workspaceId: row.workspaceId,
    name: row.name,
    prefix: row.prefix,
    scopes: row.toolScopes as ApiTokenScope[],
    role: row.role,
    createdAt: row.createdAt,
    lastUsedAt: row.lastUsedAt,
    expiresAt: row.expiresAt,
  };
}

export async function issueAgentCredential(input: {
  userId: string;
  workspaceId: string;
  name: string;
  scopes: ApiTokenScope[];
  role: RefreshRole;
  expiresAt: string | null;
}): Promise<{ secret: string; record: PublicAgentCredential }> {
  const secret = generateAgentSecret();
  const row: AgentCredentialDoc = {
    _id: randomId(),
    workspaceId: input.workspaceId,
    userId: input.userId,
    name: input.name,
    secretHash: hashSecret(secret),
    prefix: secret.slice(0, AGENT_CREDENTIAL_PREFIX.length + 8),
    toolScopes: input.scopes,
    role: input.role,
    expiresAt: input.expiresAt,
    revokedAt: null,
    lastUsedAt: null,
    createdAt: nowIso(),
  };
  await (await agentCredentials()).insertOne(row);
  return { secret, record: toPublic(row) };
}

export async function listAgentCredentials(userId: string): Promise<PublicAgentCredential[]> {
  const rows = await (await agentCredentials()).find({ userId, revokedAt: null }).sort({ createdAt: -1 }).toArray();
  return rows.map(toPublic);
}

export async function revokeAgentCredential(userId: string, id: string): Promise<boolean> {
  const result = await (await agentCredentials()).updateOne(
    { _id: id, userId, revokedAt: null },
    { $set: { revokedAt: nowIso() } },
  );
  return result.matchedCount === 1;
}

export async function authenticateAgentCredential(token: string): Promise<AuthContext | undefined> {
  if (!isAgentCredentialFormat(token)) return undefined;
  const row = await (await agentCredentials()).findOne({ secretHash: hashSecret(token), revokedAt: null });
  if (!row) return undefined;
  if (row.expiresAt && Date.parse(row.expiresAt) <= Date.now()) return undefined;
  if (!safeEqualHex(hashSecret(token), row.secretHash)) return undefined;
  const user = await findUserById(row.userId);
  if (!user) return undefined;
  await (await agentCredentials()).updateOne({ _id: row._id }, { $set: { lastUsedAt: nowIso() } });
  return {
    user: toPublicUser(user),
    scopes: row.toolScopes as ApiTokenScope[],
    via: "token",
    tokenKind: "token",
    tokenId: row._id,
    workspaceId: row.workspaceId,
    refreshRole: isRefreshRole(row.role) ? row.role : "data_analyst",
  };
}
