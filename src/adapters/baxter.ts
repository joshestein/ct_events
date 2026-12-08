import { load } from "cheerio/slim";
import { getText } from "../http.ts";
import { DESCRIPTION_MAX, htmlToText, parsePrice, truncate } from "../text.ts";
import { parseLocalDate, toLocalDate } from "../time.ts";
import type { Event, Source } from "../types.ts";

// Drupal site. The list page has every Upcoming production (~20) with dates and a summary. Times and price are
// free text on each production's page, so the Event has `times` instead of Sessions.
const BASE = "https://baxter.uct.ac.za";
const VENUE = "Baxter Theatre";

export type BaxterDetail = Pick<Event, "description" | "price" | "times">;

export const baxter: Source = {
  id: "baxter",
  name: "Baxter",
  list: async () => parseBaxterList(await getText(`${BASE}/whats-events`)),
  detail: {
    fields: ["description", "price", "times"],
    fetch: async (event) => {
      const detail = parseBaxterDetail(await getText(event.url));
      return { ...detail, description: detail.description || event.description };
    },
    // Price and times can be added or change late. Read them again while the production is Upcoming (a few
    // pages a day).
    refresh: (event, window) => event.firstDate <= toLocalDate(window.to),
  },
};

export function parseBaxterList(html: string): Event[] {
  const $ = load(html);
  const list = $(".view-content");
  if (!list.length) throw new Error("Baxter: no event list on page");
  return list
    .find('article[about^="/events/"]')
    .toArray()
    .map((el) => {
      const article = $(el);
      const path = article.attr("about")!;
      const title = htmlToText(article.find("h3.node__title").first());
      const from = article.find(".date--start").first().text();
      const to = article.find(".date--end").first().text();
      if (!title || !from) throw new Error(`Baxter: unreadable list entry ${path}`);
      const image = article.find("img[src]").first().attr("src");
      const firstDate = parseLocalDate(from);
      return {
        id: path.replace(/^\/events\//, ""),
        source: "baxter",
        title,
        venue: VENUE,
        area: "Rondebosch",
        sessions: [],
        firstDate,
        lastDate: to ? parseLocalDate(to) : firstDate,
        times: null,
        ongoing: false,
        price: null,
        soldOut: false,
        description: htmlToText(article.find(".field--name-body").first()),
        category: null,
        url: new URL(path, BASE).toString(),
        image: image ? new URL(image, BASE).toString() : null,
      } satisfies Event;
    });
}

export function parseBaxterDetail(html: string): BaxterDetail {
  // One <p> per fact: "Price: R180 - R200", "Time: 20:15", "Saturday Matinee: 15:00", "Duration: 60 mins"
  const $ = load(html);
  const facts = $(".field--name-field-info")
    .first()
    .find("p")
    .toArray()
    .map((el) => htmlToText($(el)));
  const priceFact = facts.find((f) => /^(price|tickets?)\b/i.test(f));
  const times = facts.filter((f) => /\d{1,2}[:h]\d{2}/.test(f) && !/^(price|duration)\b/i.test(f));
  return {
    description: truncate(htmlToText($(".field--name-body").first()), DESCRIPTION_MAX),
    price: priceFact ? parsePrice(priceFact) : null,
    times: times.length ? times.map((t) => t.replace(/^times?:\s*/i, "")).join(". ") : null,
  };
}
