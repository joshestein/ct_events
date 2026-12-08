import { load } from "cheerio/slim";
import { z } from "zod";
import { getJson, getText, HttpError } from "../http.ts";
import { DESCRIPTION_MAX, htmlToText, truncate } from "../text.ts";
import { fromLocalDateTime, parseLocalDate, toLocalDate } from "../time.ts";
import type { Event, Source } from "../types.ts";

// Open-air cinema. Each `movie` post is one screening: one film, one Venue, one night. The /movies/ listing shows
// 10 screenings a page in date order, with the date, Venue and start time. The description is in the post, read
// through the WordPress REST API.
const BASE = "https://thegalileo.co.za";
/** Pages are in date order, so a few are enough. A guard, not a limit we expect to reach. */
const MAX_PAGES = 15;

const Post = z.object({ content: z.object({ rendered: z.string() }) });

export const galileo: Source = {
  id: "galileo",
  name: "Galileo",
  list: async ({ window }) => {
    const last = toLocalDate(window.to);
    const events: Event[] = [];
    const seen = new Set<string>();
    for (let page = 1; page <= MAX_PAGES; page++) {
      let html: string;
      try {
        html = await getText(page === 1 ? `${BASE}/movies/` : `${BASE}/movies/page/${page}/`);
      } catch (error) {
        if (page > 1 && error instanceof HttpError && error.status === 404) break;
        throw error;
      }
      const found = parseGalileoPage(html);
      for (const screening of found) {
        if (seen.has(screening.id)) continue;
        seen.add(screening.id);
        events.push(screening);
      }
      // Stop at the last page, or once the screenings pass the window
      if (found.length < 10 || found.at(-1)!.firstDate > last) break;
    }
    return events;
  },
  detail: {
    fields: ["description"],
    fetch: async (event) => {
      const post = Post.parse(await getJson(`${BASE}/wp-json/wp/v2/movie/${event.id}?_fields=content`));
      return { description: truncate(htmlToText(post.content.rendered), DESCRIPTION_MAX) };
    },
  },
};

export function parseGalileoPage(html: string): Event[] {
  const $ = load(html);
  return $(".ue-grid-item[data-link]")
    .toArray()
    .map((el) => {
      const card = $(el);
      const url = card.attr("data-link")!;
      const id = card.attr("data-postid");
      const date = card.find("time[datetime]").attr("datetime");
      const title = htmlToText(card.find("h3.wcs-class__title.titledesktop").first());
      if (!id || !/^\d+$/.test(id) || !date || !title) throw new Error(`Galileo: unreadable card ${url}`);
      const facts = new Map<string, string>();
      for (const label of card.find(".wcs-addons--pipe")) {
        facts.set($(label).text().trim(), htmlToText($(label).next("span")));
      }
      const venue = facts.get("Venue:") || null;
      const start = /^(\d{1,2})h(\d{2})$/.exec(facts.get("Movie Starts:") ?? "");
      const genre = facts.get("Genre:");
      const day = parseLocalDate(date);
      return {
        id,
        source: "galileo",
        title,
        venue,
        area: null,
        sessions: start
          ? [new Date(fromLocalDateTime(`${day}T${start[1]!.padStart(2, "0")}:${start[2]}:00`)).toISOString()]
          : [],
        firstDate: day,
        lastDate: day,
        times: null,
        ongoing: false,
        price: null,
        soldOut: false,
        description: "",
        category: genre ? `Open-air film: ${genre}` : "Open-air film",
        url,
        image: null,
      } satisfies Event;
    });
}
