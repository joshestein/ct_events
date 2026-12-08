import { normaliseTitle } from "./text.ts";
import { UPCOMING_DAYS, addDays, daysBetween, toLocalDate } from "./time.ts";
import type { Event, Listing, Source } from "./types.ts";

/** See CONTEXT.md "Run": Sessions over more than 7 days, at most 3 days apart */
const RUN_MIN_DAYS = 7;
const RUN_MAX_GAP_DAYS = 3;
/** See CONTEXT.md "New" and "Closing" */
const NEW_DAYS = 7;
const CLOSING_DAYS = 14;

export type Kind = "single" | "run" | "ongoing" | "datesOnly";
export type Mark = "New" | "Closing";

export type Item = {
  listing: Listing;
  kind: Kind;
  marks: Mark[];
  /** Session starts in the Upcoming window, earliest first */
  sessions: string[];
  /** Local dates in the Upcoming window when the Event is on, earliest first */
  dates: string[];
};

export type Agenda = {
  /** First and last local date of the Upcoming window */
  from: string;
  to: string;
  /** Single Events, and Runs that are New or Closing, under their first date in the window */
  days: { date: string; items: Item[] }[];
  datesOnly: Item[];
  /** Ongoing Events that are New or Closing */
  ongoing: Item[];
  /** Runs and Ongoing Events that are neither New nor Closing. Shown by title only. */
  stillRunning: Item[];
};

type Found = { event: Event; sessions: string[]; dates: string[] };

/** Sorted, unique local dates of Session starts */
const localDates = (sessions: string[]) => [...new Set(sessions.map((s) => toLocalDate(s)))].sort();

const byTitle = (a: Item, b: Item) => a.listing.title.localeCompare(b.listing.title);

export function kindOf(event: Event): Kind {
  if (event.ongoing) return "ongoing";
  // See CONTEXT.md "Dates Only": no Sessions and no times, only a short date range. A longer one is a Run.
  const span = daysBetween(event.firstDate, event.lastDate);
  if (span <= RUN_MIN_DAYS) return !event.sessions.length && !event.times && span > 0 ? "datesOnly" : "single";
  // A weekly quiz listed as one Event with many dates is not a Run: each week is a separate choice
  const dates = localDates(event.sessions);
  return dates.slice(1).every((d, i) => daysBetween(dates[i]!, d) <= RUN_MAX_GAP_DAYS) ? "run" : "single";
}

export function marksOf(event: Event, today: string): Mark[] {
  const marks: Mark[] = [];
  if (event.firstDate >= addDays(today, -NEW_DAYS) && event.firstDate < addDays(today, NEW_DAYS)) marks.push("New");
  if (event.lastDate >= today && event.lastDate < addDays(today, CLOSING_DAYS)) marks.push("Closing");
  return marks;
}

export function buildAgenda(sources: Source[], events: Event[], now: Date): Agenda {
  const from = toLocalDate(now);
  const to = addDays(from, UPCOMING_DAYS - 1);
  const windowDates = Array.from({ length: UPCOMING_DAYS }, (_, i) => addDays(from, i));

  const found = events.flatMap((event): Found[] => {
    const sessions = event.sessions.filter((s) => Date.parse(s) >= now.getTime() && toLocalDate(s) <= to).sort();
    if (sessions.length) return [{ event, sessions, dates: localDates(sessions) }];
    // No Session in the window. Trust the Sessions only when they reach the end date. A Source can list fewer
    // Sessions than the Event has (Quicket stops listing weekly dates; a Luma conference has one start), and
    // then the date range is the best we know.
    if (event.sessions.some((s) => toLocalDate(s) >= event.lastDate)) return [];
    const dates = windowDates.filter((d) => d >= event.firstDate && d <= event.lastDate);
    return dates.length ? [{ event, sessions: [], dates }] : [];
  });

  const days = new Map<string, Item[]>();
  const agenda: Agenda = { from, to, days: [], ongoing: [], datesOnly: [], stillRunning: [] };
  for (const item of merge(sources, found, from)) {
    if (item.kind === "datesOnly") {
      agenda.datesOnly.push(item);
    } else if (item.kind === "single" || (item.kind === "run" && item.marks.length)) {
      const date = item.dates[0]!;
      days.set(date, [...(days.get(date) ?? []), item]);
    } else if (item.kind === "ongoing" && item.marks.length) agenda.ongoing.push(item);
    else agenda.stillRunning.push(item);
  }

  // An Item is filed under the date of its first Session, so that Session is its start that day. Timed Sessions
  // first, in start order. Events with only dates follow, by title.
  function byStart(a: Item, b: Item): number {
    const first = a.sessions[0];
    const second = b.sessions[0];
    if (first && second) return first.localeCompare(second) || byTitle(a, b);
    if (first) return -1;
    if (second) return 1;
    return byTitle(a, b);
  }
  agenda.days = [...days]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([date, items]) => ({ date, items: items.sort(byStart) }));
  agenda.datesOnly.sort(byTitle);
  agenda.ongoing.sort(byTitle);
  agenda.stillRunning.sort(byTitle);
  return agenda;
}

