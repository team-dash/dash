import { createHmac } from "node:crypto";
import { MongoServerError } from "mongodb";
import { generateSessionToken, hashPassword, hashSecret, randomId, safeEqualHex, verifyPassword } from "../crypto.ts";
import { nowIso } from "../db.ts";
import { emailLink } from "../email.ts";
import { configuredSecret } from "../env.ts";
import { parseCookies } from "../http.ts";
import { confirmPassword, limitedPasswordCheck } from "../sign-in-limit.ts";
import { NO_PASSWORD } from "../tenancy/accounts.ts";
import { COMMAND_LINE, audited } from "./audit.ts";
import { operatorInvites, operatorSessions, operators, type OperatorDoc } from "./store.ts";

/** The browser shares one address with the app, so an operator session is short. */
const SESSION_MS = 30 * 60 * 1000;
/** The usual time for a link that gives access. */
export const LINK_HOURS = 24;
export const MAX_LINK_HOURS = 7 * 24;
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

/** The operator of this browser session. A session of an account never matches, because it is in a different collection. */
export async function sessionOperator(request: Request): Promise<OperatorDoc | undefined> {
  const token = operatorTokenOf(request);
  if (!token) return undefined;
  const session = await (await operatorSessions()).findOne({ _id: hashSecret(token), expiresAt: { $gt: new Date() } });
  return (session && (await (await operators()).findOne({ _id: session.operatorId }))) || undefined;
}

async function passwordOperator(email: string, password: string): Promise<OperatorDoc | undefined> {
  const operator = await (await operators()).findOne({ email });
  const correct = await verifyPassword(password, operator?.passwordHash ?? NO_PASSWORD);
  return operator && correct ? operator : undefined;
}

/** Check the password of an operator who has a session. */
export async function confirmOperator({ email }: OperatorDoc, password: string): Promise<boolean> {
  return (await confirmPassword(`operator:${email}`, () => passwordOperator(email, password))) !== undefined;
}

/** Check the email and password of an operator, with the limits of the normal sign-in. */
export async function authenticateOperator(
  request: Request,
  email: string,
  password: string,
): Promise<OperatorDoc | undefined> {
  return limitedPasswordCheck(request, `operator:${email}`, () => passwordOperator(email, password));
}

/** The public example secret must not make an operator, so it gives no signature. */
function linkSignature(payload: string): string | undefined {
  const secret = configuredSecret();
  return secret && createHmac("sha256", secret).update(`dash-operator-link:${payload}`).digest("base64url");
}

/**
 * Create a one-time link that makes one operator. `DASH_SECRET` signs the
 * token, so a server with the same secret accepts it with no other setting.
 */
export function newOperatorLink(hours = LINK_HOURS): { url: string; expiresAt: Date } {
  const expiresAt = new Date(Date.now() + hours * 60 * 60 * 1000);
  const payload = `${expiresAt.getTime()}.${generateSessionToken()}`;
  const signature = linkSignature(payload);
  if (!signature) throw new Error("Set DASH_SECRET to the same value as on the server.");
  return { url: emailLink(OPERATOR_PATH, `${payload}.${signature}`), expiresAt };
}

/** The end of a signed token, or undefined when this server did not sign it. */
function signedExpiry(token: string): Date | undefined {
  const [time = "", nonce = "", signature = ""] = token.split(".");
  const expected = linkSignature(`${time}.${nonce}`);
  return expected && safeEqualHex(signature, expected) ? new Date(Number(time)) : undefined;
}

async function storeOperatorInvite(hash: string, expiresAt: Date): Promise<void> {
  await (await operatorInvites()).updateOne(
    { _id: hash },
    { $setOnInsert: { usedAt: null, expiresAt } },
    { upsert: true },
  );
}

/** Create an operator with a one-time link. */
export async function claimOperatorInvite(input: {
  token: string;
  email: string;
  name: string;
  password: string;
}): Promise<OperatorDoc> {
  const hash = hashSecret(input.token);
  // The record makes the link work only one time.
  const expiresAt = signedExpiry(input.token);
  if (expiresAt) await storeOperatorInvite(hash, expiresAt);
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
  const operator = await (await operators()).findOne({ email });
  if (!operator) return false;
  await audited({ operator: COMMAND_LINE, action: "remove_operator", target: email }, async () => {
    await (await operators()).deleteOne({ _id: operator._id });
    await (await operatorSessions()).deleteMany({ operatorId: operator._id });
  });
  return true;
}

/** In development, print a link when the server has no operator. */
export async function printFirstOperatorLink(): Promise<void> {
  if (production() || (await (await operators()).findOne({}))) return;
  // This link is only in the database, so a development server needs no DASH_SECRET.
  const token = generateSessionToken();
  await storeOperatorInvite(hashSecret(token), new Date(Date.now() + LINK_HOURS * 60 * 60 * 1000));
  const url = emailLink(OPERATOR_PATH, token);
  console.info(`\nThis server has no operator. Open this link to create the first one:\n${url}\n`);
}
