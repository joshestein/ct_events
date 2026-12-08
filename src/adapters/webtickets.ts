import { load, type CheerioAPI } from "cheerio/slim";
import { getText, mapLimit, postJson } from "../http.ts";
import { DESCRIPTION_MAX, collapseSpace, parsePrice, truncate } from "../text.ts";
import { checkedLocalDate, fromLocalDateTime, toLocalDate } from "../time.ts";
import type { Event, Source, TimeWindow } from "../types.ts";

const BASE = "https://www.webtickets.co.za/v2/";
const LISTING = `${BASE}category.aspx?itemid=0&city=western-cape&when=anytime&per=48`;
const MAX_PAGES = 20;

/**
 * The province filter reaches Oudtshoorn and George. Keep a card whose Venue names Cape Town, a Cape Town
 * suburb, or a known Cape Town Venue. See README "Rules".
 */
const CAPE_TOWN =
  /\b(?:cape town|labia|kirstenbosch|baxter|artscape|theatre on the bay|norval|steenberg|table view|athlone|somerset west|rondebosch|woodstock|observatory|sea point|green point|muizenberg|constantia|claremont|newlands|durbanville|bellville|v&a waterfront|kalk bay|fish hoek|simon['’]?s town|strandfontein|hout bay|noordhoek|kommetjie|milnerton|bloubergstrand|khayelitsha|langa|gugulethu|mitchells plain|camps bay|grandwest|guga s['’]thebe|masque|kenilworth|wynberg|parow|pinelands|tokai|strand|gordon['’]?s bay)\b/i;

export const webtickets: Source = {
  id: "webtickets",
  name: "Webtickets",
  list: async ({ window }) => {
    const cards = [];
    let total = 1;
    for (let page = 1; page <= total; page++) {
      const $ = load(await getText(page === 1 ? LISTING : `${LISTING}&page=${page}`));
      const pager = /Page (\d+) of (\d+)/.exec(collapseSpace($("#spanPageOf").text()));
      const pages = Number(pager?.[2]);
      if (Number(pager?.[1]) !== page || pages < page || pages > MAX_PAGES || (page > 1 && pages !== total)) {
        throw new Error(`Webtickets: unexpected pagination on page ${page}: ${pager?.[0] ?? "missing page count"}`);
      }
      total = pages;
      cards.push(...parseCards($));
    }
    const today = toLocalDate(window.from);
    return mapLimit(cards, 4, async ({ event, fromStart }) => {
      if (!fromStart || event.firstDate > today) return event;
      // One failed booking request must not lose the whole Source: keep the listing's start
      try {
        return await readBookingTimes(event, window);
      } catch (err) {
        console.warn(`Webtickets: kept the listing start for event ${event.id}: ${err}`);
        return event;
      }
    });
  },
  detail: {
    fields: ["description", "category"],
    fetch: async (event) =>
      event.description || event.category
        ? { description: event.description, category: event.category }
        : parseWebticketsEvent(await getText(event.url)),
  },
};

export function parseWebticketsPage(html: string): Event[] {
  return parseCards(load(html)).map(({ event }) => event);
}

const CLOCK = /^(?:[01]\d|2[0-3]):[0-5]\d$/;

function schedule(text: string) {
  // Both "4 December 2026 – 2 January 2027" and "8 - 19 December 2026" occur in the listing.
  const range = /^(.+) [–-] (\d{1,2} (.+))$/.exec(text);
  if (range) {
    const [, start, end, monthAndYear] = range;
    const firstDate = checkedLocalDate(/^\d{1,2}$/.test(start!) ? `${start} ${monthAndYear}` : start!);
    const lastDate = checkedLocalDate(end!);
    if (!firstDate || !lastDate || firstDate > lastDate) return null;
    return { firstDate, lastDate, sessions: [], fromStart: false };
  }
  const [, from, date, time] = /^(From )?(.+?)(?: (\d{2}:\d{2}))?$/i.exec(text) ?? [];
  if (!date || (from && !time) || (time && !CLOCK.test(time))) return null;
  const day = checkedLocalDate(date);
  if (!day) return null;
  return { firstDate: day, lastDate: day, sessions: time ? [sessionStart(day, time)] : [], fromStart: !!from };
}

function sessionStart(day: string, time: string) {
  return new Date(fromLocalDateTime(`${day}T${time}:00`)).toISOString();
}

function parseCards($: CheerioAPI): { event: Event; fromStart: boolean }[] {
  const cards = [];
  for (const element of $(".product-card")) {
    const card = $(element);
    const titleLink = card.find(".product-card-title a").first();
    const href = titleLink.attr("href") ?? "";
    const id = /event\.aspx\?itemid=(\d+)/i.exec(href)?.[1];
    const title = collapseSpace(titleLink.text());
    const field = (selector: string) => collapseSpace(card.find(selector).first().text());
    const venue = field(".product-card-venue li");
    const when = schedule(field(".product-card-meta"));
    if (!id || !title || !CAPE_TOWN.test(venue) || !when) continue;
    const { fromStart, ...dates } = when;
    const image = card.find("img[src]").first().attr("src");
    const event: Event = {
      id,
      source: "webtickets",
      title,
      venue,
      area: null,
      ...dates,
      times: null,
      ongoing: false,
      price: parsePrice(field(".product-card-price")),
      soldOut: false,
      description: "",
      category: null,
      url: `${BASE}event.aspx?itemid=${id}`,
      image: image ? encodeURI(image) : null,
    };
    cards.push({ event, fromStart });
  }
  return cards;
}

/** The listing keeps the first start of the day even after it passes. Read the booking calendar for
 * today's sessions and the next published day in the window. Each day's times cost one request. */
async function readBookingTimes(event: Event, window: TimeWindow): Promise<Event> {
  const $ = load(await getText(event.url));
  const today = toLocalDate(window.from);
  const until = toLocalDate(window.to);
  const sessions = new Set(event.sessions);
  const hasCategories = /var\s+hascategories\s*=\s*['"]true['"]/i.test($("script").text());
  // Sort by day: "the next day" must not depend on the order of the calendar's HTML
  const slots = $("[onclick]")
    .toArray()
    .flatMap((element) => {
      const handler = $(element).attr("onclick") ?? "";
      const match = /^\s*setPerformance\(\s*(\d+)\s*,\s*(\d+)\s*,\s*['"](\d{1,2}-[A-Za-z]{3}-\d{4})['"]\s*\)/i.exec(
        handler,
      );
      if (!match || match[1] !== event.id) return [];
      const date = match[3]!;
      const day = checkedLocalDate(date.replaceAll("-", " "));
      return day && day >= today && day <= until ? [{ category: match[2]!, date, day }] : [];
    })
    .sort((a, b) => a.day.localeCompare(b.day));
  const nextDay = slots.find(({ day }) => day > today)?.day;
  for (const { category, date, day } of slots) {
    if (day !== today && day !== nextDay) continue;
    const times = await performanceTimes(event.id, category, date, hasCategories);
    for (const time of times) sessions.add(sessionStart(day, time));
  }
  const starts = [...sessions].sort();
  return { ...event, ...eventDetails($), sessions: starts, lastDate: toLocalDate(starts.at(-1)!) };
}

async function performanceTimes(id: string, category: string, date: string, hasCategories: boolean): Promise<string[]> {
  const result = await postJson(`${BASE}Ajax.aspx/displayPerformances`, {
    eventid: Number(id),
    eventcategoryid: Number(category),
    date,
    hascategories: String(hasCategories),
    ispos: "false",
  });
  if (!result || typeof result !== "object" || !("d" in result) || typeof result.d !== "string") {
    throw new Error(`Webtickets: invalid performance response for ${id} on ${date}`);
  }
  const $ = load(result.d);
  return $(".ec-time")
    .toArray()
    .map((el) => collapseSpace($(el).text()))
    .filter((time) => CLOCK.test(time));
}

export function parseWebticketsEvent(html: string) {
  return eventDetails(load(html));
}

function eventDetails($: CheerioAPI): Pick<Event, "description" | "category"> {
  const description = $("#EventPanel_event_description");
  description.find("script, style").remove();
  description.find("br").replaceWith(" ");
  description.find("p, div, li, ul, ol, h1, h2, h3, h4, h5, h6").before(" ").after(" ");
  const categories = $(".event-category")
    .toArray()
    .map((el) => collapseSpace($(el).text()))
    .filter(Boolean);
  return {
    description: truncate(collapseSpace(description.text()), DESCRIPTION_MAX),
    category: categories.join(", ") || null,
  };
}
