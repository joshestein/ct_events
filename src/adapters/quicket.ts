import { z } from "zod";
import { DESCRIPTION_MAX, htmlToText, truncate } from "../text.ts";
import { DAY, toLocalDate } from "../time.ts";
import type { Event, Source } from "../types.ts";

const optionalText = z.string().nullish();
const RecordId = z.number().int().positive();
const Location = z.object({ levelOne: optionalText, levelTwo: optionalText, levelThree: optionalText });
const QuicketEvent = z.object({
  id: RecordId,
  name: z.string().trim().min(1),
  url: z.httpUrl(),
  description: optionalText,
  imageUrl: optionalText,
  startDate: optionalText,
  endDate: optionalText,
  locality: Location.nullable(),
  venue: z.object({ name: optionalText, addressLine1: optionalText, addressLine2: optionalText }).nullish(),
  categories: z.array(z.object({ name: z.string() })).nullish(),
  schedules: z.array(z.object({ startDate: z.string() })).nullable(),
});
const Page = z.object({
  results: z.array(z.object({ id: RecordId, locality: Location.nullable() }).passthrough()),
  pages: z.number().int().nonnegative(),
  records: z.number().int().nonnegative(),
  statusCode: z.number().optional(),
});

const inCapeTown = (locality: z.infer<typeof Location> | null) =>
  locality !== null && Object.values(locality).some((value) => value?.trim().toLowerCase() === "cape town");

// Interpret offsetless timestamps on Cape Town listings as local wall time.
function timestamp(value: string) {
  if (!/^\d{4}-\d\d-\d\d(?:T\d\d:\d\d(?::\d\d(?:\.\d+)?)?(?:Z|[+-]\d\d:\d\d)?)?$/i.test(value))
    throw new Error("Invalid Quicket date");
  const dateOnly = value.length === 10;
  const local = dateOnly ? value + "T00:00:00" : value;
  const iso = new Date(/(?:Z|[+-]\d\d:\d\d)$/i.test(local) ? local : local + "+02:00").toISOString();
  return { date: toLocalDate(iso), instant: dateOnly ? null : iso };
}

export function parseQuicketEvent(input: unknown): Event | null {
  const e = QuicketEvent.parse(input);
  if (!inCapeTown(e.locality) || !e.startDate || !e.endDate) return null;
  const start = timestamp(e.startDate);
  const end = timestamp(e.endDate);
  if (start.date > end.date) throw new Error(`Quicket event ${e.id} ends before it starts`);
  const name = e.venue?.name?.trim();
  const address = [e.venue?.addressLine1, e.venue?.addressLine2].filter(Boolean).join(", ");
  const tba =
    !name ||
    name.toLowerCase() === "cape town" ||
    /^(?:(?:venue|location)\s*[:–-]?\s*)?(?:tba|tbc|to be (?:announced|confirmed|advised|determined))$/i.test(name);
  const description = htmlToText(e.description ?? "");
  if (/\bonline\b|\bvirtual\b|\bzoom\b|\bwebinar\b/i.test([name, address].join(" "))) return null;
  const hasAddress = address.split(",").some((part) => {
    const value = part.trim();
    return value && !/^(cape town|western cape|south africa|tba|tbc|venue tba|\d{4})$/i.test(value);
  });
  if (tba && !hasAddress && !/\bin[- ]person\b|\bphysical event\b/i.test(description)) return null;

  const sessions = (e.schedules ?? []).map((s) => timestamp(s.startDate).instant);
  // Without a schedule, an event shorter than a day has one session at its start. It may end after midnight.
  // A midnight event-level timestamp may be a date placeholder. An explicit schedule can confirm midnight.
  const oneSession =
    !sessions.length &&
    start.instant !== null &&
    !start.instant.includes("T22:00:00.000Z") &&
    (end.instant ? Date.parse(end.instant) - Date.parse(start.instant) < DAY : start.date === end.date);
  if (oneSession) sessions.push(start.instant);
  const parts = address.split(",").map((s) => s.trim());
  const postcode = parts.findIndex((s) => /^\d{4}$/.test(s));
  const suburb = parts[postcode - 1];
  return {
    id: String(e.id),
    source: "quicket",
    title: e.name,
    venue: tba ? null : name,
    area: suburb && !/\d|^Cape Town$/i.test(suburb) ? suburb : null,
    sessions: [...new Set(sessions.filter((s) => s !== null))].sort(),
    firstDate: start.date,
    // An overnight event belongs to the night it starts
    lastDate: oneSession ? start.date : end.date,
    times: null,
    ongoing: false,
    price: null,
    soldOut: false,
    description: truncate(description, DESCRIPTION_MAX),
    category: e.categories?.map((c) => c.name).join(", ") || null,
    url: e.url,
    image: e.imageUrl?.startsWith("//") ? "https:" + e.imageUrl : e.imageUrl || null,
  };
}

export const quicket: Source = {
  id: "quicket",
  name: "Quicket",
  async list() {
    const key = process.env.QUICKET_API_KEY?.trim();
    if (!key) throw new Error("Missing QUICKET_API_KEY");
    const events: Event[] = [];
    const ids = new Set<number>();
    let pages = 1;
    let records = 0;
    for (let page = 1; page <= pages; page++) {
      const url = new URL("https://api.quicket.co.za/api/events");
      url.search = new URLSearchParams({ api_key: key, page: String(page), pageSize: "100" }).toString();
      // Never include the URL, response body or fetch cause in logs: the URL contains the key.
      let data: unknown;
      try {
        const response = await fetch(url, { redirect: "error", signal: AbortSignal.timeout(30_000) });
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        data = await response.json();
      } catch (err) {
        const status =
          err instanceof Error && /^HTTP \d{3}$/.test(err.message) ? err.message : "request or JSON failed";
        throw new Error(`Quicket page ${page}: ${status}`);
      }
      const result = Page.parse(data);
      if (result.statusCode !== undefined && result.statusCode >= 400) throw new Error(`Quicket page ${page} failed`);
      if (page > 1 && (pages !== result.pages || records !== result.records))
        throw new Error("Quicket page totals changed");
      pages = result.pages;
      records = result.records;
      for (const raw of result.results) {
        if (ids.has(raw.id)) throw new Error(`Duplicate Quicket event ${raw.id} during pagination`);
        ids.add(raw.id);
        if (!inCapeTown(raw.locality)) continue;
        const event = parseQuicketEvent(raw);
        if (event) events.push(event);
      }
    }
    if (ids.size !== records) throw new Error(`Incomplete Quicket listing: received ${ids.size} of ${records}`);
    return events;
  },
};
