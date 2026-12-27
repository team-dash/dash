import {
  cronMeetsMinimumInterval,
  intervalMeetsMinimum,
  isIanaTimeZone,
  parseCron,
  type ParsedCron,
} from "./schedule.ts";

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
const SEARCH_DAYS = 8 * 366;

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

/** Build a stored schedule from the tool input. A bad field returns an error. */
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
  const weekdayRaw = intIn(input.weekday, 0, 7, 1);
  const weekday = weekdayRaw === 7 ? 0 : weekdayRaw;
  const monthDay = intIn(input.monthDay, 1, 31, 1);
  if (minute === null || hour === null || weekday === null || monthDay === null) {
    return { error: "A schedule time field is not valid." };
  }
  if (kind === "manual") {
    return { kind, timezone, cron: null, intervalMinutes: null, hour: null, minute: null, weekday: null, monthDay: null };
  }
  if (kind === "every_n_minutes") {
    const interval = typeof input.intervalMinutes === "number" ? input.intervalMinutes : NaN;
    if (!Number.isInteger(interval) || interval < 15) {
      return { error: "The schedule interval must be at least 15 minutes." };
    }
    if (!intervalMeetsMinimum(interval)) {
      return { error: "The schedule interval must be at most 1440 minutes." };
    }
    return { kind, timezone, cron: null, intervalMinutes: interval, hour: null, minute: null, weekday: null, monthDay: null };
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
  if (typeof input.cron !== "string") return { error: "The cron expression is not valid." };
  const parsed = parseCron(input.cron);
  if ("error" in parsed) return parsed;
  if (!cronMeetsMinimumInterval(input.cron)) {
    return { error: "The schedule interval must be at least 15 minutes." };
  }
  return {
    kind: "custom",
    timezone,
    cron: input.cron.trim(),
    intervalMinutes: null,
    hour: null,
    minute: null,
    weekday: null,
    monthDay: null,
  };
}

/** Next epoch-aligned slot strictly after `after`. */
export function nextIntervalRun(intervalMinutes: number, after: Date): Date {
  const slot = intervalMinutes * 60_000;
  const next = Math.floor(after.getTime() / slot) * slot + slot;
  return new Date(next);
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

function sameLocal(parts: ZonedParts, year: number, month: number, day: number, hour: number, minute: number): boolean {
  return parts.year === year && parts.month === month && parts.day === day && parts.hour === hour && parts.minute === minute;
}

const DST_SHIFT_MS = 3 * 60 * 60_000;

function offsetMs(utc: number, zone: string): number {
  const parts = zonedParts(new Date(utc), zone);
  return Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute) - utc;
}

function localStamp(parts: ZonedParts): number {
  return Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute);
}

/**
 * UTC instant for one local stamp.
 * Check each offset in effect within 3 hours of the local stamp.
 * Pick the earliest UTC instant that formats back to that local time.
 * A missing local time moves to the first valid minute after the gap.
 * A repeated local time uses the first occurrence.
 */
function utcForLocal(
  year: number,
  month: number,
  day: number,
  hour: number,
  minute: number,
  zone: string,
): Date {
  const target = Date.UTC(year, month - 1, day, hour, minute);
  const windowStart = target - 18 * 60 * 60_000;
  const windowEnd = target + 18 * 60 * 60_000;
  const offsets = new Set<number>();
  for (let sample = windowStart; sample <= windowEnd; sample += 30 * 60_000) {
    offsets.add(offsetMs(sample, zone));
  }
  let earliest: number | null = null;
  for (const offset of offsets) {
    const candidate = target - offset;
    for (let sample = candidate - DST_SHIFT_MS; sample <= candidate + DST_SHIFT_MS; sample += 30 * 60_000) {
      offsets.add(offsetMs(sample, zone));
    }
  }
  for (const offset of offsets) {
    const candidate = target - offset;
    if (!sameLocal(zonedParts(new Date(candidate), zone), year, month, day, hour, minute)) continue;
    if (earliest === null || candidate < earliest) earliest = candidate;
  }
  if (earliest !== null) return new Date(earliest);
  for (let utc = windowStart; utc <= windowEnd; utc += 60_000) {
    if (localStamp(zonedParts(new Date(utc), zone)) > target) return new Date(utc);
  }
  return new Date(target);
}

function dayMatches(parsed: ParsedCron, year: number, month: number, day: number, weekday: number, clamp: boolean): boolean {
  const last = daysInMonth(year, month);
  const dayOk = parsed.dayOfMonth.some((value) => value === day || (clamp && value > last && day === last));
  const weekdayOk = parsed.weekday.includes(weekday);
  if (parsed.dayRestricted && parsed.weekdayRestricted) return dayOk || weekdayOk;
  if (parsed.dayRestricted) return dayOk;
  if (parsed.weekdayRestricted) return weekdayOk;
  return true;
}

/**
 * Next UTC instant strictly after `after` that matches the cron in `timeZone`.
 * The search skips by month, day, hour, and minute and covers 8 years.
 * A monthly day past the month length runs on the last day of that month when clamp is on.
 */
export function nextScheduleRun(
  cron: string | null,
  timeZone: string,
  after: Date,
  options: { clampMonthDay?: boolean } = {},
): Date | null {
  if (!cron) return null;
  const parsed = parseCron(cron);
  if ("error" in parsed) return null;
  const zone = resolveTimeZone(timeZone);
  const clamp = options.clampMonthDay === true;
  const start = zonedParts(after, zone);
  let year = start.year;
  let month = start.month;
  let day = start.day;
  let best: Date | null = null;
  for (let offset = 0; offset <= SEARCH_DAYS; offset += 1) {
    const weekday = new Date(Date.UTC(year, month - 1, day)).getUTCDay();
    const dayParts = { year, month, day, weekday };
    const nextDay = new Date(Date.UTC(year, month - 1, day + 1));
    year = nextDay.getUTCFullYear();
    month = nextDay.getUTCMonth() + 1;
    day = nextDay.getUTCDate();
    if (!parsed.month.includes(dayParts.month)) continue;
    if (!dayMatches(parsed, dayParts.year, dayParts.month, dayParts.day, dayParts.weekday, clamp)) continue;
    for (const hour of parsed.hour) {
      for (const minute of parsed.minute) {
        const candidate = utcForLocal(dayParts.year, dayParts.month, dayParts.day, hour, minute, zone);
        if (candidate.getTime() <= after.getTime()) continue;
        if (!best || candidate.getTime() < best.getTime()) best = candidate;
      }
    }
    if (best) return best;
  }
  return null;
}
