import { load } from "cheerio/slim";
import { z } from "zod";
import { HttpError, getText, postJson } from "../http.ts";
import { DESCRIPTION_MAX, collapseSpace, truncate } from "../text.ts";
import { DAY, addDays, fromLocalDateTime, toLocalDate } from "../time.ts";
import type { Event, Source, TimeWindow } from "../types.ts";

// Howler sells festivals and club nights across several countries. Its search is Algolia; the search-only key is
// public in the home page's config, so it is read each run. The index has no city field, so a hit is kept when
// its venue names Cape Town or the address ends in a distinctive Cape Town locality. The hit's image URL is signed and expires, so the
// image and description come from the event page's Open Graph tags.
const HOME = "https://www.howler.co.za/";
const INDEX = "Event";

const Hit = z.object({
  objectID: z.string(),
  name: z.string(),
  og_url: z.string().nullish(),
  online_streaming: z.boolean().nullish(),
  venue: z.object({ name: z.string().nullish(), address: z.string().nullish() }).nullish(),
  /** "2026-12-11T18:00:00.000+02:00" */
  start_time: z.string().nullish(),
  end_time: z.string().nullish(),
  primary_category_name: z.string().nullish(),
});

const Result = z.object({
  hits: z.array(Hit),
  nbPages: z.number().int().nonnegative(),
  nbHits: z.number().int().nonnegative(),
});
const Config = z.object({ applicationId: z.string(), apiKey: z.string() });

export type HowlerHit = z.infer<typeof Hit>;

export const howler: Source = {
  id: "howler",
  name: "Howler",
  list: async ({ window }) => (await search(window)).flatMap(parseHowlerHit),
  detail: {
    fields: ["description", "image"],
    fetch: async (event) => {
      try {
        return parseHowlerPage(await getText(event.url));
      } catch (error) {
        if (error instanceof HttpError && error.status === 404) return { description: "", image: null };
        throw error;
      }
    },
  },
};

async function search(window: TimeWindow): Promise<HowlerHit[]> {
  const config = parseHowlerConfig(await getText(HOME));
  const seconds = (d: Date) => Math.floor(d.getTime() / 1000);
  const fetchPage = async (page: number) =>
    Result.parse(
      await postJson(
        `https://${config.applicationId}-dsn.algolia.net/1/indexes/${INDEX}/query`,
        {
          page,
          query: "",
          hitsPerPage: 1000,
          numericFilters: [`end_time_stamp>=${seconds(window.from)}`, `start_time_stamp<=${seconds(window.to)}`],
        },
        { "X-Algolia-Application-Id": config.applicationId, "X-Algolia-API-Key": config.apiKey },
      ),
    );
  const { hits, nbPages, nbHits } = await fetchPage(0);
  for (let page = 1; page < nbPages; page++) hits.push(...(await fetchPage(page)).hits);
  if (hits.length < nbHits) throw new Error(`Howler: search returned ${hits.length} of ${nbHits} hits`);
  return hits;
}

/** `"algolia":{"applicationId":"…","apiKey":"…"}` in the home page's inline config */
export function parseHowlerConfig(html: string): z.infer<typeof Config> {
  const json = /"algolia":(\{[^}]*\})/.exec(html)?.[1];
  if (!json) throw new Error("Howler: Algolia config not found on home page");
  return Config.parse(JSON.parse(json));
}

/** [] for an online Event, one outside Cape Town, or a hit without times or a page */
export function parseHowlerHit(hit: HowlerHit): Event[] {
  const venue = collapseSpace(hit.venue?.name ?? "");
  const address = collapseSpace(hit.venue?.address ?? "");
  const locality = /(?:^|,)\s*(brackenfell|de waterkant|v&a waterfront|saxonsea atlantis)(?:[,\s]+\d{4})?\s*$/i.exec(
    address,
  )?.[1];
  if (
    hit.online_streaming ||
    !(
      locality ||
      /\bcape town\b/i.test(venue) ||
      /\bcape town(?: city centre)?(?:[,\s]+\d{4}\.?)?(?:, south africa)?$/i.test(address)
    )
  )
    return [];
  if (!hit.start_time || !hit.end_time || !hit.og_url) return [];
  const start = new Date(hit.start_time);
  const end = new Date(hit.end_time);
  const duration = end.getTime() - start.getTime();
  // Long-running passes and courses have no useful attendance schedule.
  if (!Number.isFinite(duration) || duration < 0 || duration > 14 * DAY) return [];
  const firstDate = toLocalDate(start);
  const nextMorning = fromLocalDateTime(`${addDays(firstDate, 1)}T08:00:00`);
  const lastDate = end.getTime() < Date.parse(nextMorning) ? firstDate : toLocalDate(end);
  return [
    {
      id: hit.objectID,
      source: "howler",
      title: collapseSpace(hit.name),
      venue: venue || null,
      area: locality ?? suburb(address, venue),
      sessions: firstDate === lastDate ? [start.toISOString()] : [],
      firstDate,
      lastDate,
      times: null,
      ongoing: false,
      price: null,
      soldOut: false,
      description: "",
      category: hit.primary_category_name ?? null,
      url: hit.og_url,
      image: null,
    },
  ];
}

/** "37 Victoria Road, Camps Bay, Cape Town, 8005" -> "Camps Bay" */
function suburb(address: string, venue: string): string | null {
  const parts = address.split(",").map((p) => p.trim());
  const city = parts.findIndex((p) => /^cape town$/i.test(p));
  const before = city > 0 ? parts[city - 1] : undefined;
  return before && before.toLowerCase() !== venue.toLowerCase() && !/\d/.test(before) ? before : null;
}

export function parseHowlerPage(html: string): Pick<Event, "description" | "image"> {
  const $ = load(html);
  const meta = (property: string) => $(`meta[property="${property}"]`).attr("content")?.trim() || null;
  return {
    description: truncate(collapseSpace(meta("og:description") ?? ""), DESCRIPTION_MAX),
    image: meta("og:image"),
  };
}
