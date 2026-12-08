import { load } from "cheerio/slim";
import { z } from "zod";
import { getJson, getText } from "../http.ts";
import { DESCRIPTION_MAX, decodeEntities, htmlToText, parsePrice, truncate } from "../text.ts";
import { addDays, fromLocalDateTime, toLocalDate } from "../time.ts";
import type { Event, Source } from "../types.ts";

// WordPress with The Events Calendar. Its REST API lists every production (~10) with dates and a description.
// Price and hall are only on each production's page. The API has no show times: most productions carry the
// plugin's default 08:00 to 17:00, or 00:00.
const API = "https://www.artscape.co.za/wp-json/tribe/events/v1/events";
const VENUE = "Artscape";

const TribeEvent = z.object({
  id: z.number(),
  title: z.string(),
  description: z.string(),
  url: z.string(),
  /** "2026-12-11 19:30:00", SAST */
  start_date: z.string(),
  end_date: z.string(),
  all_day: z.boolean(),
  categories: z.array(z.object({ name: z.string() })),
  image: z.union([z.literal(false), z.object({ url: z.string() })]),
});

const Page = z.object({ events: z.array(TribeEvent), next_rest_url: z.string().optional() });

export type TribeEvent = z.infer<typeof TribeEvent>;
export type ArtscapeDetail = Pick<Event, "venue" | "price">;

export const artscape: Source = {
  id: "artscape",
  name: "Artscape",
  list: async ({ window }) => {
    const events: TribeEvent[] = [];
    // A date-only ends_after means 23:59:59 on that date. Include shows closing today.
    const yesterday = addDays(toLocalDate(window.from), -1);
    let url: string | undefined = `${API}?per_page=50&ends_after=${yesterday}`;
    while (url) {
      const page: z.infer<typeof Page> = Page.parse(await getJson(url));
      events.push(...page.events);
      url = page.next_rest_url;
    }
    return events.map(parseArtscapeEvent);
  },
  detail: {
    fields: ["venue", "price"],
    fetch: async (event) => parseArtscapeDetail(await getText(event.url)),
    // Price can be added late. Read it again while the production is Upcoming.
    refresh: (event, window) => event.firstDate <= toLocalDate(window.to),
  },
};

export function parseArtscapeEvent(e: TribeEvent): Event {
  const [firstDate = "", startTime = ""] = e.start_date.split(" ");
  const [lastDate = "", endTime = ""] = e.end_date.split(" ");
  // The plugin's defaults are not show times
  const timed = !e.all_day && startTime !== "00:00:00" && !(startTime === "08:00:00" && endTime === "17:00:00");
  // A timed show crossing midnight in under 24 hours belongs to the night it starts.
  const overnight = timed && endTime < startTime && lastDate === addDays(firstDate, 1);
  return {
    id: String(e.id),
    source: "artscape",
    title: decodeEntities(e.title).trim(),
    venue: VENUE,
    area: "Foreshore",
    // On a longer run this time is known only for opening night.
    sessions: timed ? [new Date(fromLocalDateTime(e.start_date.replace(" ", "T"))).toISOString()] : [],
    firstDate,
    lastDate: overnight ? firstDate : lastDate,
    times: null,
    ongoing: false,
    price: null,
    soldOut: false,
    description: truncate(htmlToText(e.description), DESCRIPTION_MAX),
    category: e.categories.map((c) => decodeEntities(c.name)).join(", ") || null,
    url: e.url,
    image: e.image ? e.image.url : null,
  };
}

/** `<li class="production-item details-ticket"><h4>Ticket Cost</h4>R220 - R620</li>` and the hall */
export function parseArtscapeDetail(html: string): ArtscapeDetail {
  const $ = load(html);
  const item = (name: string) => {
    const row = $(`.details-${name}`).first();
    row.find("h4").remove();
    return htmlToText(row);
  };
  const hall = item("location");
  const price = item("ticket");
  return {
    // "Opera House" -> "Artscape Opera House"; "Theatre" -> "Artscape Theatre"
    venue: hall ? `${VENUE} ${hall}` : VENUE,
    price: price ? parsePrice(price) : null,
  };
}
