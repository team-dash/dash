import { refreshExecutionControl } from "../db.ts";

/** True only when the environment value is `1` or `true`. Any other value fails closed. */
export function envAllowsRefreshExecution(value: string | undefined = process.env.DASH_REFRESH_EXECUTION): boolean {
  return value === "1" || value === "true";
}

/**
 * Both the environment switch and the database control must allow execution.
 * An absent document, a bad shape, a read error, or `enabled` other than true turns execution off.
 */
export async function refreshExecutionAllowed(): Promise<boolean> {
  if (!envAllowsRefreshExecution()) return false;
  try {
    const doc = await (await refreshExecutionControl()).findOne({ _id: "refresh_execution" });
    return doc?.enabled === true;
  } catch {
    return false;
  }
}
