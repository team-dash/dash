export interface AuthBootstrap {
  needsSetup: boolean;
  allowRegistration: boolean;
  allowedEmailDomains: string[];
  /** True when a managed instance waits for the owner invite. */
  ownerInviteRequired?: boolean;
}
