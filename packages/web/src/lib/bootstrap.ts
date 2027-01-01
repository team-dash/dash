export interface AuthBootstrap {
  /** True when the server waits for the first System Admin and has a setup token. */
  setupNeeded: boolean;
  /** True when this server has no organization yet. */
  organizationNeeded: boolean;
  /** True when a managed instance waits for the owner invite. */
  ownerInviteRequired: boolean;
}
