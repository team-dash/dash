import {
  type ApiTokenScope,
  type PublicApiToken,
  type PublicUser,
  isApiTokenFormat,
  publicTokenPrefix,
} from "@dash/core";
import { needsEmailVerification } from "./account-email.ts";
import { getEnv } from "./env.ts";
import { accounts, authenticateAccount, findActiveAccount, type AccountDoc } from "./tenancy/accounts.ts";
import { getWorkspace } from "./services/workspaces.ts";
import {
  apiTokens,
  apiUsers,
  nowIso,
  sessions,
  users,
  type ApiTokenDoc,
  type UserDoc,
} from "./db.ts";
import {
  generateApiToken,
  generateSessionToken,
  hashPassword,
  hashSecret,
  randomId,
  safeEqualHex,
  verifyPassword,
} from "./crypto.ts";
import {
  type AuthContext,
  SESSION_TTL_MS,
  bearerToken,
  sessionTokenOf,
} from "./http.ts";

export class EmailTakenError extends Error {
  constructor() {
    super("Email already registered");
    this.name = "EmailTakenError";
  }
}

export function toPublicUser(row: UserDoc): PublicUser {
  return {
    id: row._id,
    email: row.email,
    name: row.name,
    role: row.role,
    createdAt: row.createdAt,
  };
}

/** A member that an admin removes has no access. */
export function isActiveMember(member: Pick<UserDoc, "removing">): boolean {
  return member.removing === undefined;
}

export async function findUserByEmail(email: string): Promise<UserDoc | undefined> {
  const row = await (await users()).findOne({ email });
  return row ?? undefined;
}

export async function findUserById(id: string): Promise<UserDoc | undefined> {
  const row = await (await users()).findOne({ _id: id });
  return row ?? undefined;
}

/**
 * The member of the current organization, or undefined. The account must also
 * be active. It holds the current name and email.
 */
export async function findActiveMember(userId: string): Promise<PublicUser | undefined> {
  const user = await findUserById(userId);
  if (!user || !isActiveMember(user)) return undefined;
  const account = await findActiveAccount(userId);
  if (!account) return undefined;
  if (account.name !== user.name || account.email !== user.email) {
    // The member list and the invitations show this copy.
    await (await users()).updateOne({ _id: userId }, { $set: { name: account.name, email: account.email } });
  }
  return { ...toPublicUser(user), name: account.name, email: account.email };
}

export async function assertUserExists(userId: string): Promise<void> {
  const user = await findUserById(userId);
  if (!user || !isActiveMember(user)) {
    throw new Error("User not found");
  }
}

export async function createSession(userId: string): Promise<string> {
  if (!(await findActiveAccount(userId))) throw new Error("Account not found");
  if (await needsEmailVerification(userId)) throw new Error("This person did not confirm the email address");
  const token = generateSessionToken();
  const expires = new Date(Date.now() + SESSION_TTL_MS).toISOString();
  await (
    await sessions()
  ).insertOne({
    _id: randomId(),
    userId,
    tokenHash: hashSecret(token),
    expiresAt: expires,
    createdAt: nowIso(),
  });
  return token;
}

export async function deleteSessionByToken(token: string): Promise<void> {
  await (await sessions()).deleteOne({ tokenHash: hashSecret(token) });
}

/** The person that a session cookie belongs to. This check does not look at membership. */
async function sessionOwner(token: string): Promise<string | undefined> {
  const collection = await sessions();
  const session = await collection.findOne({ tokenHash: hashSecret(token) });
  if (!session) {
    return undefined;
  }
  if (new Date(session.expiresAt).getTime() <= Date.now()) {
    await collection.deleteOne({ _id: session._id });
    return undefined;
  }
  return session.userId;
}

/** The signed-in account, without an organization. */
export async function sessionAccount(request: Request): Promise<AccountDoc | undefined> {
  const token = sessionTokenOf(request);
  const owner = token ? await sessionOwner(token) : undefined;
  return owner ? findActiveAccount(owner) : undefined;
}

/** Check a password. The result has no role, because a role belongs to an organization. */
export async function authenticatePassword(email: string, password: string) {
  const account = await authenticateAccount(email, password);
  return account ? { id: account._id, email: account.email, name: account.name } : undefined;
}

/** A token write of `lastUsedAt` happens at most once in this interval. */
const LAST_USED_WRITE_INTERVAL_MS = 60_000;

export function toPublicToken(row: ApiTokenDoc): PublicApiToken {
  return {
    workspaceId: row.workspaceId,
    id: row._id,
    kind: row.kind ?? "token",
    apiUserId: row.apiUserId ?? null,
    clientName: row.clientName ?? null,
    name: row.name,
    prefix: row.prefix,
    scopes: row.scopes as ApiTokenScope[],
    createdAt: row.createdAt,
    lastUsedAt: row.lastUsedAt,
    expiresAt: row.expiresAt,
    refreshRole: row.scopes.includes("mcp") ? (row.refreshRole ?? "data_analyst") : null,
  };
}

