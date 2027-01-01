import { sessionAccount } from "../auth.ts";
import { bearerToken } from "../http.ts";
import { confirmPassword } from "../sign-in-limit.ts";
import { accounts, authenticateAccount, type AccountDoc } from "../tenancy/accounts.ts";
import { COMMAND_LINE } from "./audit.ts";
import { SystemChangeError } from "./organizations.ts";

/** The System Admin of this browser session. A token never gives this role. */
export async function sessionSystemAdmin(request: Request): Promise<AccountDoc | undefined> {
  const account = bearerToken(request) ? undefined : await sessionAccount(request);
  return account?.systemAdmin ? account : undefined;
}

/** Check the password of a person who has a session. */
export async function confirmAccount({ email }: AccountDoc, password: string): Promise<boolean> {
  return (await confirmPassword(email, () => authenticateAccount(email, password))) !== undefined;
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
