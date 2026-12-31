export interface AuthBootstrap {
  /** True when this server has no organization yet. */
  organizationNeeded: boolean;
  /** True when a managed instance waits for the owner invite. */
  ownerInviteRequired: boolean;
}
