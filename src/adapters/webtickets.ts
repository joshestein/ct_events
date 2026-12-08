import { getText, mapLimit, postJson } from "../http.ts";
import { DESCRIPTION_MAX, collapseSpace, decodeEntities, htmlToText, parsePrice, truncate } from "../text.ts";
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
      const html = await getText(page === 1 ? LISTING : `${LISTING}&page=${page}`);
      const pager = /Page (\d+) of (\d+)/.exec(html);
      const pages = Number(pager?.[2]);
      if (Number(pager?.[1]) !== page || pages < page || pages > MAX_PAGES || (page > 1 && pages !== total)) {
        throw new Error(`Webtickets: unexpected pagination on page ${page}: ${pager?.[0] ?? "missing page count"}`);
      }
      total = pages;
      cards.push(...parseCards(html));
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
  return parseCards(html).map(({ event }) => event);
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

function parseCards(html: string): { event: Event; fromStart: boolean }[] {
  const cards = [];
  for (const card of html.split('<div class="product-card mb-30">').slice(1)) {
    const field = (re: RegExp) => {
      const text = re.exec(card)?.[1];
      return text ? collapseSpace(decodeEntities(text)) : null;
    };
    const id = field(/event\.aspx\?itemid=(\d+)/);
    const title = field(/class="product-card-title[^"]*">\s*<a[^>]*>([^<]*)</);
    const venue = field(/product-card-venue"><li>([^<]*)</);
    const when = schedule(field(/product-card-meta">([^<]*)</) ?? "");
    if (!id || !title || !venue || !CAPE_TOWN.test(venue) || !when) continue;
    const { fromStart, ...dates } = when;
    const price = field(/product-card-price">([^<]*)</);
    const image = field(/<img src="([^"]+)"/);
    const event: Event = {
      id,
      source: "webtickets",
      title,
      venue,
      area: null,
      ...dates,
      times: null,
      ongoing: false,
      price: parsePrice(price ?? ""),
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
  const html = await getText(event.url);
  const today = toLocalDate(window.from);
  const until = toLocalDate(window.to);
  const sessions = new Set(event.sessions);
  const hasCategories = /var hascategories = 'true'/i.test(html);
  // Sort by day: "the next day" must not depend on the order of the calendar's HTML
  const slots = Array.from(
    html.matchAll(/onclick=setPerformance\((\d+),(\d+),'(\d{1,2}-[A-Za-z]{3}-\d{4})'\)/gi),
    ([, id, category, date]) => ({ id, category, date, day: checkedLocalDate(date!.replaceAll("-", " ")) }),
  )
    .filter(({ id, day }) => id === event.id && day && day >= today && day <= until)
    .sort((a, b) => a.day!.localeCompare(b.day!));
  const nextDay = slots.find(({ day }) => day! > today)?.day;
  for (const { category, date, day } of slots) {
    if (!day || (day !== today && day !== nextDay)) continue;
    const times = await performanceTimes(event.id, category!, date!, hasCategories);
    for (const time of times) sessions.add(sessionStart(day, time));
  }
  const starts = [...sessions].sort();
  return { ...event, ...parseWebticketsEvent(html), sessions: starts, lastDate: toLocalDate(starts.at(-1)!) };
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
  return Array.from(result.d.matchAll(/<div class=['"]ec-time['"]>(.*?)<\/div>/gs), ([, body]) =>
    htmlToText(body!),
  ).filter((time) => CLOCK.test(time));
}

export function parseWebticketsEvent(html: string): Pick<Event, "description" | "category"> {
  const description = /<span id="EventPanel_event_description">(.*?)<\/span>\s*<\/p>/s.exec(html)?.[1] ?? "";
  const categories = [...html.matchAll(/class="event-category">([^<]*)</g)].map(([, c]) => decodeEntities(c!).trim());
  return {
    description: truncate(htmlToText(description), DESCRIPTION_MAX),
    category: categories.join(", ") || null,
  };
}
