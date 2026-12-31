import { setTimeout as sleep } from "node:timers/promises";
import { hashSecret, safeEqualHex } from "./crypto.ts";
import { refreshJobsV2, refreshSchedules } from "./db.ts";
import { multiTenancyEnabled } from "./env.ts";
import { removeDeletedOrganizations } from "./operator/organizations.ts";
import { drainRefreshJobs } from "./refresh/runner.ts";
import { scanDueSchedules } from "./refresh/scan.ts";
import { refreshExecutionAllowed } from "./refresh/switch.ts";
import { tenancyReady } from "./tenancy/adoption.ts";
import { runInOrganization } from "./tenancy/context.ts";
import { findActiveOrganization, listActiveOrganizations } from "./tenancy/registry.ts";

/**
 * What starts the work that is due.
 *
 * - `internal`: the timers of this server.
 * - `external`: a request to `/api/system/tick` from a scheduler of your choice.
 * - `off`: nothing. The server only answers requests.
 */
export type SchedulerMode = "internal" | "external" | "off";

const MIN_SECRET = 32;

export function schedulerMode(env: NodeJS.ProcessEnv = process.env): SchedulerMode {
  const value = env.DASH_SCHEDULER?.trim().toLowerCase() || "internal";
  if (value !== "internal" && value !== "external" && value !== "off") {
    throw new Error("DASH_SCHEDULER must be internal, external, or off.");
  }
  return value;
}

/** Stop the start of a server with a wrong scheduler configuration. */
export function assertScheduler(env: NodeJS.ProcessEnv = process.env): void {
  if (schedulerMode(env) === "external" && (env.DASH_SCHEDULER_SECRET?.trim() ?? "").length < MIN_SECRET) {
    throw new Error(`DASH_SCHEDULER=external needs DASH_SCHEDULER_SECRET with ${MIN_SECRET} characters or more.`);
  }
}

/** Compare the secret of a wake-up request in constant time. */
export function isSchedulerSecret(token: string | undefined): boolean {
  const secret = process.env.DASH_SCHEDULER_SECRET?.trim() ?? "";
  return secret.length >= MIN_SECRET && token !== undefined && safeEqualHex(hashSecret(token), hashSecret(secret));
}

/** The answer to a wake-up. It names no organization and no data. */
export interface WorkSummary {
  /** Schedules that were due. */
  due: number;
  /** Jobs that ran. A failed job is also in this number. */
  jobs: number;
  /** Organizations with an error. The log of the server has the details. */
  failed: number;
  /** True when work waits now. Send the next request without a delay. */
  remaining: boolean;
  /** The time of the next work, or null. */
  nextDueAt: string | null;
}

/** The organizations that one call works on at the same time. */
const PARALLEL = 4;

/** One organization, or the whole install when it has only one. */
interface Unit {
  /** Empty for an install with one organization. */
  id: string;
  run<T>(work: () => Promise<T>): Promise<T | undefined>;
}

/** Dash looks for deleted organizations one time each hour. */
const REMOVAL_MS = 60 * 60 * 1000;
let nextRemoval = 0;

/** The organizations with a job that did not end before the answer to a wake-up. */
const working = new Set<string>();

/** Run a job, and remember the organization until the job ends. */
async function tracked<T>(unit: Unit, work: () => Promise<T>): Promise<T | undefined> {
  if (unit.id) working.add(unit.id);
  try {
    return await unit.run(work);
  } finally {
    working.delete(unit.id);
  }
}

async function units(): Promise<Unit[]> {
  if (!multiTenancyEnabled()) return [{ id: "", run: (work) => work() }];
  await tenancyReady();
  const list = (await listActiveOrganizations()).map(
    ({ id }): Unit => ({
      id,
      // The status can change while the organization waits.
      run: async (work) => {
        const organization = await findActiveOrganization(id);
        return organization && runInOrganization(organization, work);
      },
    }),
  );
  // Start at a different organization each time, so that the same one is not always last.
  const start = Math.floor(Math.random() * list.length);
  return [...list.slice(start), ...list.slice(0, start)];
}

