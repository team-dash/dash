import type { AuthBootstrap } from "../lib/bootstrap.ts";
import { countUsers } from "./auth.ts";
import { emailVerificationEnabled, multiTenancyEnabled } from "./env.ts";
import { ensureSeeded } from "./seed.ts";
import { getSettings } from "./services/settings.ts";
import { installOwnerInviteFromEnv, managedInstanceOn } from "./services/owner-invite.ts";
import { organizations } from "./tenancy/registry.ts";

export async function getAuthBootstrap(): Promise<AuthBootstrap> {
  if (multiTenancyEnabled()) {
    return {
      needsSetup: false,
      allowRegistration: false,
      allowedEmailDomains: [],
      multiTenant: true,
      emailVerification: true,
      organizationNeeded: (await (await organizations()).findOne({}, { projection: { _id: 1 } })) === null,
    };
  }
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
    ...(emailVerificationEnabled() ? { emailVerification: true } : {}),
    allowedEmailDomains: settings.allowedEmailDomains,
  };
}
