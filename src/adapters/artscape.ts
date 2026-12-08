import { load } from "cheerio/slim";
import { getText } from "../http.ts";
import { htmlToText, parsePrice } from "../text.ts";
import { toLocalDate } from "../time.ts";
import type { Event, Source } from "../types.ts";
import { listTribeEvents, parseTribeEvent, type TribeEvent } from "./tribe.ts";

export type { TribeEvent };

// WordPress with The Events Calendar (see tribe.ts). It lists every production (~10) with dates and a
// description. Price and hall are only on each production's page. Most productions carry the plugin's default
// times, not show times.
const API = "https://www.artscape.co.za/wp-json/tribe/events/v1/events";
const VENUE = "Artscape";

export type ArtscapeDetail = Pick<Event, "venue" | "price">;

export const artscape: Source = {
  id: "artscape",
  name: "Artscape",
  list: async ({ window }) => (await listTribeEvents(API, window)).map(parseArtscapeEvent),
  detail: {
    fields: ["venue", "price"],
    fetch: async (event) => {
      const detail = parseArtscapeDetail(await getText(event.url));
      return { ...detail, price: detail.price ?? event.price };
    },
    // Price can be added late. Read it again while the production is Upcoming.
    refresh: (event, window) => event.firstDate <= toLocalDate(window.to),
  },
};

export const parseArtscapeEvent = (e: TribeEvent): Event =>
  parseTribeEvent(e, { source: "artscape", venue: VENUE, area: "Foreshore" });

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
