import { z } from "zod";
import { getJson, getText } from "../http.ts";
import { DESCRIPTION_MAX, decodeEntities, htmlToText, truncate } from "../text.ts";
import { daysBetween, fromLocalDateTime, parseClock, parseLocalDate, toLocalDate } from "../time.ts";
import type { Event, Source } from "../types.ts";

// WordPress. The "Current + Upcoming" page lists each exhibition and event as a card with a date range. Times
// are free text in each post's content, read through the WordPress REST API.
const BASE = "https://zeitzmocaa.museum";
const LISTING = `${BASE}/exhibitions-and-events/`;
const VENUE = "Zeitz MOCAA";
/** A run longer than this is an exhibition or atelier: Ongoing, not a set of Sessions */
const ONGOING_AFTER_DAYS = 7;

const Post = z.object({ content: z.object({ rendered: z.string() }) });

export type ZeitzDetail = Pick<Event, "description" | "sessions" | "times">;

export const zeitz: Source = {
  id: "zeitz",
  name: "Zeitz MOCAA",
  list: async () => parseZeitzList(await getText(LISTING)),
  detail: {
    fields: ["description", "sessions", "times"],
    fetch: async (event) => {
      // The card links to /event/<slug>/ or /exhibition/<slug>/; the REST route has the same type name
      const type = new URL(event.url).pathname.split("/")[1];
      const post = Post.parse(await getJson(`${BASE}/wp-json/wp/v2/${type}/${event.id}?_fields=content`));
      return parseZeitzDetail(post.content.rendered, event);
    },
    // Times can change before an event. An exhibition's text does not matter once it is open.
    refresh: (event, window) => !event.ongoing && event.firstDate <= toLocalDate(window.to),
  },
};

export function parseZeitzList(html: string): Event[] {
  const cards = html.split(/<article class="zeitz-grid__item zeitz-card"/).slice(1);
  if (cards.length === 0) throw new Error("Zeitz: no cards on listing page");
  return cards.flatMap((card) => {
    const field = (re: RegExp) => {
      const text = re.exec(card)?.[1];
      return text ? decodeEntities(text).replace(/\s+/g, " ").trim() : null;
    };
    const id = field(/data-[a-z]+-id="(\d+)"/);
    const url = field(/<a href="([^"]+)" class="zeitz-card__link"/);
    const title = field(/class="zeitz-card__title[^"]*">([^<]*)</);
    const dates = field(/class="zeitz-card__date">([^<]*)</);
    const category = field(/class="zeitz-card__subtitle">([^<]*)</);
    if (!id || !url || !title || !dates) throw new Error(`Zeitz: unreadable card ${id ?? url ?? "?"}`);
    // An online publication is not an in-person Event
    if (category && /\bonline\b/i.test(category)) return [];

    const [from = "", to = from] = dates.split(/\s+[–-]\s+/);
    const firstDate = parseLocalDate(from);
    const lastDate = parseLocalDate(to);
    return [
      {
        id,
        source: "zeitz",
        title,
        venue: VENUE,
        area: "V&A Waterfront",
        sessions: [],
        firstDate,
        lastDate,
        times: null,
        ongoing: daysBetween(firstDate, lastDate) > ONGOING_AFTER_DAYS,
        price: null,
        soldOut: false,
        description: "",
        category: category ? category[0] + category.slice(1).toLowerCase() : null,
        url,
        image: field(/<img[^>]*src="([^"]+)"[^>]*class="zeitz-card__image"/),
      } satisfies Event,
    ];
  });
}

/** "10 am–1 pm" or "8 pm - 2 am", the first time range in the text */
const TIME_RANGE = /(\d{1,2}(?::\d{2})?\s?[ap]\.?m\.?)\s?[–-]\s?(\d{1,2}(?::\d{2})?\s?[ap]\.?m\.?)/i;

export function parseZeitzDetail(contentHtml: string, event: Event): ZeitzDetail {
  const text = htmlToText(contentHtml);
  const range = event.ongoing ? null : TIME_RANGE.exec(text);
  const start = range ? parseClock(range[1]!) : null;
  // One day with a start time is a Session. Over several days, keep the range as text.
  const oneDay = event.firstDate === event.lastDate;
  return {
    description: truncate(text, DESCRIPTION_MAX),
    sessions: oneDay && start ? [new Date(fromLocalDateTime(`${event.firstDate}T${start}:00`)).toISOString()] : [],
    times: range && !(oneDay && start) ? `${range[1]}–${range[2]}` : null,
  };
}
