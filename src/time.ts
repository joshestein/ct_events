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
