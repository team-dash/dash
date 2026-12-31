import { ObjectId } from "mongodb";
import { nowIso } from "../db.ts";
import { operatorAudit, type OperatorAction, type OperatorAuditDoc } from "./store.ts";

/** The name in the audit log for a change with `pnpm org`. */
export const COMMAND_LINE = "command line";

export interface AuditEntry {
  operator: string;
  action: OperatorAction;
  organizationId?: string;
  /** The name of the organization, or the email of a person. */
  target: string;
  detail?: string;
}

async function write(entry: AuditEntry, result: OperatorAuditDoc["result"]): Promise<void> {
  const { organizationId = null, detail = null, ...rest } = entry;
  // This id increases with each line, so two lines with the same time keep their order.
  const _id = new ObjectId().toHexString();
  await (await operatorAudit()).insertOne({ _id, at: nowIso(), result, organizationId, detail, ...rest });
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

export async function readAudit(): Promise<OperatorAuditDoc[]> {
  return (await operatorAudit()).find().sort({ at: -1, _id: -1 }).limit(PAGE).toArray();
}
