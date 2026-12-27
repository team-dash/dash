import { cronMeetsMinimumInterval, isIanaTimeZone } from "./schedule.ts";

export const SCHEDULE_KINDS = [
  "every_n_minutes",
  "hourly",
  "daily",
  "weekly",
  "monthly",
  "custom",
  "manual",
] as const;

export type ScheduleKind = (typeof SCHEDULE_KINDS)[number];

export interface ScheduleSpec {
  kind: ScheduleKind;
  timezone: string;
  cron: string | null;
  intervalMinutes: number | null;
  hour: number | null;
  minute: number | null;
  weekday: number | null;
  monthDay: number | null;
}

const KIND_SET = new Set<string>(SCHEDULE_KINDS);

export function isScheduleKind(value: unknown): value is ScheduleKind {
  return typeof value === "string" && KIND_SET.has(value);
}

export function resolveTimeZone(value: unknown): string {
  if (typeof value === "string" && value.trim() && isIanaTimeZone(value.trim())) return value.trim();
  return "UTC";
}

function intIn(value: unknown, min: number, max: number, fallback: number): number | null {
  if (value === undefined || value === null || value === "") return fallback;
  if (typeof value !== "number" || !Number.isInteger(value) || value < min || value > max) return null;
  return value;
}

/** Build a stored schedule from the tool input. A bad field returns null. */
export function parseScheduleSpec(input: {
  kind?: unknown;
  timezone?: unknown;
  cron?: unknown;
  intervalMinutes?: unknown;
  hour?: unknown;
  minute?: unknown;
  weekday?: unknown;
  monthDay?: unknown;
}): ScheduleSpec | { error: string } {
  const timezone = resolveTimeZone(input.timezone);
  const kind = input.kind === undefined ? (typeof input.cron === "string" ? "custom" : null) : input.kind;
  if (!isScheduleKind(kind)) return { error: "Give a known schedule kind." };
  const minute = intIn(input.minute, 0, 59, 0);
  const hour = intIn(input.hour, 0, 23, 0);
  const weekday = intIn(input.weekday, 0, 6, 1);
  const monthDay = intIn(input.monthDay, 1, 31, 1);
  if (minute === null || hour === null || weekday === null || monthDay === null) {
    return { error: "A schedule time field is not valid." };
  }
  if (kind === "manual") {
    return { kind, timezone, cron: null, intervalMinutes: null, hour: null, minute: null, weekday: null, monthDay: null };
  }
  if (kind === "every_n_minutes") {
    const interval = typeof input.intervalMinutes === "number" ? input.intervalMinutes : NaN;
    if (!Number.isInteger(interval) || interval < 15) return { error: "The schedule interval must be at least 15 minutes." };
    const cron = `*/${interval} * * * *`;
    if (interval < 15) return { error: "The schedule interval must be at least 15 minutes." };
    if (60 % interval !== 0 && interval < 60) {
      // A step that does not divide 60 can leave a short gap at the hour boundary, for example */20 then minute 0.
      const gap = 60 % interval;
      if (gap > 0 && gap < 15) return { error: "The schedule interval must be at least 15 minutes." };
    }
    return { kind, timezone, cron, intervalMinutes: interval, hour: null, minute: null, weekday: null, monthDay: null };
  }
  if (kind === "hourly") {
    return { kind, timezone, cron: `${minute} * * * *`, intervalMinutes: 60, hour: null, minute, weekday: null, monthDay: null };
  }
  if (kind === "daily") {
    return { kind, timezone, cron: `${minute} ${hour} * * *`, intervalMinutes: null, hour, minute, weekday: null, monthDay: null };
  }
  if (kind === "weekly") {
    return { kind, timezone, cron: `${minute} ${hour} * * ${weekday}`, intervalMinutes: null, hour, minute, weekday, monthDay: null };
  }
  if (kind === "monthly") {
    return { kind, timezone, cron: `${minute} ${hour} ${monthDay} * *`, intervalMinutes: null, hour, minute, weekday: null, monthDay };
  }
  if (typeof input.cron !== "string" || !cronMeetsMinimumInterval(input.cron)) {
    return { error: "The schedule interval must be at least 15 minutes." };
  }
  return { kind: "custom", timezone, cron: input.cron.trim(), intervalMinutes: null, hour: null, minute: null, weekday: null, monthDay: null };
}

interface ZonedParts {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  weekday: number;
}

const zoneFormatters = new Map<string, Intl.DateTimeFormat>();

