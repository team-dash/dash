/** True when the cron cannot fire more often than every 15 minutes. */
export function cronMeetsMinimumInterval(cron: string): boolean {
  const parts = cron.trim().split(/\s+/);
  if (parts.length !== 5) return false;
  const minute = parts[0]!;
  if (minute === "*") return false;
  const step = minute.match(/^\*\/(\d+)$/);
  if (step) return Number(step[1]) >= 15;
  if (/^\d+$/.test(minute)) {
    const value = Number(minute);
    return value >= 0 && value <= 59;
  }
  if (minute.includes(",")) {
    const values = minute.split(",").map((item) => Number(item));
    if (values.some((value) => !Number.isInteger(value) || value < 0 || value > 59)) return false;
    const sorted = [...values].sort((a, b) => a - b);
    for (let index = 1; index < sorted.length; index += 1) {
      if (sorted[index]! - sorted[index - 1]! < 15) return false;
    }
    if (sorted.length > 1 && 60 - sorted[sorted.length - 1]! + sorted[0]! < 15) return false;
    return true;
  }
  return false;
}

export function isIanaTimeZone(value: string): boolean {
  try {
    new Intl.DateTimeFormat("en", { timeZone: value });
    return true;
  } catch {
    return false;
  }
}
