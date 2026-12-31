import { MongoServerError } from "mongodb";
import { nowIso, refreshAudit, refreshExecutionControl } from "../db.ts";
import { multiTenancyEnabled } from "../env.ts";
import { envAllowsRefreshExecution, holdRefreshChecksUntil } from "./switch.ts";

function isDuplicateKey(error: unknown): boolean {
  return error instanceof MongoServerError && error.code === 11000;
}

export const DEMO_REFRESH_AUDIT_ACTION = "enable_demo_refresh_execution";
export const DEMO_REFRESH_AUDIT_WORKSPACE = "system";

/** True only when the demo flag is the string true after trim and case fold. */
export function demoEnvironmentAllowsRefresh(value: string | undefined = process.env.DEMO_ENVIRONMENT): boolean {
  return (value ?? "").trim().toLowerCase() === "true";
}

/**
 * Write the demo database control at container boot.
 * Both DEMO_ENVIRONMENT true and DASH_REFRESH_EXECUTION 1 or true must hold.
 * Any other pair returns at once and writes nothing.
 * A second boot keeps one settings document and one audit row.
 * A concurrent boot keeps one row.
 */
export async function enableDemoRefreshExecution(): Promise<boolean> {
  if (!demoEnvironmentAllowsRefresh() || !envAllowsRefreshExecution()) return false;
  try {
    await (await refreshExecutionControl()).updateOne(
      { _id: "refresh_execution" },
      { $set: { enabled: true } },
      { upsert: true },
    );
  } catch (error) {
    if (!isDuplicateKey(error)) throw error;
  }
  try {
    await (await refreshAudit()).updateOne(
      { _id: DEMO_REFRESH_AUDIT_ACTION },
      {
        $set: {
          workspaceId: DEMO_REFRESH_AUDIT_WORKSPACE,
          actorUserId: "system",
          credentialId: null,
          action: DEMO_REFRESH_AUDIT_ACTION,
          targetKind: "settings",
          targetId: "refresh_execution",
          result: "ok",
          code: null,
          detail: null,
        },
        $setOnInsert: {
          createdAt: nowIso(),
        },
      },
      { upsert: true },
    );
  } catch (error) {
    if (!isDuplicateKey(error)) throw error;
  }
  const audit = await (await refreshAudit()).findOne({ _id: DEMO_REFRESH_AUDIT_ACTION });
  if (!audit || audit.actorUserId !== "system" || audit.action !== DEMO_REFRESH_AUDIT_ACTION) {
    throw new Error("The demo refresh audit row is missing.");
  }
  return true;
}

/**
 * Start the boot write and make refresh checks wait for it.
 * A write error leaves the first check to write the row again.
 */
export function startDemoRefreshBoot(): void {
  // With more than one organization, each refresh check writes the control of its own organization.
  if (multiTenancyEnabled()) return;
  holdRefreshChecksUntil(
    enableDemoRefreshExecution().then(
      () => undefined,
      (error: unknown) => {
        console.error("The demo refresh switch write failed.", error);
      },
    ),
  );
}