/** The time when the current organization has work again. A time in the past means that work waits now. */
async function nextDue(): Promise<string | undefined> {
  const schedule = await (await refreshSchedules())
    .find({ enabled: true, nextRunAt: { $ne: "" }, kind: { $ne: "manual" } })
    .sort({ nextRunAt: 1 })
    .limit(1)
    .next();
  const times = [schedule?.nextRunAt];
  // Nothing runs a job while the switch is off.
  if (await refreshExecutionAllowed()) {
    const jobs = await refreshJobsV2();
    const queued = await jobs.find({ status: "queued" }).sort({ nextAttemptAt: 1 }).limit(1).next();
    // A job of a server that stopped runs again after its lease ends.
    const leased = await jobs.find({ status: "leased" }).sort({ leaseUntil: 1 }).limit(1).next();
    times.push(queued?.nextAttemptAt, leased?.leaseUntil ?? undefined);
  }
  return times.filter((time) => time !== undefined).sort()[0];
}

/**
 * Do the work that is due, for each active organization. No new job starts
 * after `until`, and the result does not wait for a job that continues. The
 * next call skips the organization of that job, and not the others. A job has
 * a lease in the database, so two servers that do this at the same time do not
 * run it twice.
 */
export async function runDueWork(until: number): Promise<WorkSummary> {
  const all = await units();
  const summary: WorkSummary = { due: 0, jobs: 0, failed: 0, remaining: false, nextDueAt: null };
  const broken = new Set<string>();

  async function each(line: Unit[], work: () => Promise<boolean>, limited: boolean): Promise<void> {
    const worker = async () => {
      for (let unit = line.shift(); unit; unit = line.shift()) {
        if (limited && Date.now() >= until) return;
        try {
          // An organization with more work goes to the end of the line.
          if (await unit.run(work)) line.push(unit);
        } catch (error) {
          broken.add(unit.id);
          console.error("The scheduled work of an organization failed.", error);
        }
      }
    };
    await Promise.all(Array.from({ length: Math.min(PARALLEL, line.length) }, worker));
  }

  await each(
    [...all],
    async () => {
      const { due } = await scanDueSchedules();
      summary.due += due;
      return false;
    },
    true,
  );
  const jobs = each(
    all.filter(({ id }) => !working.has(id)).map((unit) => ({ ...unit, run: (work) => tracked(unit, work) })),
    async () => {
      const ran = await drainRefreshJobs(undefined, 1);
      summary.jobs += ran;
      return ran > 0;
    },
    true,
  );
  await Promise.race([jobs, sleep(until - Date.now(), undefined, { ref: false })]);
  if (multiTenancyEnabled() && Date.now() >= nextRemoval) {
    nextRemoval = Date.now() + REMOVAL_MS;
    await removeDeletedOrganizations().catch((error: unknown) => {
      summary.failed += 1;
      console.error("Dash could not remove the data of a deleted organization.", error);
    });
  }
  const times: string[] = [];
  await each(
    [...all],
    async () => {
      const time = await nextDue();
      if (time) times.push(time);
      return false;
    },
    false,
  );
  summary.failed += broken.size;
  summary.nextDueAt = times.sort()[0] ?? null;
  summary.remaining = summary.nextDueAt !== null && summary.nextDueAt <= new Date().toISOString();
  return summary;
}

/** The time for the jobs of one request. */
export const TICK_MS = 25_000;

let running = false;

/** Answer one wake-up. A second one during the work returns at once, so that requests cannot collect. */
export async function schedulerTick(limitMs = TICK_MS): Promise<WorkSummary | "busy"> {
  if (running) return "busy";
  running = true;
  try {
    return await runDueWork(Date.now() + limitMs);
  } finally {
    running = false;
  }
}

/** Remove deleted organizations each hour, on a server that uses its own timers. */
export function startRemovalTimer(): () => void {
  if (!multiTenancyEnabled()) return () => undefined;
  const timer = setInterval(() => {
    removeDeletedOrganizations().catch((error: unknown) => {
      console.error("Dash could not remove the data of a deleted organization.", error);
    });
  }, REMOVAL_MS);
  timer.unref();
  return () => clearInterval(timer);
}
