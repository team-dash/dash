import { randomBytes } from "node:crypto";
import type { Collection, Filter } from "mongodb";
import { hashPassword, hashSecret, verifyPassword } from "./crypto.ts";
import { agentCredentials, apiTokens, emailTokens, nowIso, sessions, users, type EmailTokenDoc } from "./db.ts";
import { emailLink, sendEmail, type EmailMessage } from "./email.ts";
import { emailVerificationEnabled, multiTenancyEnabled } from "./env.ts";
import { returnAttempt, takeAttempt } from "./limits.ts";
import { forgetAttempts, limitedPasswordCheck } from "./sign-in-limit.ts";
import { accounts, inEachOrganization } from "./tenancy/accounts.ts";

const HOUR = 60 * 60 * 1000;
const TOKEN_TTL_MS = { verify: 24 * HOUR, reset: HOUR };
const EMAILS_PER_HOUR = 5;

/**
 * The part of a person that proves the identity. In multi-tenant mode this is
 * the account. With one organization it is the user.
 */
interface IdentityDoc {
  _id: string;
  email: string;
  passwordHash: string;
  emailVerifiedAt?: string | null;
  disabledAt?: string | null;
  accountState?: "active" | "pending";
}

function identities(): Promise<Collection<IdentityDoc>> {
  return (multiTenancyEnabled() ? accounts() : users()) as unknown as Promise<Collection<IdentityDoc>>;
}

async function findIdentity(filter: Filter<IdentityDoc>): Promise<IdentityDoc | undefined> {
  const active = { disabledAt: null, accountState: { $ne: "pending" as const } };
  return (await (await identities()).findOne({ $and: [filter, active] })) ?? undefined;
}

/** True when this person must first open a link that Dash sent to their email. */
export async function needsEmailVerification(accountId: string): Promise<boolean> {
  return emailVerificationEnabled() && !(await findIdentity({ _id: accountId }))?.emailVerifiedAt;
}

async function newToken(kind: EmailTokenDoc["kind"], accountId: string): Promise<string> {
  const token = randomBytes(32).toString("base64url");
  const expiresAt = new Date(Date.now() + TOKEN_TTL_MS[kind]);
  await (await emailTokens()).insertOne({ _id: hashSecret(token), kind, accountId, expiresAt });
  return token;
}

/** Send an email that counts for a limit. An email that did not leave does not count. */
async function sendLimited(key: string, message: EmailMessage): Promise<void> {
  try {
    await sendEmail(message);
  } catch (cause) {
    await returnAttempt(key);
    throw cause;
  }
}

/** The password hash of an active person. A sign-in compares it again after it adds the session. */
export async function passwordHashOf(person: { email: string } | { _id: string }): Promise<string | undefined> {
  return (await findIdentity(person))?.passwordHash;
}

/** Send the link that confirms an address. After too many emails, the earlier links still work. */
export async function sendVerificationEmail(accountId: string): Promise<void> {
  const identity = await findIdentity({ _id: accountId });
  const key = `email-verify:${identity?.email}`;
  if (!identity || !(await takeAttempt(key, EMAILS_PER_HOUR, HOUR))) return;
  await sendLimited(key, {
    to: identity.email,
    subject: "Confirm your email address for Dash",
    reason: "Someone signed in to Dash with this email address.",
    action: "Confirm this address",
    url: emailLink("/verify-email", await newToken("verify", identity._id)),
    expiry: "The link works for 24 hours. If you did not sign in, ignore this email.",
  });
}

/** Send a link to set a new password. The caller does not learn if the address has an account. */
export async function sendPasswordReset(email: string): Promise<void> {
  const key = `email-reset:${email}`;
  if (!(await takeAttempt(key, EMAILS_PER_HOUR, HOUR))) return;
  const identity = await findIdentity({ email });
  if (!identity) return;
  await sendLimited(key, {
    to: identity.email,
    subject: "Set a new password for Dash",
    reason: "Someone asked for a new password for this email address.",
    action: "Set a new password",
    url: emailLink("/reset-password", await newToken("reset", identity._id)),
    expiry: "The link works one time, for 1 hour. If you did not ask for it, ignore this email.",
  });
}

