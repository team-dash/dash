import type { OrganizationSettings } from "@dash/core";
import { ALLOWED_EMAIL_DOMAIN_MESSAGES, normalizeAllowedEmailDomains } from "@dash/core";
import { organizationSettings } from "../db.ts";
import { requireOrganization } from "../tenancy/context.ts";

const SETTINGS_ID = "organization" as const;

export class InvalidEmailDomainError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "InvalidEmailDomainError";
  }
}

/** The registry holds the name. Only a System Admin can change it. */
export async function getSettings(): Promise<OrganizationSettings> {
  const { name } = requireOrganization();
  const row = await (await organizationSettings()).findOne({ _id: SETTINGS_ID });
  return { name, allowedEmailDomains: row?.allowedEmailDomains ?? [] };
}

export async function updateSettings(
  patch: Pick<OrganizationSettings, "allowedEmailDomains">,
): Promise<OrganizationSettings> {
  const parsed = normalizeAllowedEmailDomains(patch.allowedEmailDomains);
  if (!parsed.ok) {
    throw new InvalidEmailDomainError(ALLOWED_EMAIL_DOMAIN_MESSAGES[parsed.reason]);
  }
  await (await organizationSettings()).updateOne(
    { _id: SETTINGS_ID },
    { $set: { allowedEmailDomains: parsed.domains } },
    { upsert: true },
  );
  return getSettings();
}
