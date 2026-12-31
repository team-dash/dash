import { multiTenancyEnabled } from "../env.ts";
import { runInOrganization } from "./context.ts";
import { organizationOfBody } from "./credentials.ts";

/** Run a function in the organization that an invitation token names. The result is undefined for an unknown one. */
export async function withInvitationOrganization<T>(
  token: string,
  fn: () => Promise<T | undefined>,
): Promise<T | undefined> {
  if (!multiTenancyEnabled()) return fn();
  const organization = await organizationOfBody(token);
  return organization ? runInOrganization(organization, fn) : undefined;
}
