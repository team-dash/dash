import { definePlugin } from "nitro";
import { printFirstSystemAdminLink } from "../system/admins.ts";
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
  printFirstSystemAdminLink().catch((error: unknown) => {
    console.error("Dash could not create a link for the first System Admin.", error);
  });
});
