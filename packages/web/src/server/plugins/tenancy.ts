import { definePlugin } from "nitro";
import { startTenancy } from "../tenancy/startup.ts";

/** Stop the process when the configuration is not safe. A server with no guard must not answer. */
export default definePlugin(() => {
  try {
    startTenancy();
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
  }
});
