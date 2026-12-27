import { definePlugin } from "nitro";
import { onServerClose } from "../shutdown.ts";
import { startScheduleScan, stopScheduleScan } from "../refresh/scan.ts";

/** Start the in-process schedule scan. The scan enqueues nothing while the switch is off. */
export default definePlugin(() => {
  startScheduleScan();
  onServerClose(async () => {
    stopScheduleScan();
  });
});
