import { MongoServerError } from "mongodb";
import { clientAddress } from "../client-address.ts";
import { generateSessionToken, hashSecret, safeEqualHex } from "../crypto.ts";
import { nowIso } from "../db.ts";
import { takeAttempt } from "../limits.ts";
import { limitedPasswordCheck } from "../sign-in-limit.ts";
import {
  AccountEmailTakenError,
  accounts,
  authenticateAccount,
  createAccount,
  findAccountByEmail,
  type AccountDoc,
} from "../tenancy/accounts.ts";
import { audited } from "./audit.ts";
import { SystemChangeError } from "./organizations.ts";
import { usedSetupTokens } from "./store.ts";

export const SETUP_TOKEN_LENGTH = 32;
const ATTEMPTS = 20;
const WINDOW_MS = 60 * 60 * 1000;

const setupToken = () => process.env.SETUP_TOKEN?.trim() || undefined;

/** True when a person can create the first System Admin with `SETUP_TOKEN`. */
export async function setupNeeded(): Promise<boolean> {
  return setupToken() !== undefined && (await (await accounts()).findOne({ systemAdmin: true })) === null;
}

/** Refuse a request that has no correct token. Each attempt counts before the check. */
export async function assertSetupToken(request: Request, token: string): Promise<void> {
  if (!(await takeAttempt(`setup:${clientAddress(request)}`, ATTEMPTS, WINDOW_MS))) {
    throw new SystemChangeError("Too many attempts. Try again in 1 hour.", 429);
  }
  if (!(await setupNeeded())) throw new SystemChangeError("The setup of this server is not open.");
  if (!safeEqualHex(hashSecret(token.trim()), hashSecret(setupToken()!))) {
    throw new SystemChangeError("The setup token is not correct.", 403);
  }
}

export interface SetupInput {
  token: string;
  name: string;
  email: string;
  password: string;
}

/** The account with this email and password, or a new one. The token alone does not open an account. */
async function accountForSetup(request: Request, { email, name, password }: SetupInput): Promise<AccountDoc> {
  if (!(await findAccountByEmail(email))) {
    try {
      // The person who has the token runs the server, so the address needs no email.
      return await createAccount({ email, name, password, emailVerified: true });
    } catch (error) {
      if (!(error instanceof AccountEmailTakenError)) throw error;
    }
  }
  const account = await limitedPasswordCheck(request, email, () => authenticateAccount(email, password));
  if (!account) throw new SystemChangeError("An account has this email. Enter the password of that account.", 403);
  return account;
}

/** Create the first System Admin. One token does this one time. */
export async function createFirstSystemAdmin(request: Request, input: SetupInput): Promise<AccountDoc> {
  await assertSetupToken(request, input.token);
  const used = await usedSetupTokens();
  const _id = hashSecret(input.token.trim());
  try {
    await used.insertOne({ _id, usedAt: nowIso() });
  } catch (error) {
    if (!(error instanceof MongoServerError && error.code === 11000)) throw error;
    throw new SystemChangeError("This setup token was used. Set a different SETUP_TOKEN and start the server again.");
  }
  try {
    const account = await accountForSetup(request, input);
    await audited({ by: account.email, action: "add_system_admin", target: account.email, detail: "Setup token" }, async () =>
      (await accounts()).updateOne(
        { _id: account._id },
        { $set: { systemAdmin: true, emailVerifiedAt: account.emailVerifiedAt ?? nowIso() } },
      ),
    );
    return account;
  } catch (error) {
    await used.deleteOne({ _id });
    throw error;
  }
}

/** A development server makes its own token, so that the first start needs no setting. */
export async function printSetupToken(): Promise<void> {
  if (process.env.NODE_ENV === "production" || setupToken()) return;
  process.env.SETUP_TOKEN = generateSessionToken();
  if (await setupNeeded()) {
    console.info(`\nThis server has no System Admin. Open Dash and enter this setup token:\n${process.env.SETUP_TOKEN}\n`);
  }
}
