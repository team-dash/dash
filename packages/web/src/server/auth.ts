import {
  type ApiTokenScope,
  type PublicApiToken,
  type PublicUser,
  isApiTokenFormat,
  publicTokenPrefix,
} from "@dash/core";
import { needsEmailVerification } from "./account-email.ts";
import { getEnv, multiTenancyEnabled } from "./env.ts";
import { accounts, authenticateAccount, findActiveAccount, type AccountDoc } from "./tenancy/accounts.ts";
import { getWorkspace } from "./services/workspaces.ts";
import { MongoServerError } from "mongodb";
import {
  apiTokens,
  apiUsers,
  nowIso,
  sessions,
  settingsCollection,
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
  SESSION_COOKIE,
  SESSION_TTL_MS,
  bearerToken,
  parseCookies,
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

/** A pending account cannot sign in. Older documents have no state and stay active. */
export function isActiveAccount(user: Pick<UserDoc, "accountState">): boolean {
  return user.accountState !== "pending";
}

export function countUsers(): Promise<number> {
  return users().then((collection) =>
    collection.countDocuments({ accountState: { $ne: "pending" } }),
  );
}

export async function createUser(input: {
  email: string;
  name: string;
  password: string;
  role: PublicUser["role"];
  accountState?: "pending";
  /** True when the person opened a link that Dash sent to this email. */
  emailVerified?: boolean;
}): Promise<PublicUser> {
  const id = randomId();
  const createdAt = nowIso();
  const passwordHash = await hashPassword(input.password);
  try {
    await (
      await users()
    ).insertOne({
      _id: id,
      email: input.email,
      name: input.name,
      role: input.role,
      passwordHash,
      createdAt,
      ...(input.accountState === "pending" ? { accountState: "pending" as const } : {}),
      ...(input.emailVerified ? { emailVerifiedAt: createdAt } : {}),
    });
  } catch (error) {
    if (error instanceof MongoServerError && error.code === 11000) {
      throw new EmailTakenError();
    }
    throw error;
  }
  return {
    id,
    email: input.email,
    name: input.name,
    role: input.role,
    createdAt,
  };
}

/** Replace the name and password on a pending account. An active account is left unchanged. */
export async function revisePendingAccount(
  userId: string,
  input: { name: string; password: string },
): Promise<boolean> {
  const passwordHash = await hashPassword(input.password);
  const result = await (
    await users()
  ).updateOne(
    { _id: userId, accountState: "pending" },
    { $set: { name: input.name, passwordHash } },
  );
  return result.matchedCount === 1;
}

/** Mark a pending account active and return it. */
export async function activateAccount(userId: string): Promise<PublicUser> {
  const row = await (
    await users()
  ).findOneAndUpdate(
    { _id: userId },
    { $set: { accountState: "active" } },
    { returnDocument: "after" },
  );
  if (!row || !isActiveAccount(row)) {
    throw new Error("User not found");
  }
  return toPublicUser(row);
}

async function bootstrapAdminId(): Promise<string | undefined> {
  const settings = await settingsCollection<{ _id: string; adminUserId?: string }>("settings");
  const doc = await settings.findOne({ _id: "bootstrap" });
  return doc?.adminUserId;
}

/**
 * Activate the account that already claimed the first admin.
 * Return undefined when this account does not own that claim.
 */
export async function finishBootstrapAdmin(userId: string): Promise<PublicUser | undefined> {
  if ((await bootstrapAdminId()) !== userId) {
    return undefined;
  }
  const row = await (
    await users()
  ).findOneAndUpdate(
    { _id: userId },
    { $set: { role: "admin", accountState: "active", bootstrapClaim: true } },
    { returnDocument: "after" },
  );
  return row ? toPublicUser(row) : undefined;
}

/** Remove a pending account. Skip an account that started the first-admin claim. */
export async function releasePendingAccount(userId: string): Promise<void> {
  await (
    await users()
  ).deleteOne({
    _id: userId,
    accountState: "pending",
    bootstrapClaim: { $ne: true },
  });
}

export async function findUserByEmail(email: string): Promise<UserDoc | undefined> {
  const row = await (await users()).findOne({ email });
  return row ?? undefined;
}

export async function findUserById(id: string): Promise<UserDoc | undefined> {
  const row = await (await users()).findOne({ _id: id });
  return row ?? undefined;
}

async function writeBootstrapAdminId(userId: string): Promise<boolean> {
  const settings = await settingsCollection<{ _id: string; adminUserId?: string }>("settings");
  try {
    const doc = await settings.findOneAndUpdate(
      { _id: "bootstrap" },
      { $setOnInsert: { adminUserId: userId } },
      { upsert: true, returnDocument: "after" },
    );
    return doc?.adminUserId === userId;
  } catch (error) {
    if (!(error instanceof MongoServerError) || error.code !== 11000) {
      throw error;
    }
    return (await settings.findOne({ _id: "bootstrap" }))?.adminUserId === userId;
  }
}

async function clearBootstrapClaim(userId: string): Promise<void> {
  await (
    await users()
  ).updateOne({ _id: userId, accountState: "pending" }, { $unset: { bootstrapClaim: "" } });
}

/**
 * The first successful claim on an empty app database becomes admin.
 * The user row records the claim before the bootstrap document is written.
 * Later callers are not promoted.
 */
export async function grantInitialAdmin(userId: string): Promise<boolean> {
  const marked = await (
    await users()
  ).updateOne({ _id: userId, bootstrapClaim: { $ne: true } }, { $set: { bootstrapClaim: true } });
  if (marked.matchedCount !== 1) {
    const user = await findUserById(userId);
    if (!user?.bootstrapClaim) {
      return false;
    }
  }
  const won = await writeBootstrapAdminId(userId);
  if (!won) {
    await clearBootstrapClaim(userId);
    return false;
  }
  const result = await (
    await users()
  ).updateOne(
    { _id: userId },
    { $set: { role: "admin", accountState: "active", bootstrapClaim: true } },
  );
  if (result.matchedCount !== 1) {
    throw new Error("The first account was not activated");
  }
  return true;
}

/**
 * The member of the current organization, or undefined. In multi-tenant mode
 * the account must also be active. The account holds the current name and email.
 */
export async function findActiveMember(userId: string): Promise<PublicUser | undefined> {
  const user = await findUserById(userId);
  if (!user || !isActiveAccount(user)) return undefined;
  if (!multiTenancyEnabled()) return toPublicUser(user);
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
  if (!user || !isActiveAccount(user)) {
    throw new Error("User not found");
  }
}

export async function authenticatePassword(
  email: string,
  password: string,
): Promise<PublicUser | undefined> {
  const user = await findUserByEmail(email);
  if (!user) {
    return undefined;
  }
  const ok = await verifyPassword(password, user.passwordHash);
  if (!ok || !isActiveAccount(user)) {
    return undefined;
  }
  return toPublicUser(user);
}

export async function createSession(userId: string): Promise<string> {
  if (multiTenancyEnabled()) {
    if (!(await findActiveAccount(userId))) throw new Error("Account not found");
  } else {
    await assertUserExists(userId);
  }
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

/** The signed-in account in multi-tenant mode, without an organization. */
export async function sessionAccount(request: Request): Promise<AccountDoc | undefined> {
  const token = parseCookies(request.headers.get("cookie"))[SESSION_COOKIE];
  const owner = token ? await sessionOwner(token) : undefined;
  return owner ? findActiveAccount(owner) : undefined;
}

/** Check a password in multi-tenant mode. The result has no role, because a role belongs to an organization. */
export async function authenticateAccountPassword(email: string, password: string) {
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
  const cookies = parseCookies(request.headers.get("cookie"));
  const sessionToken = cookies[SESSION_COOKIE];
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
  let passwordHash = user.passwordHash;
  if (patch.password) {
    passwordHash = await hashPassword(patch.password);
  }
  if (multiTenancyEnabled()) {
    await (await accounts()).updateOne(
      { _id: userId },
      { $set: { name, ...(patch.password ? { passwordHash } : {}) } },
    );
    await (await users()).updateOne({ _id: userId }, { $set: { name } });
    return { ...toPublicUser(user), name };
  }
  await (await users()).updateOne({ _id: userId }, { $set: { name, passwordHash } });
  return { ...toPublicUser(user), name };
}
