import { nowIso, refreshAudit, refreshExecutionControl } from "../db.ts";
import { envAllowsRefreshExecution, holdRefreshChecksUntil } from "./switch.ts";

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
 */
export async function enableDemoRefreshExecution(): Promise<boolean> {
  if (!demoEnvironmentAllowsRefresh() || !envAllowsRefreshExecution()) return false;
  await (await refreshExecutionControl()).updateOne(
    { _id: "refresh_execution" },
    { $set: { enabled: true } },
    { upsert: true },
  );
  await (await refreshAudit()).updateOne(
    { _id: DEMO_REFRESH_AUDIT_ACTION },
    {
      $setOnInsert: {
        workspaceId: DEMO_REFRESH_AUDIT_WORKSPACE,
        actorUserId: "system",
        credentialId: null,
        action: DEMO_REFRESH_AUDIT_ACTION,
        targetKind: "settings",
        targetId: "refresh_execution",
        result: "ok",
        code: null,
        createdAt: nowIso(),
      },
    },
    { upsert: true },
  );
  return true;
}

/**
 * Start the boot write and make refresh checks wait for it.
 * A write error leaves the switch off.
 */
export function startDemoRefreshBoot(): void {
  holdRefreshChecksUntil(
    enableDemoRefreshExecution().then(
      () => undefined,
      (error: unknown) => {
        console.error("The demo refresh switch write failed.", error);
      },
    ),
  );
}
