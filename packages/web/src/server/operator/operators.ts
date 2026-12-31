import { MongoServerError } from "mongodb";
import { generateSessionToken, hashPassword, hashSecret, randomId, verifyPassword } from "../crypto.ts";
import { nowIso } from "../db.ts";
import { emailLink } from "../email.ts";
import { parseCookies } from "../http.ts";
import { limitedPasswordCheck } from "../sign-in-limit.ts";
import { NO_PASSWORD } from "../tenancy/accounts.ts";
import { audited } from "./audit.ts";
import { operatorInvites, operatorSessions, operators, type OperatorDoc } from "./store.ts";

/** The browser shares one address with the app, so an operator session is short. */
const SESSION_MS = 30 * 60 * 1000;
export const INVITE_MS = 24 * 60 * 60 * 1000;
export const OPERATOR_PATH = "/operator";
export const MIN_PASSWORD = 12;

export interface PublicOperator {
  email: string;
  name: string;
}

export class OperatorSetupError extends Error {
  constructor(
    readonly code: "invite_invalid" | "email_taken",
    message: string,
  ) {
    super(message);
    this.name = "OperatorSetupError";
  }
}

function production(): boolean {
  return process.env.NODE_ENV === "production";
}

function cookieName(): string {
  return production() ? "__Host-dash_operator" : "dash_operator";
}

export function operatorTokenOf(request: Request): string | undefined {
  return parseCookies(request.headers.get("cookie"))[cookieName()] || undefined;
}

/** The cookie of an operator session. An empty token removes it. */
export function operatorCookie(token: string): string {
  const age = token ? SESSION_MS / 1000 : 0;
  const cookie = `${cookieName()}=${token}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${age}`;
  return production() ? `${cookie}; Secure` : cookie;
}

export async function startOperatorSession(operator: OperatorDoc): Promise<string> {
  const token = generateSessionToken();
  await (await operatorSessions()).insertOne({
    _id: hashSecret(token),
    operatorId: operator._id,
    expiresAt: new Date(Date.now() + SESSION_MS),
  });
  return token;
}

export async function endOperatorSession(request: Request): Promise<void> {
  const token = operatorTokenOf(request);
  if (token) await (await operatorSessions()).deleteOne({ _id: hashSecret(token) });
}

/** The operator of this browser session. A session of an account never matches, because it is in a different database. */
export async function sessionOperator(request: Request): Promise<OperatorDoc | undefined> {
  const token = operatorTokenOf(request);
  if (!token) return undefined;
  const session = await (await operatorSessions()).findOne({ _id: hashSecret(token), expiresAt: { $gt: new Date() } });
  return (session && (await (await operators()).findOne({ _id: session.operatorId }))) || undefined;
}

/** Check the email and password of an operator, with the limits of the normal sign-in. */
export async function authenticateOperator(
  request: Request,
  email: string,
  password: string,
): Promise<OperatorDoc | undefined> {
  return limitedPasswordCheck(request, `operator:${email}`, async () => {
    const operator = await (await operators()).findOne({ email });
    const correct = await verifyPassword(password, operator?.passwordHash ?? NO_PASSWORD);
    return operator && correct ? operator : undefined;
  });
}

/** Create a one-time link that makes one operator. The hash can be public, but not the link. */
export function newOperatorLink(): { url: string; hash: string; expiresAt: Date } {
  const token = generateSessionToken();
  return {
    url: emailLink(OPERATOR_PATH, token),
    hash: hashSecret(token),
    expiresAt: new Date(Date.now() + INVITE_MS),
  };
}

export async function storeOperatorInvite(hash: string, expiresAt: Date): Promise<void> {
  await (await operatorInvites()).updateOne(
    { _id: hash },
    { $setOnInsert: { usedAt: null, expiresAt } },
    { upsert: true },
  );
}

/** The invite in the environment. A person who can change the environment can add an operator. */
function environmentInvite(): { hash: string; expiresAt: Date } | undefined {
  const hash = process.env.DASH_OPERATOR_INVITE_HASH?.trim().toLowerCase() ?? "";
  const expiresAt = new Date(process.env.DASH_OPERATOR_INVITE_EXPIRES_AT?.trim() ?? "");
  if (!/^[0-9a-f]{64}$/.test(hash) || !(expiresAt.getTime() > Date.now())) return undefined;
  return { hash, expiresAt };
}

/** Create an operator with a one-time link. */
export async function claimOperatorInvite(input: {
  token: string;
  email: string;
  name: string;
  password: string;
}): Promise<OperatorDoc> {
  const hash = hashSecret(input.token);
  const environment = environmentInvite();
  if (environment?.hash === hash) await storeOperatorInvite(hash, environment.expiresAt);
  const invites = await operatorInvites();
  const claimed = await invites.updateOne(
    { _id: hash, usedAt: null, expiresAt: { $gt: new Date() } },
    { $set: { usedAt: nowIso() } },
  );
  if (claimed.matchedCount !== 1) {
    throw new OperatorSetupError("invite_invalid", "This link is not valid. Create a new link with pnpm org operator.");
  }
  const operator: OperatorDoc = {
    _id: randomId(),
    email: input.email,
    name: input.name,
    passwordHash: await hashPassword(input.password),
    createdAt: nowIso(),
  };
  try {
    await audited({ operator: input.email, action: "create_operator", target: input.email }, async () =>
      (await operators()).insertOne(operator),
    );
  } catch (error) {
    await invites.updateOne({ _id: hash }, { $set: { usedAt: null } });
    if (error instanceof MongoServerError && error.code === 11000) {
      throw new OperatorSetupError("email_taken", "An operator has this email.");
    }
    throw error;
  }
  return operator;
}

/** Remove an operator and all their sessions. Only the command line uses this function. */
export async function removeOperator(email: string): Promise<boolean> {
  const operator = await (await operators()).findOneAndDelete({ email });
  if (!operator) return false;
  await (await operatorSessions()).deleteMany({ operatorId: operator._id });
  return true;
}

/** In development, print a link when the server has no operator. */
export async function printFirstOperatorLink(): Promise<void> {
  if (production() || (await (await operators()).findOne({}))) return;
  const { url, hash, expiresAt } = newOperatorLink();
  await storeOperatorInvite(hash, expiresAt);
  console.info(`\nThis server has no operator. Open this link to create the first one:\n${url}\n`);
}
