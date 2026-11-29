/** True for a real calendar date written as YYYY-MM-DD (rejects 2027-02-29, 2027-13-01, …). */
export function isIsoCalendarDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const d = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === value;
}

export type Duration = { count: number; unit: "day" | "week" | "month" | "year" };

/** "3 months", "90 days", "1 year", "6 weeks" → Duration; anything else → null. */
export function parseDuration(raw: unknown): Duration | null {
  if (typeof raw !== "string") return null;
  const m = /^\s*(\d{1,4})\s*(day|week|month|year)s?\s*$/i.exec(raw);
  if (!m) return null;
  const count = Number(m[1]);
  if (count < 1) return null;
  return { count, unit: m[2]!.toLowerCase() as Duration["unit"] };
}

/**
 * Calendar date `duration` after `isoDate` (both YYYY-MM-DD, UTC). Month and year steps clamp to the
 * end of a shorter month (Jan 31 + 1 month = Feb 28/29).
 */
export function addDuration(isoDate: string, duration: Duration): string {
  const [y, m, d] = isoDate.split("-").map(Number) as [number, number, number];
  if (duration.unit === "day" || duration.unit === "week") {
    const days = duration.count * (duration.unit === "week" ? 7 : 1);
    return new Date(Date.UTC(y, m - 1, d + days)).toISOString().slice(0, 10);
  }
  const months = duration.count * (duration.unit === "year" ? 12 : 1);
  const target = new Date(Date.UTC(y, m - 1 + months, 1));
  const lastDay = new Date(Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 0)).getUTCDate();
  target.setUTCDate(Math.min(d, lastDay));
  return target.toISOString().slice(0, 10);
}
