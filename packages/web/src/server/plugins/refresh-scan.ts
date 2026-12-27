import { definePlugin } from "nitro";
import { onServerClose } from "../shutdown.ts";
import { startJobRunner, stopJobRunner } from "../refresh/runner.ts";
import { startScheduleScan, stopScheduleScan } from "../refresh/scan.ts";

/** Start the in-process schedule scan and job runner. Both stay idle while the switch is off. */
export default definePlugin(() => {
  startScheduleScan();
  startJobRunner();
  onServerClose(async () => {
    stopScheduleScan();
    stopJobRunner();
  });
});
