import { createHmac } from "node:crypto";
import { sessionAccount } from "../auth.ts";
import { generateSessionToken, hashSecret, safeEqualHex } from "../crypto.ts";
import { nowIso } from "../db.ts";
import { emailLink } from "../email.ts";
import { configuredSecret } from "../env.ts";
import { bearerToken } from "../http.ts";
import { confirmPassword, limitedPasswordCheck } from "../sign-in-limit.ts";
import {
  AccountEmailTakenError,
  accounts,
  authenticateAccount,
  createAccount,
  findAccountByEmail,
  type AccountDoc,
} from "../tenancy/accounts.ts";
import { COMMAND_LINE, audited } from "./audit.ts";
import { SystemChangeError } from "./organizations.ts";
import { systemLinks } from "./store.ts";

/** The usual time for a link that gives access. */
export const LINK_HOURS = 24;
export const MAX_LINK_HOURS = 7 * 24;
export const SYSTEM_PATH = "/system";

/** The System Admin of this browser session. A token never gives this role. */
export async function sessionSystemAdmin(request: Request): Promise<AccountDoc | undefined> {
  const account = bearerToken(request) ? undefined : await sessionAccount(request);
  return account?.systemAdmin ? account : undefined;
}

/** Check the password of a person who has a session. */
export async function confirmAccount({ email }: AccountDoc, password: string): Promise<boolean> {
  return (await confirmPassword(email, () => authenticateAccount(email, password))) !== undefined;
}

/** The public example secret must not make a System Admin, so it gives no signature. */
function linkSignature(payload: string): string | undefined {
  const secret = configuredSecret();
  return secret && createHmac("sha256", secret).update(`dash-system-admin-link:${payload}`).digest("base64url");
}

/**
 * Create a one-time link that makes one System Admin. `DASH_SECRET` signs the
 * token, so a server with the same secret accepts it with no other setting.
 */
export function newSystemAdminLink(hours = LINK_HOURS): { url: string; expiresAt: Date } {
  const expiresAt = new Date(Date.now() + hours * 60 * 60 * 1000);
  const payload = `${expiresAt.getTime()}.${generateSessionToken()}`;
  const signature = linkSignature(payload);
  if (!signature) throw new Error("Set DASH_SECRET to the same value as on the server.");
  return { url: emailLink(SYSTEM_PATH, `${payload}.${signature}`), expiresAt };
}

/** The end of a signed token, or undefined when this server did not sign it. */
function signedExpiry(token: string): Date | undefined {
  const [time = "", nonce = "", signature = ""] = token.split(".");
  const expected = linkSignature(`${time}.${nonce}`);
  return expected && safeEqualHex(signature, expected) ? new Date(Number(time)) : undefined;
}

async function storeLink(hash: string, expiresAt: Date): Promise<void> {
  await (await systemLinks()).updateOne(
    { _id: hash },
    { $setOnInsert: { usedAt: null, expiresAt } },
    { upsert: true },
  );
}

interface LinkInput {
  token: string;
  email: string;
  name: string;
  password: string;
}

/** The account with this email and password, or a new one. A person with the link can also change the database. */
async function accountForLink(request: Request, { email, name, password }: LinkInput): Promise<AccountDoc> {
  if (!(await findAccountByEmail(email))) {
    try {
      return await createAccount({ email, name, password, emailVerified: true });
    } catch (error) {
      if (!(error instanceof AccountEmailTakenError)) throw error;
    }
  }
  const account = await limitedPasswordCheck(request, email, () => authenticateAccount(email, password));
  if (!account) throw new SystemChangeError("An account has this email. Enter the password of that account.", 403);
  return account;
}

/** Give the role to the person who opened a one-time link. */
export async function claimSystemAdminLink(request: Request, input: LinkInput): Promise<AccountDoc> {
  const hash = hashSecret(input.token);
  const expiresAt = signedExpiry(input.token);
  if (expiresAt) await storeLink(hash, expiresAt);
  const links = await systemLinks();
  const claimed = await links.updateOne(
    { _id: hash, usedAt: null, expiresAt: { $gt: new Date() } },
    { $set: { usedAt: nowIso() } },
  );
  if (claimed.matchedCount !== 1) {
    throw new SystemChangeError("This link is not valid. Create a new link with pnpm org system-admin.", 400);
  }
  try {
    const account = await accountForLink(request, input);
    await audited({ by: account.email, action: "add_system_admin", target: account.email, detail: "One-time link" }, async () =>
      (await accounts()).updateOne(
        { _id: account._id },
        { $set: { systemAdmin: true, emailVerifiedAt: account.emailVerifiedAt ?? nowIso() } },
      ),
    );
    return account;
  } catch (error) {
    await links.updateOne({ _id: hash }, { $set: { usedAt: null } });
    throw error;
  }
}

export async function listSystemAdmins(): Promise<{ email: string; name: string; disabled: boolean }[]> {
  const rows = await (await accounts()).find({ systemAdmin: true }).sort({ email: 1 }).toArray();
  return rows.map(({ email, name, disabledAt }) => ({ email, name, disabled: disabledAt !== null }));
}

/** Give the role to a person who has an account. */
export async function addSystemAdmin(email: string): Promise<void> {
  const result = await (await accounts()).updateOne(
    { email, disabledAt: null, emailVerifiedAt: { $ne: null } },
    { $set: { systemAdmin: true } },
  );
  if (result.matchedCount !== 1) {
    throw new SystemChangeError("No active account has this email. First invite the person to an organization.", 404);
  }
}

/** Take the role away. The account stays a member of its organizations. */
export async function removeSystemAdmin(email: string, by: string = COMMAND_LINE): Promise<void> {
  // Nobody can remove their own role, so one mistake does not close the system area.
  if (email === by) throw new SystemChangeError("A different System Admin must remove your role.");
  const result = await (await accounts()).updateOne({ email, systemAdmin: true }, { $unset: { systemAdmin: "" } });
  if (result.matchedCount !== 1) throw new SystemChangeError("No System Admin has this email.", 404);
}

/** In development, print a link when the server has no System Admin. */
export async function printFirstSystemAdminLink(): Promise<void> {
  if (process.env.NODE_ENV === "production" || (await (await accounts()).findOne({ systemAdmin: true }))) return;
  // This link is only in the database, so a development server needs no DASH_SECRET.
  const token = generateSessionToken();
  await storeLink(hashSecret(token), new Date(Date.now() + LINK_HOURS * 60 * 60 * 1000));
  const url = emailLink(SYSTEM_PATH, token);
  console.info(`\nThis server has no System Admin. Open this link to create the first one:\n${url}\n`);
}
