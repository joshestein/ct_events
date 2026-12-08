// All Events are in Cape Town. South Africa has no daylight saving, so the offset is fixed.
export const TIME_ZONE = "Africa/Johannesburg";
const OFFSET = "+02:00";

export const HOUR = 60 * 60 * 1000;
export const DAY = 24 * HOUR;
const OFFSET_MS = 2 * HOUR;

/** See CONTEXT.md "Upcoming" */
export const UPCOMING_DAYS = 7;

/** The window a run fetches. One day more than Upcoming: a Snapshot is used until the next run. */
export const fetchWindow = (now: Date) => ({ from: now, to: new Date(now.getTime() + (UPCOMING_DAYS + 1) * DAY) });

/** "2026-10-27" in SAST, from a Date or an ISO string */
export function toLocalDate(instant: Date | string): string {
  return new Date(new Date(instant).getTime() + OFFSET_MS).toISOString().slice(0, 10);
}

/** SAST wall-clock time without offset -> ISO with offset */
export function fromLocalDateTime(local: string): string {
  return `${local.slice(0, 19)}${OFFSET}`;
}

/** "2026-12-04" + 3 -> "2026-12-07" */
export function addDays(date: string, days: number): string {
  return new Date(Date.parse(`${date}T00:00:00Z`) + days * DAY).toISOString().slice(0, 10);
}

/** Whole days from one local date to another */
export function daysBetween(from: string, to: string): number {
  return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / DAY);
}

const MONTHS = "january february march april may june july august september october november december".split(" ");

function isoDay(day: string, month: number, year: string): string {
  return `${year}-${String(month).padStart(2, "0")}-${day.padStart(2, "0")}`;
}

/** Extract a date from source text, such as "4 December 2026" or "07 Nov 2026". */
export function parseLocalDate(text: string): string {
  const m = /(\d{1,2})\s+([a-z]{3})[a-z]*\s+(\d{4})/i.exec(text);
  if (!m) throw new Error(`Unreadable date "${text}"`);
  const month = MONTHS.findIndex((name) => name.startsWith(m[2]!.toLowerCase())) + 1;
  if (!month) throw new Error(`Unreadable date "${text}"`);
  return isoDay(m[1]!, month, m[3]!);
}

/** A complete, valid calendar date. Promoter-entered listing fields may contain typos. */
export function checkedLocalDate(text: string): string | null {
  const match = /^(\d{1,2}) ([a-z]+) (\d{4})$/i.exec(text);
  if (!match) return null;
  const label = match[2]!.toLowerCase();
  const month = MONTHS.findIndex((name) => label === name || label === name.slice(0, 3)) + 1;
  if (!month) return null;
  const iso = isoDay(match[1]!, month, match[3]!);
  const parsed = new Date(`${iso}T00:00:00Z`);
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().startsWith(iso) ? iso : null;
}

/** "8 pm" or "10:30 am" -> "20:00" or "10:30". null for anything else. */
export function parseClock(text: string): string | null {
  const m = /^(\d{1,2})(?::(\d{2}))?\s*([ap])\.?m\.?$/i.exec(text.trim());
  if (!m) return null;
  const hour = (Number(m[1]) % 12) + (m[3]!.toLowerCase() === "p" ? 12 : 0);
  return `${String(hour).padStart(2, "0")}:${m[2] ?? "00"}`;
}