export async function listTokens(userId: string) {
  const rows = await (await apiTokens())
    .find({ userId, revokedAt: null })
    .sort({ createdAt: -1 })
    .toArray();
  return rows.map(toPublicToken);
}

export async function issueApiToken(input: {
  userId: string;
  workspaceId: string;
  name: string;
  scopes: ApiTokenScope[];
  expiresAt: string | null;
  refreshRole?: "data_analyst" | "data_management";
}): Promise<{ token: string; record: Awaited<ReturnType<typeof listTokens>>[number] }> {
  await assertUserExists(input.userId);
  await getWorkspace(toPublicUser((await findUserById(input.userId))!), input.workspaceId);
  const token = generateApiToken();
  const id = randomId();
  const createdAt = nowIso();
  const prefix = publicTokenPrefix(token);
  const record = {
    _id: id,
    kind: "token" as const,
    workspaceId: input.workspaceId,
    userId: input.userId,
    name: input.name,
    tokenHash: hashSecret(token),
    prefix,
    scopes: input.scopes,
    expiresAt: input.expiresAt,
    lastUsedAt: null,
    revokedAt: null,
    createdAt,
    ...(input.scopes.includes("mcp")
      ? { refreshRole: input.refreshRole ?? "data_analyst" }
      : {}),
  };
  await (await apiTokens()).insertOne(record);
  return { token, record: toPublicToken(record) };
}

export async function revokeApiToken(userId: string, tokenId: string): Promise<boolean> {
  const result = await (
    await apiTokens()
  ).updateOne(
    { _id: tokenId, userId, revokedAt: null },
    { $set: { revokedAt: nowIso() } },
  );
  return result.matchedCount === 1;
}

async function tokenAuth(token: string): Promise<AuthContext | undefined> {
  if (!isApiTokenFormat(token)) {
    return undefined;
  }
  const collection = await apiTokens();
  const row = await collection.findOne({ tokenHash: hashSecret(token), revokedAt: null });
  if (!row) {
    return undefined;
  }
  if (row.expiresAt && new Date(row.expiresAt).getTime() <= Date.now()) {
    return undefined;
  }
  if (row.accessTokenExpiresAt && new Date(row.accessTokenExpiresAt).getTime() <= Date.now()) {
    return undefined;
  }
  const presented = hashSecret(token);
  if (!safeEqualHex(presented, row.tokenHash)) {
    return undefined;
  }
  // A deleted API user stops all of its tokens, also before each token gets `revokedAt`.
  if (row.apiUserId && !(await (await apiUsers()).findOne({ _id: row.apiUserId, deletedAt: null }))) {
    return undefined;
  }
  const user = await findActiveMember(row.userId);
  if (!user) {
    return undefined;
  }
  if (!row.lastUsedAt || Date.parse(row.lastUsedAt) <= Date.now() - LAST_USED_WRITE_INTERVAL_MS) {
    await collection.updateOne({ _id: row._id }, { $set: { lastUsedAt: nowIso() } });
  }
  return {
    user,
    scopes: row.scopes as ApiTokenScope[],
    via: "token",
    tokenKind: row.kind ?? "token",
    tokenId: row._id,
    workspaceId: row.workspaceId,
    refreshRole: row.scopes.includes("mcp") ? (row.refreshRole === "data_management" ? "data_management" : "data_analyst") : undefined,
  };
}

export async function resolveAuth(request: Request): Promise<AuthContext | undefined> {
  const token = bearerToken(request);
  if (token) {
    const api = await tokenAuth(token);
    if (api) return api;
    const { authenticateAgentCredential } = await import("./agent-credentials.ts");
    return authenticateAgentCredential(token);
  }
  const sessionToken = sessionTokenOf(request);
  if (!sessionToken) {
    return undefined;
  }
  const owner = await sessionOwner(sessionToken);
  const user = owner ? await findActiveMember(owner) : undefined;
  if (!user) {
    return undefined;
  }
  return {
    user,
    scopes: ["read", "write", "mcp"],
    via: "session",
  };
}

export async function updateUser(
  userId: string,
  patch: { name?: string; password?: string },
): Promise<PublicUser> {
  const user = await findUserById(userId);
  if (!user) {
    throw new Error("User not found");
  }
  const name = patch.name?.trim() || user.name;
  const password = patch.password ? { passwordHash: await hashPassword(patch.password) } : {};
  await (await accounts()).updateOne({ _id: userId }, { $set: { name, ...password } });
  await (await users()).updateOne({ _id: userId }, { $set: { name } });
  return { ...toPublicUser(user), name };
}
