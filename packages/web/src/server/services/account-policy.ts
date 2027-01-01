import { emailDomainAllowed } from "@dash/core";
import { getSettings } from "./settings.ts";

export class EmailDomainNotAllowedError extends Error {
  constructor() {
    super("This email domain cannot join this organization.");
    this.name = "EmailDomainNotAllowedError";
  }
}

/** An organization can accept invitations only for its own email domains. */
export async function assertEmailDomainAllowed(email: string): Promise<void> {
  const settings = await getSettings();
  if (!emailDomainAllowed(email, settings.allowedEmailDomains)) {
    throw new EmailDomainNotAllowedError();
  }
}
