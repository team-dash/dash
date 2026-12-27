const MIN_INTERVAL_MINUTES = 15;
const MAX_INTERVAL_MINUTES = 1440;

/** True when an every-N-minutes interval is inside the allowed range. */
export function intervalMeetsMinimum(interval: number): boolean {
  return Number.isInteger(interval) && interval >= MIN_INTERVAL_MINUTES && interval <= MAX_INTERVAL_MINUTES;
}

/** Expand one cron field. Return null when the syntax is not supported. */
export function cronFieldValues(field: string, min: number, max: number): number[] | null {
  if (field === "*") {
    const values: number[] = [];
    for (let value = min; value <= max; value += 1) values.push(value);
    return values;
  }
  const step = field.match(/^\*\/(\d+)$/);
  if (step) {
    const size = Number(step[1]);
    if (!Number.isInteger(size) || size < 1) return null;
    const values: number[] = [];
    for (let value = min; value <= max; value += size) values.push(value);
    return values.length > 0 ? values : null;
  }
  if (/^\d+$/.test(field)) {
    const value = Number(field);
    if (value < min || value > max) return null;
    return [value];
  }
  if (field.includes(",")) {
    const items = field.split(",");
    if (items.some((item) => !/^\d+$/.test(item))) return null;
    const values = items.map((item) => Number(item));
    if (values.some((value) => !Number.isInteger(value) || value < min || value > max)) return null;
    return [...new Set(values)].sort((a, b) => a - b);
  }
  return null;
}

/** True when sorted minute values stay at least 15 minutes apart, including the wrap to the next hour. */
export function minuteValuesMeetMinimum(values: number[]): boolean {
  if (values.length === 0) return false;
  if (values.length === 1) return true;
  for (let index = 1; index < values.length; index += 1) {
    if (values[index]! - values[index - 1]! < MIN_INTERVAL_MINUTES) return false;
  }
  return 60 - values[values.length - 1]! + values[0]! >= MIN_INTERVAL_MINUTES;
}

export interface ParsedCron {
  minute: number[];
  hour: number[];
  dayOfMonth: number[];
  month: number[];
  weekday: number[];
  dayRestricted: boolean;
  weekdayRestricted: boolean;
}

/** Parse a 5-field cron. Unsupported syntax returns an error string. */
export function parseCron(cron: string): ParsedCron | { error: string } {
  const parts = cron.trim().split(/\s+/);
  if (parts.length !== 5) return { error: "Give a 5-field cron expression." };
  const minute = cronFieldValues(parts[0]!, 0, 59);
  const hour = cronFieldValues(parts[1]!, 0, 23);
  const dayOfMonth = cronFieldValues(parts[2]!, 1, 31);
  const month = cronFieldValues(parts[3]!, 1, 12);
  const weekdayRaw = cronFieldValues(parts[4]!, 0, 7);
  if (!minute || !hour || !dayOfMonth || !month || !weekdayRaw) {
    return { error: "The cron expression is not valid." };
  }
  const weekday = [...new Set(weekdayRaw.map((value) => (value === 7 ? 0 : value)))].sort((a, b) => a - b);
  return {
    minute,
    hour,
    dayOfMonth,
    month,
    weekday,
    dayRestricted: parts[2] !== "*",
    weekdayRestricted: parts[4] !== "*",
  };
}

/** True when the cron cannot fire more often than every 15 minutes. */
export function cronMeetsMinimumInterval(cron: string): boolean {
  const parsed = parseCron(cron);
  if ("error" in parsed) return false;
  return minuteValuesMeetMinimum(parsed.minute);
}

export function isIanaTimeZone(value: string): boolean {
  try {
    new Intl.DateTimeFormat("en", { timeZone: value });
    return true;
  } catch {
    return false;
  }
}
