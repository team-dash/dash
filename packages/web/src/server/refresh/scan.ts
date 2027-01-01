import { nowIso, refreshSchedules, scheduleTimes } from "../db.ts";
import { enqueueRefreshJobInsert } from "./queue.ts";
import { nextIntervalRun, nextScheduleRun } from "./schedule-math.ts";
import { refreshExecutionAllowed } from "./switch.ts";
import { organizationKey } from "../tenancy/context.ts";
import { organizationJob } from "../tenancy/jobs.ts";

export const SCAN_ROW_CAP = 100;

export interface ScheduleScanResult {
  due: number;
  queued: number;
  advanced: number;
  executionAllowed: boolean;
  skipped: boolean;
}

/** One entry for each running scan. The all-workspaces scan of an organization has an empty workspace id. */
const runningScans = new Set<string>();

/**
 * Find due schedules and compute the next run.
 * Missed slots coalesce into one due event.
 * When the execution switch is off, the scan persists the next run and enqueues nothing.
 * A second scan of the same workspace returns at once while that workspace scan is still running.
 * The all-workspaces scan has its own guard and does not block a tick for one workspace.
 */
export async function scanDueSchedules(now = new Date(), workspaceId?: string): Promise<ScheduleScanResult> {
  const scan = organizationKey(workspaceId);
  if (runningScans.has(scan)) {
    return {
      due: 0,
      queued: 0,
      advanced: 0,
      executionAllowed: await refreshExecutionAllowed(),
      skipped: true,
    };
  }
  runningScans.add(scan);
  try {
    const executionAllowed = await refreshExecutionAllowed();
    const filter: Record<string, unknown> = {
      enabled: true,
      nextRunAt: { $lte: now.toISOString(), $ne: "" },
      kind: { $ne: "manual" },
    };
    if (workspaceId) filter.workspaceId = workspaceId;
    const due = await (await refreshSchedules()).find(filter).sort({ nextRunAt: 1 }).limit(SCAN_ROW_CAP).toArray();
    let queued = 0;
    let advanced = 0;
    for (const schedule of due) {
      const next =
        schedule.kind === "every_n_minutes" && schedule.intervalMinutes
          ? nextIntervalRun(schedule.intervalMinutes, now)
          : schedule.cron
            ? nextScheduleRun(schedule.cron, schedule.timezone || "UTC", now, {
                clampMonthDay: schedule.kind === "monthly",
              })
            : null;
      if (executionAllowed) {
        const queuedJob = await enqueueRefreshJobInsert({
          workspaceId: schedule.workspaceId,
          datasetId: schedule.datasetId,
          kind: "refresh_dataset",
          trigger: "schedule",
          slot: schedule.nextRunAt,
        });
        if (queuedJob.rateLimited) continue;
        if (queuedJob.inserted) queued += 1;
      }
      const updated = await (await refreshSchedules()).updateOne(
        { _id: schedule._id, nextRunAt: schedule.nextRunAt },
        {
          $set: {
            lastDueAt: schedule.nextRunAt,
            lastRunAt: now.toISOString(),
            nextRunAt: next ? next.toISOString() : "",
            updatedAt: now.toISOString(),
          },
        },
      );
      if (updated.matchedCount === 1) advanced += 1;
    }
    return { due: due.length, queued, advanced, executionAllowed, skipped: false };
  } finally {
    runningScans.delete(scan);
  }
}

let scanTimer: ReturnType<typeof setInterval> | undefined;

/** In-process fallback while the container is awake. The tick endpoint runs the same scan. */
export function startScheduleScan(): void {
  if (scanTimer) return;
  const due = async () => (await scheduleTimes(nowIso())).keys();
  const scan = organizationJob("refresh schedule scan", due, async () => {
    await scanDueSchedules();
    return false;
  });
  scanTimer = setInterval(() => {
    void scan().catch((error: unknown) => {
      console.error("The refresh schedule scan failed.", error);
    });
  }, 60_000);
  scanTimer.unref?.();
}

export function stopScheduleScan(): void {
  if (!scanTimer) return;
  clearInterval(scanTimer);
  scanTimer = undefined;
}
