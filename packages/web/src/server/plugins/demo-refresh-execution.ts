import { definePlugin } from "nitro";
import { startDemoRefreshBoot } from "../refresh/demo-execution.ts";

/** Start the demo database control write. Refresh checks wait for that write. */
export default definePlugin(() => {
  startDemoRefreshBoot();
});
