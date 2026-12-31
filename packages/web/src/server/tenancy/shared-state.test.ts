import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";

const SERVER = new URL("..", import.meta.url).pathname;

/** One process serves all organizations. Each entry says why its state is safe to share. */
const REVIEWED: Record<string, string> = {
  "refresh/runner.ts jobTimer": "One timer runs the job for each organization",
  "refresh/scan.ts runningScans": "The key contains the organization",
  "refresh/scan.ts scanTimer": "One timer runs the scan for each organization",
  "refresh/schedule-math.ts zoneFormatters": "Date formats have no organization data",
  "refresh/switch.ts bootWrite": "Only an install with one organization changes it",
  "scheduler.ts nextRemoval": "One removal works for all organizations",
  "scheduler.ts running": "One wake-up works for all organizations",
  "scheduler.ts working": "Holds organization ids",
  "seed.ts seedTasks": "The key is the organization",
  "services/dashboard-view.ts activeCallers": "The key contains the organization",
  "services/dataset-export.ts EMPTY_PROGRESS": "Nothing writes to this list",
  "services/dev-seed.ts currentRuns": "The key is the organization",
  "services/dev-seed.ts seedModule": "This is a module and has no organization data",
  "tenancy/adoption.ts ready": "The move of the existing install happens once in a process",
  "tenancy/egress.ts loopback": "These address ranges are the same for all organizations",
  "tenancy/egress.ts privateRanges": "These address ranges are the same for all organizations",
};

/** A module variable that can change: each `let`, and each empty collection. */
const STATE = /^(?:export )?(?:let (\w+)|const (\w+)[^=\n]*= (?:new (?:Map|Set|WeakMap|WeakSet)(?:<.*>)?\(\)|new \w+(?:\.\w+)*\(\)|\[\]|\{\});)/gm;

it("has no module state that nobody reviewed for organizations", () => {
  const files = readdirSync(SERVER, { recursive: true, encoding: "utf8" }).filter(
    (file) => file.endsWith(".ts") && !file.endsWith(".test.ts") && !/(?:^|\/)test-[^/]+$/.test(file),
  );
  const found = files.flatMap((file) =>
    [...readFileSync(join(SERVER, file), "utf8").matchAll(STATE)].map((match) => `${file} ${match[1] ?? match[2]}`),
  );
  expect(found.sort()).toEqual(Object.keys(REVIEWED).sort());
});