function zoneFormatter(timeZone: string): Intl.DateTimeFormat {
  const cached = zoneFormatters.get(timeZone);
  if (cached) return cached;
  const created = new Intl.DateTimeFormat("en-US", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    weekday: "short",
    hourCycle: "h23",
  });
  zoneFormatters.set(timeZone, created);
  return created;
}

function zonedParts(date: Date, timeZone: string): ZonedParts {
  const parts = zoneFormatter(timeZone).formatToParts(date);
  const read = (type: string) => parts.find((part) => part.type === type)?.value ?? "";
  const weekdayName = read("weekday");
  const weekday = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].indexOf(weekdayName);
  return {
    year: Number(read("year")),
    month: Number(read("month")),
    day: Number(read("day")),
    hour: Number(read("hour")),
    minute: Number(read("minute")),
    weekday,
  };
}

function daysInMonth(year: number, month: number): number {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

function fieldMatch(field: string, value: number): boolean {
  if (field === "*") return true;
  const step = field.match(/^\*\/(\d+)$/);
  if (step) return value % Number(step[1]) === 0;
  return field.split(",").some((item) => Number(item) === value);
}

function cronMatches(cron: string, parts: ZonedParts, clampMonthDay: boolean): boolean {
  const fields = cron.trim().split(/\s+/);
  if (fields.length !== 5) return false;
  const [minute, hour, dayOfMonth, month, weekday] = fields;
  if (!fieldMatch(minute!, parts.minute) || !fieldMatch(hour!, parts.hour) || !fieldMatch(month!, parts.month)) return false;
  const last = daysInMonth(parts.year, parts.month);
  const dayField = dayOfMonth!;
  const dayOk =
    dayField === "*"
      ? true
      : clampMonthDay && Number(dayField) > last
        ? parts.day === last
        : fieldMatch(dayField, parts.day);
  const weekdayOk = weekday === "*" ? true : fieldMatch(weekday!, parts.weekday);
  if (dayField !== "*" && weekday !== "*") return dayOk || weekdayOk;
  return dayOk && weekdayOk;
}

/**
 * Next UTC instant strictly after `after` that matches the cron in `timeZone`.
 * A missing local time during a DST spring-forward moves to the next valid minute.
 * A repeated local time during a DST fall-back runs once, at the first occurrence.
 * A monthly day past the month length runs on the last day of that month.
 */
export function nextScheduleRun(
  cron: string | null,
  timeZone: string,
  after: Date,
  options: { clampMonthDay?: boolean } = {},
): Date | null {
  if (!cron) return null;
  const zone = resolveTimeZone(timeZone);
  const start = new Date(after.getTime() + 60_000);
  start.setUTCSeconds(0, 0);
  const limit = start.getTime() + 400 * 24 * 60 * 60_000;
  const clamp = options.clampMonthDay === true;
  let previous = zonedParts(new Date(start.getTime() - 60_000), zone);
  for (let time = start.getTime(); time <= limit; time += 60_000) {
    const candidate = new Date(time);
    const parts = zonedParts(candidate, zone);
    const jumped = localMinutes(parts) - localMinutes(previous);
    if (jumped > 1 && jumped < 180) {
      for (let skipped = 1; skipped < jumped; skipped += 1) {
        const missing = addLocalMinutes(previous, skipped);
        if (cronMatches(cron, missing, clamp) && !localStampSeen(candidate, missing, zone)) {
          return candidate;
        }
      }
    }
    if (cronMatches(cron, parts, clamp) && !localStampSeen(candidate, parts, zone)) {
      return candidate;
    }
    previous = parts;
  }
  return null;
}

function localMinutes(parts: ZonedParts): number {
  return parts.day * 24 * 60 + parts.hour * 60 + parts.minute;
}

function addLocalMinutes(parts: ZonedParts, delta: number): ZonedParts {
  const total = parts.hour * 60 + parts.minute + delta;
  return {
    ...parts,
    hour: Math.floor(total / 60) % 24,
    minute: total % 60,
  };
}

/** True when the same local stamp already occurred in the previous two hours. */
function localStampSeen(date: Date, parts: ZonedParts, timeZone: string): boolean {
  for (let back = 1; back <= 120; back += 1) {
    const earlier = zonedParts(new Date(date.getTime() - back * 60_000), timeZone);
    if (
      earlier.year === parts.year &&
      earlier.month === parts.month &&
      earlier.day === parts.day &&
      earlier.hour === parts.hour &&
      earlier.minute === parts.minute
    ) {
      return true;
    }
  }
  return false;
}
