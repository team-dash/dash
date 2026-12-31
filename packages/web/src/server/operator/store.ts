import type { Collection } from "mongodb";
import { platformCollection } from "../db.ts";

/**
 * A person who creates and stops organizations. An operator is not an account:
 * the records are in the control database, and sign-in is separate.
 */
export interface OperatorDoc {
  _id: string;
  email: string;
  name: string;
  passwordHash: string;
  createdAt: string;
}

export interface OperatorSessionDoc {
  /** The hash of the session token. */
  _id: string;
  operatorId: string;
  /** A Date, for the TTL index. */
  expiresAt: Date;
}

export interface OperatorInviteDoc {
  /** The hash of the link token. */
  _id: string;
  usedAt: string | null;
  expiresAt: Date;
}

export type OperatorAction =
  | "create_operator"
  | "remove_operator"
  | "sign_in"
  | "create_organization"
  | "complete_organization"
  | "rename_organization"
  | "suspend_organization"
  | "resume_organization"
  | "delete_organization"
  | "keep_organization"
  | "invite_admin"
  | "change_private_ranges"
  | "change_limits"
  | "disable_account"
  | "enable_account"
  | "remove_organization_data";

/** One line of the audit log. Dash only adds lines. */
export interface OperatorAuditDoc {
  _id: string;
  at: string;
  /** The email of the operator, or `system`. */
  operator: string;
  action: OperatorAction;
  /** A line before the change says `started`. A second line says `failed` when the change did not complete. */
  result: "started" | "failed";
  organizationId: string | null;
  target: string;
  detail: string | null;
}

export function operators(): Promise<Collection<OperatorDoc>> {
  return platformCollection<OperatorDoc>("control", "operators");
}

export function operatorSessions(): Promise<Collection<OperatorSessionDoc>> {
  return platformCollection<OperatorSessionDoc>("control", "operator_sessions");
}

export function operatorInvites(): Promise<Collection<OperatorInviteDoc>> {
  return platformCollection<OperatorInviteDoc>("control", "operator_invites");
}

export function operatorAudit(): Promise<Collection<OperatorAuditDoc>> {
  return platformCollection<OperatorAuditDoc>("control", "operator_audit");
}
