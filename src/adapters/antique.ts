import { z } from "zod";
import { getJson } from "../http.ts";
import { DESCRIPTION_MAX, htmlToText, truncate } from "../text.ts";
import { fromLocalDateTime } from "../time.ts";
import type { Event, Source } from "../types.ts";

// The Antique sells through Master Penny. The page's own script reads every show, with each performance and its
// tickets left and prices, from one JSON call. `database` is a constant in the site's booking.js.
const BASE = "https://theantique.co.za";
const DATABASE = "theantique";

const Show = z.object({
  show_uid: z.string(),
  show_name: z.string(),
  show_code: z.string(),
  /** "2026-12-01" */
  opens: z.string(),
  closes: z.string(),
  genre: z.string().nullable(),
  description: z.string().nullable(),
  external: z.number(),
  performances: z.array(
    z.object({
      /** "2026-12-08 19:30:00", SAST */
      date: z.string(),
      ticketsleft: z.number().nullable(),
      seatings: z
        .array(
          z.object({
            ticketprices: z.array(z.object({ status: z.string(), price: z.string().nullable() })).nullish(),
          }),
        )
        .nullish(),
    }),
  ),
  showimages: z.array(z.object({ showimage_uid: z.number(), file: z.string(), featured: z.number() })),
});

const Widget = z.object({ data: z.array(Show) });

export type AntiqueShow = z.infer<typeof Show>;

export const antique: Source = {
  id: "antique",
  name: "Antique",
  list: async () => Widget.parse(await getJson(`${BASE}/api/show/widget?database=${DATABASE}`)).data.map(parseShow),
};

export function parseShow(show: AntiqueShow): Event {
  const image = show.showimages.find((i) => i.featured) ?? show.showimages[0];
  const soldOutBySession: Record<string, boolean> = {};
  const sessions = show.performances.map((p) => {
    const start = new Date(fromLocalDateTime(p.date.replace(" ", "T"))).toISOString();
    // External bookings and unknown counts cannot confirm a sellout.
    const soldOut = !show.external && p.ticketsleft !== null && p.ticketsleft <= 0;
    soldOutBySession[start] = (soldOutBySession[start] ?? true) && soldOut;
    return start;
  });
  const prices = show.performances.flatMap((p) =>
    (p.seatings ?? []).flatMap((s) =>
      (s.ticketprices ?? [])
        .filter((t) => t.status === "Published" && t.price?.trim())
        .map((t) => Number(t.price))
        .filter((price) => Number.isFinite(price) && price >= 0),
    ),
  );
  return {
    id: show.show_uid,
    source: "antique",
    title: show.show_name.trim(),
    venue: "The Antique Theatre",
    area: "Gardens",
    sessions,
    firstDate: show.opens,
    lastDate: show.closes,
    times: null,
    ongoing: false,
    price: prices.length ? { min: Math.min(...prices), max: Math.max(...prices) } : null,
    soldOut: false,
    soldOutBySession,
    description: truncate(htmlToText(show.description ?? ""), DESCRIPTION_MAX),
    category: show.genre,
    url: `${BASE}/show/${show.show_code}`,
    image: image
      ? `${BASE}/thumb/upload/${DATABASE}/showimage/file/${encodeURIComponent(`${image.showimage_uid}_${image.file}`)}?width=400&height=400`
      : null,
  };
}