async function findToken(kind: EmailTokenDoc["kind"], token: string): Promise<EmailTokenDoc | undefined> {
  const row = await (await emailTokens()).findOne({ _id: hashSecret(token), kind, expiresAt: { $gt: new Date() } });
  return row ?? undefined;
}

/** Use a token one time. Two requests with the same token cannot both get true. */
async function useToken(row: EmailTokenDoc): Promise<boolean> {
  return (await (await emailTokens()).deleteOne({ _id: row._id })).deletedCount === 1;
}

/**
 * Confirm an address with the link and the password. The password is
 * necessary, because a different person can create an account for an address
 * that they do not own.
 */
export async function confirmEmail(
  request: Request,
  token: string,
  password: string,
): Promise<{ accountId: string; passwordHash: string } | "invalid_link" | "invalid_password"> {
  const row = await findToken("verify", token);
  const identity = row && (await findIdentity({ _id: row.accountId }));
  if (!row || !identity) return "invalid_link";
  const correct = await limitedPasswordCheck(
    request,
    identity.email,
    async () => (await verifyPassword(password, identity.passwordHash)) || undefined,
  );
  if (!correct) return "invalid_password";
  if (!(await useToken(row))) return "invalid_link";
  await (await identities()).updateOne({ _id: identity._id }, { $set: { emailVerifiedAt: nowIso() } });
  await (await emailTokens()).deleteMany({ accountId: identity._id, kind: "verify" });
  return { accountId: identity._id, passwordHash: identity.passwordHash };
}

/** Stop the API tokens and agents of a person in the current organization. */
export async function revokeTokens(userId: string): Promise<void> {
  const open = { userId, revokedAt: null };
  const change = { $set: { revokedAt: nowIso() } };
  await (await apiTokens()).updateMany(open, change);
  await (await agentCredentials()).updateMany(open, change);
}

/** Stop all sessions, API tokens, and agents of a person in each organization. */
async function revokeAccess(accountId: string): Promise<void> {
  await (await sessions()).deleteMany({ userId: accountId });
  const revoke = () => revokeTokens(accountId);
  await (multiTenancyEnabled() ? inEachOrganization(accountId, revoke) : revoke());
}

/**
 * Set a new password with an emailed link. The link also proves the address.
 * The old password can be in the wrong hands, so all access from before stops.
 */
export async function resetPassword(request: Request, token: string, password: string): Promise<boolean> {
  const row = await findToken("reset", token);
  const identity = row && (await findIdentity({ _id: row.accountId }));
  if (!row || !identity || !(await useToken(row))) return false;
  const set = { passwordHash: await hashPassword(password), emailVerifiedAt: nowIso() };
  await (await identities()).updateOne({ _id: identity._id }, { $set: set });
  await (await emailTokens()).deleteMany({ accountId: identity._id });
  await forgetAttempts(request, identity.email);
  await revokeAccess(identity._id);
  return true;
}

/** Stop the other sessions and the open reset links after a person changes the password. */
export async function endOtherSessions(accountId: string, keepToken: string | undefined): Promise<void> {
  const others = keepToken ? { tokenHash: { $ne: hashSecret(keepToken) } } : {};
  await (await sessions()).deleteMany({ userId: accountId, ...others });
  await (await emailTokens()).deleteMany({ accountId, kind: "reset" });
}

/** Mark one address as confirmed with no email. Only the command line uses this function. */
export async function markEmailVerified(email: string): Promise<boolean> {
  const result = await (await identities()).updateOne({ email }, { $set: { emailVerifiedAt: nowIso() } });
  return result.matchedCount === 1;
}
