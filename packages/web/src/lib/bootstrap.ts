export interface AuthBootstrap {
  needsSetup: boolean;
  allowRegistration: boolean;
  allowedEmailDomains: string[];
  /** True when a managed instance waits for the owner invite. */
  ownerInviteRequired?: boolean;
  /** True when this server holds more than one organization. */
  multiTenant?: boolean;
  /** True when a multi-tenant server has no account yet. */
  organizationNeeded?: boolean;
}
