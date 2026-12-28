import { refreshExecutionControl } from "../db.ts";

/** True only when the environment value is `1` or `true`. Any other value fails closed. */
export function envAllowsRefreshExecution(value: string | undefined = process.env.DASH_REFRESH_EXECUTION): boolean {
  return value === "1" || value === "true";
}

/** Nitro does not await plugins. The first refresh check waits for this boot write. */
let bootWrite: Promise<void> = Promise.resolve();

/** Hold later refresh checks until the demo boot write finishes. */
export function holdRefreshChecksUntil(write: Promise<void>): void {
  bootWrite = write;
}

/**
 * Both the environment switch and the database control must allow execution.
 * An absent document, a bad shape, a read error, or `enabled` other than true turns execution off.
 */
export async function refreshExecutionAllowed(): Promise<boolean> {
  await bootWrite;
  try {
    const demo = await import("./demo-execution.ts");
    if (demo.demoEnvironmentAllowsRefresh() && envAllowsRefreshExecution()) {
      await demo.enableDemoRefreshExecution();
    }
  } catch (error) {
    console.error("The demo refresh switch write failed.", error);
  }
  if (!envAllowsRefreshExecution()) return false;
  try {
    const doc = await (await refreshExecutionControl()).findOne({ _id: "refresh_execution" });
    return doc?.enabled === true;
  } catch {
    return false;
  }
}
