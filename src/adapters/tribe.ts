import { z } from "zod";
import { getJson } from "../http.ts";
import { DESCRIPTION_MAX, decodeEntities, htmlToText, parsePrice, truncate } from "../text.ts";
import { addDays, fromLocalDateTime, toLocalDate } from "../time.ts";
import type { Event, TimeWindow } from "../types.ts";

// The Events Calendar ("tribe"), a WordPress plugin. Artscape and Norval use it, with the same REST API.

export const TribeEvent = z.object({
  id: z.number(),
  title: z.string(),
  description: z.string(),
  url: z.string(),
  /** "2026-12-11 19:30:00", SAST */
  start_date: z.string(),
  end_date: z.string(),
  all_day: z.boolean(),
  /** Free text: "R250", "" */
  cost: z.string().optional(),
  categories: z.array(z.object({ name: z.string() })),
  image: z.union([z.literal(false), z.object({ url: z.string() })]),
});

const Page = z.object({ events: z.array(TribeEvent), next_rest_url: z.string().optional() });

export type TribeEvent = z.infer<typeof TribeEvent>;

/** Every event that has not ended before today. `api` is the site's `/wp-json/tribe/events/v1/events`. */
export async function listTribeEvents(api: string, window: TimeWindow): Promise<TribeEvent[]> {
  const events: TribeEvent[] = [];
  // A date-only ends_after means 23:59:59 on that date. Include events closing today.
  const yesterday = addDays(toLocalDate(window.from), -1);
  let url: string | undefined = `${api}?per_page=50&ends_after=${yesterday}`;
  while (url) {
    const page: z.infer<typeof Page> = Page.parse(await getJson(url));
    events.push(...page.events);
    url = page.next_rest_url;
  }
  return events;
}

export function parseTribeEvent(e: TribeEvent, place: Pick<Event, "source" | "venue" | "area">): Event {
  const [firstDate = "", startTime = ""] = e.start_date.split(" ");
  const [lastDate = "", endTime = ""] = e.end_date.split(" ");
  // The plugin's defaults are not show times
  const timed = !e.all_day && startTime !== "00:00:00" && !(startTime === "08:00:00" && endTime === "17:00:00");
  // A timed show crossing midnight in under 24 hours belongs to the night it starts.
  const overnight = timed && endTime < startTime && lastDate === addDays(firstDate, 1);
  return {
    id: String(e.id),
    ...place,
    title: decodeEntities(e.title).trim(),
    // On a longer run this time is known only for opening night.
    sessions: timed ? [new Date(fromLocalDateTime(e.start_date.replace(" ", "T"))).toISOString()] : [],
    firstDate,
    lastDate: overnight ? firstDate : lastDate,
    times: null,
    ongoing: false,
    price: e.cost ? parsePrice(decodeEntities(e.cost)) : null,
    soldOut: false,
    description: truncate(htmlToText(e.description), DESCRIPTION_MAX),
    category: e.categories.map((c) => decodeEntities(c.name)).join(", ") || null,
    url: e.url,
    image: e.image ? e.image.url : null,
  };
}
