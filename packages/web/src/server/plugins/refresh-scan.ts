import { definePlugin } from "nitro";
import { onServerClose } from "../shutdown.ts";
import { startJobRunner, stopJobRunner } from "../refresh/runner.ts";
import { startScheduleScan, stopScheduleScan } from "../refresh/scan.ts";
import { schedulerMode, startRemovalTimer } from "../scheduler.ts";

/** Start the timers of this server, unless a different scheduler starts the work. */
export default definePlugin(() => {
  if (schedulerMode() !== "internal") return;
  startScheduleScan();
  startJobRunner();
  const stopRemovalTimer = startRemovalTimer();
  onServerClose(async () => {
    stopScheduleScan();
    stopJobRunner();
    stopRemovalTimer();
  });
});
