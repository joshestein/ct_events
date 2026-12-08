import { load, type CheerioAPI } from "cheerio/slim";
import { z } from "zod";
import { getJson, getText, request } from "../http.ts";
import { DESCRIPTION_MAX, htmlToText, parsePrice, truncate } from "../text.ts";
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
    const $ = load(await getText(LISTING));
    const events = readCards($);
    if (!$("button.zeitz-grid__load-more").length) return events;

    const nonce = /var zeitzExhibitionsData\s*=\s*\{[^;]*?"nonce"\s*:\s*"([^"]+)"/.exec($("script").text())?.[1];
    const perPage = $('[data-zeitz-grid="exhibitions"]').attr("data-per-page") ?? "";
    if (!nonce || !/^\d+$/.test(perPage)) throw new Error("Zeitz: missing grid pagination settings");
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
      (!event.ongoing && event.firstDate <= toLocalDate(window.to)),
  },
};

export function parseZeitzList(html: string): Event[] {
  return readCards(load(html));
}

function readCards($: CheerioAPI): Event[] {
  const cards = $("article.zeitz-grid__item.zeitz-card");
  if (!cards.length) throw new Error("Zeitz: no cards on listing page");
  return cards.toArray().flatMap((el) => {
    const card = $(el);
    const id = card.attr("data-exhibition-id") ?? card.attr("data-event-id");
    const url = card.find("a.zeitz-card__link").attr("href");
    const title = htmlToText(card.find(".zeitz-card__title"));
    const dates = htmlToText(card.find(".zeitz-card__date"));
    const category = htmlToText(card.find(".zeitz-card__subtitle"));
    if (!id || !/^\d+$/.test(id) || !url || !title || !dates)
      throw new Error(`Zeitz: unreadable card ${id ?? url ?? "?"}`);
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
        image: card.find("img[data-lazy-src]").attr("data-lazy-src") ?? card.find("img[src]").attr("src") ?? null,
      } satisfies Event,
    ];
  });
}

/** "10 am–1 pm" or "8 pm - 2 am", the first time range in the text */
const TIME_RANGE = /(\d{1,2}(?::\d{2})?\s?[ap]\.?m\.?)\s?[–-]\s?(\d{1,2}(?::\d{2})?\s?[ap]\.?m\.?)/i;

/** Each entry tier starts with the participant fee. Later amounts can be for accompanying adults. */
function admissionPrice($: CheerioAPI): Event["price"] {
  const prices = [];
  for (const block of $("p, h1, h2, h3, h4, h5, h6")) {
    const text = htmlToText($(block));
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
  const $ = load(contentHtml);
  const text = htmlToText($.root());
  const range = event.ongoing ? null : TIME_RANGE.exec(text);
  const start = range ? parseClock(range[1]!) : null;
  // One day with a start time is a Session. Over several days, keep the range as text.
  const oneDay = event.firstDate === event.lastDate;
  return {
    description: truncate(text, DESCRIPTION_MAX),
    price: admissionPrice($),
    sessions: oneDay && start ? [new Date(fromLocalDateTime(`${event.firstDate}T${start}:00`)).toISOString()] : [],
    times: range && !(oneDay && start) ? `${range[1]}–${range[2]}` : null,
  };
}
