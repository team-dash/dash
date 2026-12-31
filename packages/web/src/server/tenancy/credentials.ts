import { AGENT_CREDENTIAL_PREFIX, API_TOKEN_PREFIX, REFRESH_TOKEN_PREFIX } from "@dash/core";
import type { OrganizationRef } from "./context.ts";
import { credentialBodyOwner } from "./credential-format.ts";
import { findActiveOrganization } from "./registry.ts";

const PREFIXES = [API_TOKEN_PREFIX, AGENT_CREDENTIAL_PREFIX, REFRESH_TOKEN_PREFIX];

/** The active organization that an OAuth code or an invitation token names. The id proves nothing. */
export async function organizationOfBody(body: string): Promise<OrganizationRef | undefined> {
  const id = credentialBodyOwner(body);
  return id ? findActiveOrganization(id) : undefined;
}

/** The active organization that a bearer token or a refresh token names. The id proves nothing. */
export async function organizationOfToken(token: string): Promise<OrganizationRef | undefined> {
  const prefix = PREFIXES.find((value) => token.startsWith(value));
  return prefix ? organizationOfBody(token.slice(prefix.length)) : undefined;
}
