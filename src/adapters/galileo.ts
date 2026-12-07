import { z } from "zod";
import { getJson, getText, HttpError } from "../http.ts";
import { DESCRIPTION_MAX, decodeEntities, htmlToText, truncate } from "../text.ts";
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
  const cards = html.split(/<div class="ue-grid-item" data-link="/).slice(1);
  return cards.map((card) => {
    const field = (re: RegExp) => {
      const text = re.exec(card)?.[1];
      return text ? decodeEntities(text).replace(/\s+/g, " ").trim() : null;
    };
    const url = card.slice(0, card.indexOf('"'));
    const id = field(/data-postid="(\d+)"/);
    const date = field(/<time datetime="([^"]+)"/);
    const title = field(/<h3 class="wcs-class__title titledesktop\s*">([^<]*)</);
    if (!id || !date || !title) throw new Error(`Galileo: unreadable card ${url}`);
    const venue = field(/Venue:\s*<\/span>\s*<span>([^<]*)</);
    // "20h15"
    const start = /Movie Starts:\s*<\/span>\s*<span>(\d{1,2})h(\d{2})</.exec(card);
    const genre = field(/Genre:\s*<\/span>\s*<span>([^<]*)</);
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
