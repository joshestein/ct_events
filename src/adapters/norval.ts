import { load } from "cheerio/slim";
import { getText } from "../http.ts";
import { DESCRIPTION_MAX, htmlToText, truncate } from "../text.ts";
import { checkedLocalDate, daysBetween, fromLocalDateTime } from "../time.ts";
import type { Event, Source } from "../types.ts";
import { listTribeEvents, parseTribeEvent, type TribeEvent } from "./tribe.ts";

// Norval Foundation, Steenberg. Talks, walkabouts and activities are in The Events Calendar (see tribe.ts), with
// real times and prices. Exhibitions are not: they are cards on /exhibitions/ with a date range.
const BASE = "https://www.norvalfoundation.org";
const PLACE = { source: "norval", venue: "Norval Foundation", area: "Steenberg" } as const;

export const norval: Source = {
  id: "norval",
  name: "Norval Foundation",
  list: async ({ window }) => [
    ...(await listTribeEvents(`${BASE}/wp-json/tribe/events/v1/events`, window)).flatMap(parseCalendarEntry),
    ...parseNorvalExhibitions(await getText(`${BASE}/exhibitions/`)),
  ],
};

const hosts = new Map([
  ["/exhibitions/interior-weather/", { venue: "Mount Nelson", area: "Gardens" }],
  ["/exhibitions/cape-grace-x-norval-foundation/", { venue: "Cape Grace", area: "V&A Waterfront" }],
]);

function parseCalendarEntry(raw: TribeEvent): Event[] {
  const event = parseTribeEvent(raw, PLACE);
  if (/^Galileo Open Air Cinema/i.test(event.title)) {
    const $ = load(raw.description);
    const heading = htmlToText($("h3").first());
    const film = /^(.+?)\s*\|\s*Royale Experience$/i.exec(heading);
    if (film) event.title = `${film[1]} – Royale`;
    const movieStart = /Movie Starts:\s*([01]\d|2[0-3]):([0-5]\d)\b/i.exec(htmlToText($.root()));
    if (movieStart) {
      const start = fromLocalDateTime(`${event.firstDate}T${movieStart[1]}:${movieStart[2]}:00`);
      event.sessions = [new Date(start).toISOString()];
    }
  }
  if (event.title !== "Holiday Art Club" || event.firstDate === event.lastDate) return [event];

  const $ = load(raw.description);
  const workshops = $("strong")
    .toArray()
    .flatMap((el) => {
      const heading = htmlToText($(el));
      if (!heading.includes("|")) return [];
      const [label, title] = heading.split(/\s*\|\s*/, 2);
      const day = [event.firstDate, event.lastDate]
        .map((bound) => checkedLocalDate(`${label} ${bound.slice(0, 4)}`))
        .find((date) => date && date >= event.firstDate && date <= event.lastDate);
      if (!day || !title) throw new Error(`Norval: unreadable workshop ${heading}`);
      return [
        {
          ...event,
          id: `${event.id}/${day}`,
          title: `${event.title}: ${title}`,
          description: truncate(htmlToText($(el).closest("p").next("p")), DESCRIPTION_MAX),
          firstDate: day,
          lastDate: day,
          sessions: day === event.firstDate ? event.sessions : [],
        },
      ];
    });
  if (!workshops.length) throw new Error("Norval: missing Holiday Art Club programme");
  return workshops;
}

/** "Currently On" cards: date range, title, artist, summary. A featured slider repeats some without a title. */
export function parseNorvalExhibitions(html: string): Event[] {
  const $ = load(html);
  const seen = new Set<string>();
  const events = $(".jet-listing-grid__item")
    .toArray()
    .flatMap((el) => {
      const card = $(el);
      const title = card.find("h5").first().text().trim();
      if (!title) return []; // Featured slider copy
      const href = card
        .find("a.elementor-button[href], a.jet-engine-listing-overlay-link[href], a[href*='/exhibitions/']")
        .first()
        .attr("href");
      if (!href?.trim()) throw new Error(`Norval: missing exhibition link for ${title}`);
      const url = new URL(href, `${BASE}/exhibitions/`);
      if (seen.has(url.href)) return [];
      seen.add(url.href);
      const dates = htmlToText(card.find(".elementor-shortcode").first());
      const range = /^(\d{1,2} [a-z]+)(?: (\d{4}))?\s*[-–—]\s*(\d{1,2} [a-z]+) (\d{4})$/i.exec(dates);
      const lastDate = range && checkedLocalDate(`${range[3]} ${range[4]}`);
      let firstDate = range && checkedLocalDate(`${range[1]} ${range[2] ?? range[4]}`);
      if (range && !range[2] && firstDate && lastDate && firstDate > lastDate)
        firstDate = checkedLocalDate(`${range[1]} ${Number(range[4]) - 1}`);
      if (!firstDate || !lastDate || firstDate > lastDate)
        throw new Error(`Norval: unreadable dates for ${title}: ${dates}`);
      const artist = htmlToText(card.find(".fs-text-medium .jet-listing-dynamic-field__content"));
      const summary = htmlToText(card.find(".truncate-3-multiline .jet-listing-dynamic-field__content"));
      // `src` is a lazy-load placeholder
      const image = card.find("img").first().attr("data-lazy-src");
      return [
        {
          id: url.pathname,
          ...PLACE,
          ...hosts.get(url.pathname.replace(/\/?$/, "/")),
          title: artist ? `${title}: ${artist}` : title,
          sessions: [],
          firstDate,
          lastDate,
          times: null,
          ongoing: daysBetween(firstDate, lastDate) > 7,
          price: null,
          soldOut: false,
          description: truncate(summary, DESCRIPTION_MAX),
          category: "Exhibition",
          url: url.href,
          image: image ?? null,
        } satisfies Event,
      ];
    });
  if (events.length === 0) throw new Error("Norval: no exhibition cards");
  return events;
}
