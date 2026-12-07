import { setTimeout as sleep } from "node:timers/promises";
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
  locality: Location.nullish(),
  venue: z.object({ name: optionalText, addressLine1: optionalText, addressLine2: optionalText }).nullish(),
  categories: z.array(z.object({ name: z.string() })).nullish(),
  schedules: z.array(z.object({ startDate: z.string() })).nullish(),
});
const Listed = QuicketEvent.pick({ id: true, locality: true });
const Page = z.object({
  results: z.array(z.unknown()),
  pages: z.number().int().nonnegative(),
  records: z.number().int().nonnegative(),
  statusCode: z.number().optional(),
});

const inCapeTown = (locality: z.infer<typeof Location> | null | undefined) =>
  !!locality && Object.values(locality).some((value) => value?.trim().toLowerCase() === "cape town");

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

/** Waits before each retry of a failed page. Tests shorten it. */
export const retryDelaysMs = [2_000, 10_000];
/** All pages, retries included, must arrive in this time. The service stops the job after 15 minutes. */
const FETCH_BUDGET_MS = 10 * 60_000;

// Raw fetch, not http.ts request(): an HttpError message contains the URL, and this URL contains the key.
// Never include the URL, response body or fetch cause in errors.
async function fetchPage(key: string, page: number, deadline: number) {
  const url = new URL("https://api.quicket.co.za/api/events");
  url.search = new URLSearchParams({ api_key: key, page: String(page), pageSize: "100" }).toString();
  for (let attempt = 0; ; attempt++) {
    let json: unknown;
    let failure = "request or JSON failed";
    let retry = true;
    try {
      const response = await fetch(url, { redirect: "error", signal: AbortSignal.timeout(30_000) });
      if (response.ok) json = await response.json();
      else {
        failure = `HTTP ${response.status}`;
        retry = response.status === 429 || response.status >= 500;
      }
    } catch {
      // A network error, a timeout or a body that is not JSON: retry
    }
    if (json !== undefined) {
      const result = Page.safeParse(json);
      if (!result.success) throw new Error(`Quicket page ${page}: unexpected response shape`);
      return result.data;
    }
    const delay = retryDelaysMs[attempt];
    if (!retry || delay === undefined || Date.now() + delay > deadline)
      throw new Error(`Quicket page ${page}: ${failure}`);
    await sleep(delay);
  }
}

/** Most Cape Town records that may fail to parse before the whole refresh fails */
const maxSkipped = (capeTown: number) => Math.max(5, capeTown * 0.05);
/** Most records that may be missing at the end, from events that move between pages during the fetch */
const maxMissing = (records: number) => Math.max(10, records * 0.02);

export const quicket: Source = {
  id: "quicket",
  name: "Quicket",
  async list() {
    const key = process.env.QUICKET_API_KEY?.trim();
    if (!key) throw new Error("Missing QUICKET_API_KEY");
    const events: Event[] = [];
    const ids = new Set<number>();
    let capeTown = 0;
    let skipped = 0;
    let pages = 1;
    let records = 0;
    const deadline = Date.now() + FETCH_BUDGET_MS;
    // The list is live. An event added or removed during the fetch moves others to the next or previous page,
    // so a page can repeat an event or miss one. Totals can change. Accept small changes.
    for (let page = 1; page <= pages; page++) {
      if (Date.now() > deadline) throw new Error(`Quicket: no time left for page ${page} of ${pages}`);
      const result = await fetchPage(key, page, deadline);
      if (result.statusCode !== undefined && result.statusCode >= 400) throw new Error(`Quicket page ${page} failed`);
      pages = result.pages;
      records = result.records;
      for (const raw of result.results) {
        const listed = Listed.safeParse(raw);
        if (!listed.success) {
          skipped++;
          console.warn(`Quicket: skipped a record without a valid id or locality on page ${page}`);
          continue;
        }
        const { id, locality } = listed.data;
        if (ids.has(id)) continue;
        ids.add(id);
        if (!inCapeTown(locality)) continue;
        capeTown++;
        try {
          const event = parseQuicketEvent(raw);
          if (event) events.push(event);
        } catch (err) {
          skipped++;
          const reason =
            err instanceof z.ZodError ? z.prettifyError(err) : err instanceof Error ? err.message : String(err);
          console.warn(`Quicket: skipped event ${id}: ${reason}`);
        }
      }
    }
    if (skipped > maxSkipped(capeTown))
      throw new Error(`Quicket: ${skipped} records failed to parse, of ${capeTown} in Cape Town`);
    if (records - ids.size > maxMissing(records))
      throw new Error(`Incomplete Quicket listing: received ${ids.size} of ${records}`);
    return events;
  },
};
