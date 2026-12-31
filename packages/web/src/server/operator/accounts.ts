import { nowIso, sessions } from "../db.ts";
import { accounts } from "../tenancy/accounts.ts";

/**
 * Disable or enable the account of one person in all organizations. The guard
 * reads the account on each request, so tokens and agents also stop at once.
 */
export async function setAccountDisabled(email: string, disabled: boolean): Promise<boolean> {
  const account = await (await accounts()).findOneAndUpdate(
    { email },
    { $set: { disabledAt: disabled ? nowIso() : null } },
  );
  if (!account) return false;
  if (disabled) await (await sessions()).deleteMany({ userId: account._id });
  return true;
}
