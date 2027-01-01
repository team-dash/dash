import type { AuthBootstrap } from "../lib/bootstrap.ts";
import { ownerInviteWaits } from "./services/owner-invite.ts";
import { setupNeeded } from "./system/setup.ts";
import { organizations } from "./tenancy/registry.ts";

export async function getAuthBootstrap(): Promise<AuthBootstrap> {
  const ownerInviteRequired = await ownerInviteWaits();
  const organization = await (await organizations()).findOne({}, { projection: { _id: 1 } });
  return { setupNeeded: await setupNeeded(), ownerInviteRequired, organizationNeeded: organization === null && !ownerInviteRequired };
}
