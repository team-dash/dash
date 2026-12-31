import { definePlugin } from "nitro";
import { printFirstOperatorLink } from "../operator/operators.ts";
import { startTenancy } from "../tenancy/startup.ts";

/** Stop the process when the configuration is not safe. A server with no guard must not answer. */
export default definePlugin(() => {
  try {
    startTenancy();
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
  }
  printFirstOperatorLink().catch((error: unknown) => {
    console.error("Dash could not create an operator link.", error);
  });
});
