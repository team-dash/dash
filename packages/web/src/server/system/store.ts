import type { Collection } from "mongodb";
import { platformCollection } from "../db.ts";

/** A link that makes a System Admin. The record makes it work only one time. */
export interface SystemLinkDoc {
  /** The hash of the link token. */
  _id: string;
  usedAt: string | null;
  /** A Date, for the TTL index. */
  expiresAt: Date;
}

export type SystemAction =
  | "add_system_admin"
  | "remove_system_admin"
  | "create_organization"
  | "complete_organization"
  | "rename_organization"
  | "suspend_organization"
  | "resume_organization"
  | "delete_organization"
  | "keep_organization"
  | "invite_admin"
  | "join_organization"
  | "leave_organization"
  | "change_private_ranges"
  | "change_limits"
  | "disable_account"
  | "enable_account"
  | "remove_organization_data";

/** One line of the audit log. Dash only adds lines. */
export interface SystemAuditDoc {
  _id: string;
  at: string;
  /** The email of the System Admin, or the name of the source. */
  by: string;
  action: SystemAction;
  /** A line before the change says `started`. A second line says `failed` when the change did not complete. */
  result: "started" | "failed";
  organizationId: string | null;
  target: string;
  detail: string | null;
}

export function systemLinks(): Promise<Collection<SystemLinkDoc>> {
  return platformCollection<SystemLinkDoc>("system_links");
}

export function systemAudit(): Promise<Collection<SystemAuditDoc>> {
  return platformCollection<SystemAuditDoc>("system_audit");
}
