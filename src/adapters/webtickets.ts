import { getText, mapLimit, postJson } from "../http.ts";
import { DESCRIPTION_MAX, decodeEntities, htmlToText, parsePrice, truncate } from "../text.ts";
import { fromLocalDateTime, parseLocalDate, toLocalDate } from "../time.ts";
import type { Event, Source, TimeWindow } from "../types.ts";

const BASE = "https://www.webtickets.co.za/v2/";
const LISTING = `${BASE}category.aspx?itemid=0&city=western-cape&when=anytime&per=48`;
const MAX_PAGES = 20;

/**
 * The province filter reaches Oudtshoorn and George. Keep a card whose Venue names Cape Town, a Cape Town
 * suburb, or a known Cape Town Venue. See README "Rules".
 */
const CAPE_TOWN =
  /\b(?:cape town|labia|kirstenbosch|baxter|artscape|theatre on the bay|norval|steenberg|table view|athlone|somerset west|rondebosch|woodstock|observatory|sea point|green point|muizenberg|constantia|claremont|newlands|durbanville|bellville|v&a waterfront|kalk bay|fish hoek|simon['’]?s town|hout bay|noordhoek|kommetjie|milnerton|bloubergstrand|khayelitsha|langa|gugulethu|mitchells plain|camps bay|grandwest|guga s['’]thebe|masque|kenilworth|wynberg|parow|pinelands|tokai|strand|gordon['’]?s bay)\b/i;

export const webtickets: Source = {
  id: "webtickets",
  name: "Webtickets",
  list: async ({ window }) => {
    const cards = [];
    let total: number | undefined;
    for (let page = 1; ; page++) {
      const html = await getText(page === 1 ? LISTING : `${LISTING}&page=${page}`);
      const pager = /Page (\d+) of (\d+)/.exec(html);
      const pages = Number(pager?.[2]);
      if (Number(pager?.[1]) !== page || pages < page || pages > MAX_PAGES || (total && pages !== total)) {
        throw new Error(`Webtickets: unexpected pagination on page ${page}: ${pager?.[0] ?? "missing page count"}`);
      }
      total = pages;
      cards.push(...parseCards(html));
      if (page === pages) break;
    }
    const today = toLocalDate(window.from);
    return mapLimit(cards, 4, async ({ event, fromStart }) =>
      fromStart && event.firstDate <= today ? readBookingTimes(event, window) : event,
    );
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

const MONTH_NAME =
  /^(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:tember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)$/i;

function checkedDay(day: string, month: string, year: string): string | null {
  if (!MONTH_NAME.test(month)) return null;
  const iso = parseLocalDate(`${day} ${month} ${year}`);
  const parsed = new Date(`${iso}T00:00:00Z`);
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().startsWith(iso) ? iso : null;
}

function schedule(text: string) {
  const range = /^(\d{1,2})(?: ([a-z]+) (\d{4}))? [–-] (\d{1,2}) ([a-z]+) (\d{4})$/i.exec(text);
  if (range) {
    const firstDate = checkedDay(range[1]!, range[2] ?? range[5]!, range[3] ?? range[6]!);
    const lastDate = checkedDay(range[4]!, range[5]!, range[6]!);
    if (!firstDate || !lastDate || firstDate > lastDate) return null;
    return { firstDate, lastDate, sessions: [], fromStart: false };
  }
  const when = /^(From )?(\d{1,2}) ([a-z]+) (\d{4})(?: ((?:[01]\d|2[0-3]):[0-5]\d))?$/i.exec(text);
  if (!when || (when[1] && !when[5])) return null; // Date-only "From" cards are always-on tickets.
  const day = checkedDay(when[2]!, when[3]!, when[4]!);
  if (!day) return null;
  const sessions = when[5] ? [sessionStart(day, when[5])] : [];
  return { firstDate: day, lastDate: day, sessions, fromStart: !!when[1] };
}

function sessionStart(day: string, time: string) {
  return new Date(fromLocalDateTime(`${day}T${time}:00`)).toISOString();
}

function parseCards(html: string): { event: Event; fromStart: boolean }[] {
  return html
    .split('<div class="product-card mb-30">')
    .slice(1)
    .flatMap((card) => {
      const field = (re: RegExp) => {
        const text = re.exec(card)?.[1];
        return text ? decodeEntities(text).replace(/\s+/g, " ").trim() : null;
      };
      const id = field(/event\.aspx\?itemid=(\d+)/);
      const title = field(/class="product-card-title[^"]*">\s*<a[^>]*>([^<]*)</);
      const venue = field(/product-card-venue"><li>([^<]*)</);
      const when = schedule(field(/product-card-meta">([^<]*)</) ?? "");
      if (!id || !title || !venue || !CAPE_TOWN.test(venue) || !when) return [];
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
        price: price ? parsePrice(price) : null,
        soldOut: false,
        description: "",
        category: null,
        url: `${BASE}event.aspx?itemid=${id}`,
        image: image ? encodeURI(image) : null,
      };
      return [{ event, fromStart }];
    });
}

/** The listing keeps the first start of the day even after it passes. Read the booking calendar for
 * today's sessions and the next published day in the window. Each day's times cost one request. */
async function readBookingTimes(event: Event, window: TimeWindow): Promise<Event> {
  const html = await getText(event.url);
  const today = toLocalDate(window.from);
  const until = toLocalDate(window.to);
  const sessions = new Set(event.sessions);
  let nextDay: string | undefined;
  const slots = html.matchAll(/onclick=setPerformance\((\d+),(\d+),'(\d{1,2})-([A-Za-z]{3})-(\d{4})'\)/gi);
  for (const [, id, category, date, month, year] of slots) {
    if (id !== event.id) continue;
    const day = checkedDay(date!, month!, year!);
    if (!day || day < today || day > until) continue;
    if (day > today) nextDay ??= day;
    if (day !== today && day !== nextDay) continue;
    const result = await postJson(`${BASE}Ajax.aspx/displayPerformances`, {
      eventid: Number(id),
      eventcategoryid: Number(category),
      date: `${date}-${month}-${year}`,
      hascategories: /var hascategories = 'true'/i.test(html) ? "true" : "false",
      ispos: "false",
    });
    if (!result || typeof result !== "object" || !("d" in result) || typeof result.d !== "string")
      throw new Error(`Webtickets: invalid performance response for ${id} on ${day}`);
    for (const [, contents] of result.d.matchAll(/<div class=['"]ec-time['"]>(.*?)<\/div>/gs)) {
      const time = htmlToText(contents!);
      if (/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(time)) sessions.add(sessionStart(day, time));
    }
  }
  const starts = [...sessions].sort();
  return { ...event, ...parseWebticketsEvent(html), sessions: starts, lastDate: toLocalDate(starts.at(-1)!) };
}

export function parseWebticketsEvent(html: string): Pick<Event, "description" | "category"> {
  const description = /<span id="EventPanel_event_description">(.*?)<\/span>\s*<\/p>/s.exec(html)?.[1] ?? "";
  const categories = [...html.matchAll(/class="event-category">([^<]*)</g)].map(([, c]) => decodeEntities(c!).trim());
  return {
    description: truncate(htmlToText(description), DESCRIPTION_MAX),
    category: categories.join(", ") || null,
  };
}
