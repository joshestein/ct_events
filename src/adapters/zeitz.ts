import { z } from "zod";
import { getJson, getText, request } from "../http.ts";
import { DESCRIPTION_MAX, decodeEntities, htmlToText, parsePrice, truncate } from "../text.ts";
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
const GridPage = z.object({
  success: z.literal(true),
  data: z.object({ html: z.string(), page: z.number().int(), total: z.number().int(), hasMore: z.boolean() }),
});

export type ZeitzDetail = Pick<Event, "description" | "sessions" | "times" | "price">;

export const zeitz: Source = {
  id: "zeitz",
  name: "Zeitz MOCAA",
  list: async () => {
    const html = await getText(LISTING);
    const events = parseZeitzList(html);
    const buttons = html.matchAll(/<button\b[^>]*?\sclass\s*=\s*(["'])(.*?)\1/gis);
    if (!Array.from(buttons).some((button) => button[2]!.split(/\s+/).includes("zeitz-grid__load-more"))) return events;

    const nonce = /var zeitzExhibitionsData\s*=\s*\{[^;]*?"nonce"\s*:\s*"([^"]+)"/.exec(html)?.[1];
    const perPage = /data-zeitz-grid="exhibitions"[^>]*data-per-page="(\d+)"/.exec(html)?.[1];
    if (!nonce || !perPage) throw new Error("Zeitz: missing grid pagination settings");
    for (let page = 2; ; page++) {
      const body = new URLSearchParams({
        action: "zeitz_load_exhibitions",
        period: "current-upcoming",
        type: "exhibition",
        post_type: "exhibition",
        nonce,
        per_page: perPage,
        page: String(page),
      });
      const response = await request(`${BASE}/wp-admin/admin-ajax.php`, {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: body.toString(),
      });
      const { data } = GridPage.parse(await response.json());
      const morePagesExpected = page * Number(perPage) < data.total;
      if (data.page !== page || data.hasMore !== morePagesExpected)
        throw new Error(`Zeitz: inconsistent pagination on page ${page}`);
      events.push(...parseZeitzList(data.html));
      if (!data.hasMore) return events;
    }
  },
  detail: {
    fields: ["description", "sessions", "times", "price"],
    fetch: async (event) => {
      // The card links to /event/<slug>/ or /exhibition/<slug>/; the REST route has the same type name
      const type = new URL(event.url).pathname.split("/")[1];
      const post = Post.parse(await getJson(`${BASE}/wp-json/wp/v2/${type}/${event.id}?_fields=content`));
      return parseZeitzDetail(post.content.rendered, event);
    },
    refresh: (event, window, previous) =>
      event.firstDate !== previous.firstDate ||
      event.lastDate !== previous.lastDate ||
      previous.price === null ||
      (!event.ongoing && event.firstDate <= toLocalDate(window.to)),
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
        image: field(/<img[^>]*\sdata-lazy-src="([^"]+)"/) ?? field(/<img[^>]*\ssrc="([^"]+)"/),
      } satisfies Event,
    ];
  });
}

/** "10 am–1 pm" or "8 pm - 2 am", the first time range in the text */
const TIME_RANGE = /(\d{1,2}(?::\d{2})?\s?[ap]\.?m\.?)\s?[–-]\s?(\d{1,2}(?::\d{2})?\s?[ap]\.?m\.?)/i;

/** Each entry tier starts with the participant fee. Later amounts can be for accompanying adults. */
function admissionPrice(html: string): Event["price"] {
  const prices = [];
  for (const block of html.matchAll(/<(p|h[1-6])\b[^>]*>([\s\S]*?)<\/\1>/gi)) {
    const text = htmlToText(block[2]!);
    const fee =
      /^(?:entry for\b[^.!?]*?|contribution|admission|ticket price)\s*:?\s*\b((?:ZAR|R)\s*\d[\d,]*(?:\.\d+)?|free\b)/i.exec(
        text,
      )?.[1];
    if (fee) {
      const price = parsePrice(fee.toUpperCase());
      if (price) prices.push(price.min);
    }
  }
  return prices.length ? { min: Math.min(...prices), max: Math.max(...prices) } : null;
}

export function parseZeitzDetail(contentHtml: string, event: Event): ZeitzDetail {
  const text = htmlToText(contentHtml);
  const range = event.ongoing ? null : TIME_RANGE.exec(text);
  const start = range ? parseClock(range[1]!) : null;
  // One day with a start time is a Session. Over several days, keep the range as text.
  const oneDay = event.firstDate === event.lastDate;
  return {
    description: truncate(text, DESCRIPTION_MAX),
    price: admissionPrice(contentHtml),
    sessions: oneDay && start ? [new Date(fromLocalDateTime(`${event.firstDate}T${start}:00`)).toISOString()] : [],
    times: range && !(oneDay && start) ? `${range[1]}–${range[2]}` : null,
  };
}
