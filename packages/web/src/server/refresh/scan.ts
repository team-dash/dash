import { refreshSchedules } from "../db.ts";
import { enqueueRefreshJob } from "./queue.ts";
import { nextScheduleRun } from "./schedule-math.ts";
import { refreshExecutionAllowed } from "./switch.ts";

export interface ScheduleScanResult {
  due: number;
  queued: number;
  advanced: number;
  executionAllowed: boolean;
}

/**
 * Find due schedules and compute the next run.
 * Missed slots coalesce into one due event.
 * When the execution switch is off, the scan persists the next run and enqueues nothing.
 */
export async function scanDueSchedules(now = new Date(), workspaceId?: string): Promise<ScheduleScanResult> {
  const executionAllowed = await refreshExecutionAllowed();
  const filter: Record<string, unknown> = {
    enabled: true,
    nextRunAt: { $lte: now.toISOString(), $ne: "" },
    kind: { $ne: "manual" },
  };
  if (workspaceId) filter.workspaceId = workspaceId;
  const due = await (await refreshSchedules()).find(filter).toArray();
  let queued = 0;
  let advanced = 0;
  for (const schedule of due) {
    if (!schedule.cron) continue;
    const next = nextScheduleRun(schedule.cron, schedule.timezone || "UTC", now, {
      clampMonthDay: schedule.kind === "monthly",
    });
    if (executionAllowed) {
      await enqueueRefreshJob({
        workspaceId: schedule.workspaceId,
        datasetId: schedule.datasetId,
        kind: "refresh_dataset",
        trigger: "schedule",
        slot: schedule.nextRunAt,
      });
      queued += 1;
    }
    await (await refreshSchedules()).updateOne(
      { _id: schedule._id, nextRunAt: schedule.nextRunAt },
      {
        $set: {
          lastDueAt: schedule.nextRunAt,
          nextRunAt: next ? next.toISOString() : "",
          updatedAt: now.toISOString(),
        },
      },
    );
    advanced += 1;
  }
  return { due: due.length, queued, advanced, executionAllowed };
}

let scanTimer: ReturnType<typeof setInterval> | undefined;

/** In-process fallback while the container is awake. The tick endpoint runs the same scan. */
export function startScheduleScan(): void {
  if (scanTimer) return;
  scanTimer = setInterval(() => {
    void scanDueSchedules().catch(() => undefined);
  }, 60_000);
  scanTimer.unref?.();
}

export function stopScheduleScan(): void {
  if (!scanTimer) return;
  clearInterval(scanTimer);
  scanTimer = undefined;
}
