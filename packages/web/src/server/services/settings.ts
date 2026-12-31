import type { OrganizationSettings } from "@dash/core";
import { ALLOWED_EMAIL_DOMAIN_MESSAGES, normalizeAllowedEmailDomains } from "@dash/core";
import { organizationSettings } from "../db.ts";
import { currentOrganization } from "../tenancy/context.ts";

const SETTINGS_ID = "organization" as const;

export class InvalidEmailDomainError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "InvalidEmailDomainError";
  }
}

function emptySettings(): OrganizationSettings {
  return { name: "Dash", allowRegistration: true, allowedEmailDomains: [] };
}

function readDomains(value: unknown): string[] {
  if (!Array.isArray(value)) {
    return [];
  }
  return value.filter((domain): domain is string => typeof domain === "string");
}

/** An organization name belongs to the registry, and an account needs an invitation. */
export class OperatorSettingError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "OperatorSettingError";
  }
}

function assertEditableSettings(patch: Partial<OrganizationSettings>): void {
  const organization = currentOrganization();
  if (!organization) return;
  if (patch.name !== undefined && patch.name !== organization.name) {
    throw new OperatorSettingError("Only an operator can change the organization name");
  }
  if (patch.allowRegistration) {
    throw new OperatorSettingError("Open registration is not available with more than one organization");
  }
}

export async function getSettings(): Promise<OrganizationSettings> {
  const settings = await storedSettings();
  const organization = currentOrganization();
  return organization ? { ...settings, name: organization.name, allowRegistration: false } : settings;
}

async function storedSettings(): Promise<OrganizationSettings> {
  const row = await (await organizationSettings()).findOne({ _id: SETTINGS_ID });
  if (!row) {
    return emptySettings();
  }
  return {
    name: row.name,
    allowRegistration: row.allowRegistration,
    allowedEmailDomains: readDomains(row.allowedEmailDomains),
  };
}

export async function updateSettings(
  patch: Partial<OrganizationSettings>,
): Promise<OrganizationSettings> {
  assertEditableSettings(patch);
  const set: {
    name?: string;
    allowRegistration?: boolean;
    allowedEmailDomains?: string[];
  } = {};
  const setOnInsert: {
    name?: string;
    allowRegistration?: boolean;
    allowedEmailDomains?: string[];
  } = {};
  if (patch.name !== undefined) {
    set.name = patch.name;
  } else {
    setOnInsert.name = "Dash";
  }
  if (patch.allowRegistration !== undefined) {
    set.allowRegistration = patch.allowRegistration;
  } else {
    setOnInsert.allowRegistration = true;
  }
  if (patch.allowedEmailDomains !== undefined) {
    const parsed = normalizeAllowedEmailDomains(patch.allowedEmailDomains);
    if (!parsed.ok) {
      throw new InvalidEmailDomainError(ALLOWED_EMAIL_DOMAIN_MESSAGES[parsed.reason]);
    }
    set.allowedEmailDomains = parsed.domains;
  } else {
    setOnInsert.allowedEmailDomains = [];
  }
  const update: {
    $set?: typeof set;
    $setOnInsert?: typeof setOnInsert;
  } = {};
  if (Object.keys(set).length > 0) {
    update.$set = set;
  }
  if (Object.keys(setOnInsert).length > 0) {
    update.$setOnInsert = setOnInsert;
  }
  await (await organizationSettings()).updateOne({ _id: SETTINGS_ID }, update, { upsert: true });
  return getSettings();
}
