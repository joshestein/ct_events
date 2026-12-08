import type { Item } from "./agenda.ts";
import { TIME_ZONE, fromLocalDateTime, toLocalDate } from "./time.ts";
import type { Listing } from "./types.ts";

// Labels shared by the HTML page and events.md

const clockFormat = new Intl.DateTimeFormat("en-GB", {
  timeZone: TIME_ZONE,
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});
const weekdayFormat = new Intl.DateTimeFormat("en-GB", { timeZone: TIME_ZONE, weekday: "short" });
const weekdayLongFormat = new Intl.DateTimeFormat("en-GB", { timeZone: TIME_ZONE, weekday: "long" });
const dayFormat = new Intl.DateTimeFormat("en-GB", {
  timeZone: TIME_ZONE,
  weekday: "short",
  day: "numeric",
  month: "short",
});
const shortDateFormat = new Intl.DateTimeFormat("en-GB", { timeZone: TIME_ZONE, day: "numeric", month: "short" });

const noon = (date: string) => new Date(fromLocalDateTime(`${date}T12:00:00`));

export const clock = (iso: string | Date) => clockFormat.format(new Date(iso));
/** "2026-12-04" -> "Fri 4 Dec" */
export const dayLabel = (date: string) => dayFormat.format(noon(date));
/** "2026-12-04" -> "Friday" */
export const weekdayLong = (date: string) => weekdayLongFormat.format(noon(date));
/** "2026-12-04" -> "4 Dec" */
export const shortDate = (date: string) => shortDateFormat.format(noon(date));

/** "4 Dec", or "4 Jan 2027" when the year is not the year of `from` */
export const dateFrom = (from: string, date: string) =>
  date.slice(0, 4) === from.slice(0, 4) ? shortDate(date) : `${shortDate(date)} ${date.slice(0, 4)}`;

/** Above this many days, list the times once instead of per day */
const SPELLED_OUT_DAYS = 3;

/**
 * "19:30", "14:00 + 19:30", "Thu 19:30, Fri 19:30, Sat 14:00 + 19:30" when Sessions are on a few days,
 * or "6 days, 10:00 + 14:00" when they are on most days. Many times collapse to a range (see `clocks`).
 */
export function sessionsLabel(item: Item): string {
  const byDate = Map.groupBy(item.sessions, (s) => toLocalDate(s));
  const times = (sessions: string[]) => clocks([...new Set(sessions.map(clock))].sort());
  if (byDate.size <= 1) return times(item.sessions);
  if (byDate.size > SPELLED_OUT_DAYS) return `${byDate.size} days, ${times(item.sessions)}`;
  return [...byDate].map(([date, sessions]) => `${weekdayFormat.format(noon(date))} ${times(sessions)}`).join(", ");
}

/** Above this many start times, show the first and last only */
const LISTED_TIMES = 4;

/** "14:00 + 19:30", or "10:00-20:00 (11 times)" for an attraction with hourly slots */
const clocks = (times: string[]) =>
  times.length > LISTED_TIMES ? `${times[0]}-${times.at(-1)} (${times.length} times)` : times.join(" + ");

/** Everything about when: Sessions, free-text times, and the dates of a Run or Ongoing Event */
export function whenLabel(item: Item): string {
  const { listing } = item;
  const parts = [item.sessions.length ? sessionsLabel(item) : listing.times];
  // Use the whole schedule here: the closing Session can fall outside the Upcoming window.
  const partialSchedule =
    listing.firstDate !== listing.lastDate && !listing.sessions.some((s) => toLocalDate(s) >= listing.lastDate);
  if (partialSchedule && item.sessions.length && item.dates.length === 1) {
    parts[0] = `${shortDate(item.dates[0]!)} ${parts[0]}`;
  }
  if (item.kind !== "single" || partialSchedule) {
    parts.push(`${shortDate(listing.firstDate)} to ${dateFrom(listing.firstDate, listing.lastDate)}`);
  }
  if (item.kind === "datesOnly") parts.push("session times unavailable");
  return parts.filter(Boolean).join(". ");
}

export function priceLabel(price: Listing["price"]): string | null {
  if (!price) return null;
  const rand = (n: number) => `R${Number.isInteger(n) ? n : n.toFixed(2)}`;
  if (price.max === null) return `From ${rand(price.min)}`;
  if (price.max === 0) return "Free";
  if (price.min === price.max) return rand(price.min);
  return `${price.min === 0 ? "Free" : rand(price.min)}-${rand(price.max)}`;
}

export const placeLabel = (listing: Listing) => [listing.venue ?? "Venue TBA", listing.area].filter(Boolean).join(", ");

/** New, Closing and Sold Out */
export const marksLabel = (item: Item) => [...item.marks, ...(item.listing.soldOut ? ["Sold Out"] : [])];

/** "Baxter Theatre, Rondebosch, until 2 Jan" for the Still running list */
export const untilLabel = (listing: Listing, from: string) =>
  [placeLabel(listing), `until ${dateFrom(from, listing.lastDate)}`].filter(Boolean).join(", ");
