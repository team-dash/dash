import { definePlugin } from "nitro";
import { printSetupToken } from "../system/setup.ts";
import { checkDatabase } from "../db.ts";
import { startTenancy } from "../tenancy/startup.ts";

/** Stop the process when the configuration is not safe. A server with no guard must not answer. */
export default definePlugin(() => {
  try {
    startTenancy();
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
  }
  // The health check hides the reason from callers, so it must be in the log.
  void checkDatabase().then((check) => {
    if (!check.ok) console.error(`Dash cannot use its database. ${check.message}`);
  });
  printSetupToken().catch((error: unknown) => {
    console.error("Dash could not look for a System Admin.", error);
  });
});
