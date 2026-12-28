import type { AuthBootstrap } from "../lib/bootstrap.ts";
import { countUsers } from "./auth.ts";
import { ensureSeeded } from "./seed.ts";
import { getSettings } from "./services/settings.ts";
import { installOwnerInviteFromEnv, managedInstanceOn } from "./services/owner-invite.ts";

export async function getAuthBootstrap(): Promise<AuthBootstrap> {
  await ensureSeeded();
  await installOwnerInviteFromEnv();
  const userCount = await countUsers();
  const settings = await getSettings();
  if (managedInstanceOn() && userCount === 0) {
    return {
      needsSetup: false,
      allowRegistration: true,
      allowedEmailDomains: settings.allowedEmailDomains,
      ownerInviteRequired: true,
    };
  }
  const needsSetup = userCount === 0;
  return {
    needsSetup,
    allowRegistration: needsSetup || settings.allowRegistration,
    allowedEmailDomains: settings.allowedEmailDomains,
  };
}
