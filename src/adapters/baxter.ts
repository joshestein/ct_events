import { getText } from "../http.ts";
import { DESCRIPTION_MAX, decodeEntities, htmlToText, truncate } from "../text.ts";
import { toLocalDate } from "../time.ts";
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
  const start = html.indexOf('class="view-content"');
  if (start < 0) throw new Error("Baxter: no event list on page");
  // The page's own node is also an <article>: keep event teasers only
  const articles = html
    .slice(start)
    .split(/<article about="/)
    .filter((a) => a.startsWith("/events/"));
  return articles.map((article) => {
    const path = article.slice(0, article.indexOf('"'));
    const title = /<h3 class="node__title[^"]*">.*?<span[^>]*>(.*?)<\/span>/s.exec(article)?.[1];
    const from = /class="date--start">(.*?)</.exec(article)?.[1];
    const to = /class="date--end">\(Ends (.*?)\)</.exec(article)?.[1];
    if (!title || !from) throw new Error(`Baxter: unreadable list entry ${path}`);
    const image = /<img[^>]*src="([^"]+)"/.exec(article)?.[1];
    const summary = /field--name-body[^>]*>(.*?)<\/div>/s.exec(article)?.[1] ?? "";
    const firstDate = parseDate(from);
    return {
      id: path.replace(/^\/events\//, ""),
      source: "baxter",
      title: decodeEntities(title).trim(),
      venue: VENUE,
      area: "Rondebosch",
      sessions: [],
      firstDate,
      lastDate: to ? parseDate(to) : firstDate,
      times: null,
      ongoing: false,
      price: null,
      soldOut: false,
      description: htmlToText(summary),
      category: null,
      url: new URL(path, BASE).toString(),
      image: image ? new URL(decodeEntities(image), BASE).toString() : null,
    } satisfies Event;
  });
}

export function parseBaxterDetail(html: string): BaxterDetail {
  // One <p> per fact: "Price: R180 - R200", "Time: 20:15", "Saturday Matinee: 15:00", "Duration: 60 mins"
  const facts = [...(innerDiv(html, "field--name-field-info") ?? "").matchAll(/<p\b[^>]*>(.*?)<\/p>/gs)]
    .map(([, p]) => htmlToText(p ?? ""))
    .filter(Boolean);
  const priceFact = facts.find((f) => /^(price|tickets?)\b/i.test(f));
  const times = facts.filter((f) => /\d{1,2}[:h]\d{2}/.test(f) && !/^(price|duration)\b/i.test(f));
  return {
    description: truncate(htmlToText(innerDiv(html, "field--name-body") ?? ""), DESCRIPTION_MAX),
    price: priceFact ? parsePrice(priceFact) : null,
    times: times.length ? times.map((t) => t.replace(/^times?:\s*/i, "")).join(". ") : null,
  };
}

/** "Price: R180 - R200" -> 180 to 200. "Free" -> 0. */
export function parsePrice(text: string): Event["price"] {
  const amounts = [...text.matchAll(/R\s?(\d[\d\s,]*(?:\.\d+)?)/g)].map(([, n]) => Number(n!.replace(/[\s,]/g, "")));
  if (amounts.length) return { min: Math.min(...amounts), max: Math.max(...amounts) };
  return /\bfree\b/i.test(text) ? { min: 0, max: 0 } : null;
}

const MONTHS = [
  "january",
  "february",
  "march",
  "april",
  "may",
  "june",
  "july",
  "august",
  "september",
  "october",
  "november",
  "december",
];

/** "4 December 2026" -> "2026-12-04" */
function parseDate(text: string): string {
  const m = /(\d{1,2})\s+([a-z]+)\s+(\d{4})/i.exec(text);
  const month = m ? MONTHS.indexOf(m[2]!.toLowerCase()) + 1 : 0;
  if (!m || month === 0) throw new Error(`Baxter: unreadable date "${text}"`);
  return `${m[3]}-${String(month).padStart(2, "0")}-${m[1]!.padStart(2, "0")}`;
}

/** Inner HTML of the first <div> whose class contains `className`, with nested divs */
function innerDiv(html: string, className: string): string | null {
  const open = new RegExp(`<div[^>]*class="[^"]*${className}[^"]*"[^>]*>`).exec(html);
  if (!open) return null;
  const start = open.index + open[0].length;
  const tag = /<(\/?)div\b[^>]*>/g;
  tag.lastIndex = start;
  let depth = 1;
  for (let m = tag.exec(html); m; m = tag.exec(html)) {
    depth += m[1] ? -1 : 1;
    if (depth === 0) return html.slice(start, m.index);
  }
  return null;
}
