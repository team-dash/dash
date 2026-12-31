import type { SystemAccessEntry } from "@dash/core";
import { ObjectId } from "mongodb";
import { nowIso } from "../db.ts";
import { systemAudit, type SystemAction, type SystemAuditDoc } from "./store.ts";

/** The name in the audit log for a change with `pnpm org`. */
export const COMMAND_LINE = "command line";
/** The name in the audit log for the work that Dash does by itself. */
export const AUTOMATIC = "Dash";

export interface AuditEntry {
  /** The email of the System Admin, `COMMAND_LINE`, or `AUTOMATIC`. */
  by: string;
  action: SystemAction;
  organizationId?: string;
  /** The name of the organization, or the email of a person. */
  target: string;
  detail?: string;
}

async function write(entry: AuditEntry, result: SystemAuditDoc["result"]): Promise<void> {
  const { organizationId = null, detail = null, ...rest } = entry;
  // This id increases with each line, so two lines with the same time keep their order.
  const _id = new ObjectId().toHexString();
  await (await systemAudit()).insertOne({ _id, at: nowIso(), result, organizationId, detail, ...rest });
}

/** Write the audit line and then make the change. A change with no line cannot occur. */
export async function audited<T>(entry: AuditEntry, change: () => Promise<T>): Promise<T> {
  await write(entry, "started");
  try {
    return await change();
  } catch (error) {
    await write(entry, "failed").catch(() => undefined);
    throw error;
  }
}

const PAGE = 200;
/** The changes that can give a System Admin access to the data of an organization. */
const ACCESS: SystemAction[] = ["join_organization", "leave_organization", "invite_admin"];

/** The access of System Admins to one organization, for its admins. */
export async function readAccess(organizationId: string): Promise<SystemAccessEntry[]> {
  const lines = await (await systemAudit())
    .find({ organizationId, action: { $in: ACCESS } })
    .sort({ at: -1, _id: -1 })
    .limit(PAGE)
    .toArray();
  // The newest line is first. A failed line removes the line from before the same change.
  const failed: string[] = [];
  return lines.flatMap(({ _id: id, at, by, action, result }) => {
    const change = `${action} ${by}`;
    if (result === "failed") {
      failed.push(change);
      return [];
    }
    const index = failed.indexOf(change);
    if (index >= 0) failed.splice(index, 1);
    return index >= 0 ? [] : [{ id, at, by, action } as SystemAccessEntry];
  });
}

export async function readAudit(): Promise<SystemAuditDoc[]> {
  return (await systemAudit()).find().sort({ at: -1, _id: -1 }).limit(PAGE).toArray();
}