/** City tags and film ratings used on ticket listings. Other qualifiers distinguish performances. */
const TITLE_METADATA = /\s*\((?:CPT|Cape Town|(?:10-12PG|PG|A|7|10|13|16|18)(?:\s*(?:PPS|[BDHLNPSV]))*)\)\s*$/i;
export const titleKey = (title: string) => normaliseTitle(title.replace(TITLE_METADATA, ""));

/**
 * See README "Rules": merge only Events from different Sources with the same title, a shared date in the window,
 * and the same Venue. A missed merge costs a line; a wrong merge hides an Event. Source order breaks ties.
 */
function merge(sources: Source[], found: Found[], today: string): Item[] {
  const rank = (e: Event) => sources.findIndex((s) => s.id === e.source);
  const byKey = new Map<string, Item[]>();
  const items: Item[] = [];
  for (const { event, sessions, dates } of found.toSorted((a, b) => rank(a.event) - rank(b.event))) {
    const key = titleKey(event.title);
    const candidates = byKey.get(key) ?? [];
    const same = candidates.find(
      (m) =>
        !m.listing.links.some((l) => l.source === event.source) &&
        m.dates.some((d) => dates.includes(d)) &&
        sameVenue(m.listing.venue, event.venue),
    );
    const link = { source: event.source, name: sources[rank(event)]?.name ?? event.source, url: event.url };
    if (same) {
      // Keep the first listing's Sessions, times and dates: copying another Source's Sessions onto a date range
      // would file a Session under the wrong day
      same.listing.links.push(link);
      same.listing.price ??= event.price;
      same.listing.description ||= event.description;
      same.listing.category ??= event.category;
      same.listing.image ??= event.image;
      continue;
    }
    const kind = kindOf(event);
    const availability = event.soldOutBySession;
    const soldOut = availability
      ? sessions.length > 0 && sessions.every((start) => availability[start])
      : event.soldOut;
    const item: Item = {
      listing: { ...event, soldOut, links: [link] },
      kind,
      marks: kind === "run" || kind === "ongoing" ? marksOf(event, today) : [],
      sessions,
      dates,
    };
    items.push(item);
    byKey.set(key, [...candidates, item]);
  }
  return items;
}

const VENUE_ALIASES = new Map([
  ["baxter theatre centre", "baxter theatre"],
  ["pam golding theatre at the baxter", "baxter theatre"],
  ["kirstenbosch garden", "kirstenbosch"],
  ["kirstenbosch national botanical garden", "kirstenbosch"],
  ["cape town city hall", "city hall"],
  // Webtickets adds the suburb and province without commas
  ["norval foundation steenberg western cape", "norval foundation"],
]);

function venueKey(venue: string | null): string {
  // Preserve room names such as "Artscape, Opera House" while removing trailing address components.
  const parts = (venue ?? "").split(",").map(normaliseTitle);
  const address =
    /^(?:cape town(?: city centre)?|city centre|camps bay|rondebosch|newlands|century city)$|\b(?:street|road|avenue|boulevard|drive|st|rd)\b$/;
  while (parts.length > 1 && address.test(parts.at(-1)!)) parts.pop();
  const name = parts.join(" ").replace(/^the /, "");
  if (
    !name
      .split(" ")
      .some((word) => word && !/^(?:the|at|theatre|theater|centre|center|cape|town|club|hall)$/.test(word))
  )
    return "";
  return VENUE_ALIASES.get(name) ?? name;
}

export function sameVenue(a: string | null, b: string | null): boolean {
  const key = venueKey(a);
  return !!key && key === venueKey(b);
}
