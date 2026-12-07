import { z } from "zod";
import { getJson } from "../http.ts";
import { DESCRIPTION_MAX, collapseSpace, truncate } from "../text.ts";
import { toLocalDate } from "../time.ts";
import type { Event, Source } from "../types.ts";

// The discover API behind luma.com/capetown. The place query (discplace-...) returns only the ~6 "popular"
// Events; a coordinate query returns all nearby ones. Luma decides the radius.
const API = "https://api2.luma.com";
const CENTRE = { latitude: "-33.9249", longitude: "18.4241" };

const Entry = z.object({
  event: z.object({
    api_id: z.string(),
    name: z.string(),
    start_at: z.string(),
    end_at: z.string().nullable(),
    location_type: z.string(),
    url: z.string(),
    cover_url: z.string().nullable(),
    geo_address_info: z
      .object({ address: z.string().nullish(), sublocality: z.string().nullish(), city: z.string().nullish() })
      .nullish(),
  }),
  ticket_info: z
    .object({
      is_free: z.boolean(),
      is_sold_out: z.boolean(),
      price: z.object({ cents: z.number() }).nullable(),
      max_price: z.object({ cents: z.number() }).nullable(),
    })
    .nullish(),
});

const Page = z.object({ entries: z.array(Entry), has_more: z.boolean(), next_cursor: z.string().nullish() });

// ProseMirror document. Only text nodes matter.
type Node = { type: string; text?: string; content?: Node[] };
const NodeSchema: z.ZodType<Node> = z.lazy(() =>
  z.object({ type: z.string(), text: z.string().optional(), content: z.array(NodeSchema).optional() }),
);
const Detail = z.object({
  description_mirror: NodeSchema.nullish(),
  categories: z.array(z.object({ name: z.string() })).nullish(),
});

export type LumaEntry = z.infer<typeof Entry>;
export type LumaDetail = z.infer<typeof Detail>;

export const luma: Source = {
  id: "luma",
  name: "Luma",
  list: async () => (await listEntries()).map(parseLumaEntry).filter((e) => e !== null),
  // The list has no description
  detail: {
    fields: ["description", "category"],
    fetch: async (event) => parseLumaDetail(Detail.parse(await getJson(`${API}/event/get?event_api_id=${event.id}`))),
  },
};

async function listEntries(): Promise<LumaEntry[]> {
  const entries: LumaEntry[] = [];
  let cursor: string | null | undefined;
  do {
    const params = new URLSearchParams({ ...CENTRE, pagination_limit: "50" });
    if (cursor) params.set("pagination_cursor", cursor);
    const page = Page.parse(await getJson(`${API}/discover/get-paginated-events?${params}`));
    entries.push(...page.entries);
    cursor = page.has_more ? page.next_cursor : null;
  } while (cursor);
  return entries;
}

/** null for an online-only Event */
export function parseLumaEntry({ event: e, ticket_info: t }: LumaEntry): Event | null {
  if (e.location_type !== "offline") return null;
  const geo = e.geo_address_info;
  const start = new Date(e.start_at);
  const cents = (p: { cents: number } | null) => (p ? p.cents / 100 : null);
  const min = t?.is_free ? 0 : cents(t?.price ?? null);
  return {
    id: e.api_id,
    source: "luma",
    title: e.name.trim(),
    venue: geo?.address || null,
    area: geo?.sublocality ?? null,
    sessions: [start.toISOString()],
    firstDate: toLocalDate(start),
    lastDate: toLocalDate(e.end_at ? new Date(e.end_at) : start),
    times: null,
    ongoing: false,
    price: min === null ? null : { min, max: cents(t?.max_price ?? null) ?? min },
    soldOut: t?.is_sold_out ?? false,
    description: "",
    category: null,
    url: `https://luma.com/${e.url}`,
    image: e.cover_url,
  };
}

export function parseLumaDetail(detail: LumaDetail): Pick<Event, "description" | "category"> {
  // Inline nodes join as they are; blocks (paragraphs, list items) get a space between them
  const inline = new Set(["paragraph", "heading"]);
  const text = (n: Node): string =>
    n.type === "hard_break" ? " " : (n.text ?? (n.content ?? []).map(text).join(inline.has(n.type) ? "" : " "));
  const doc = detail.description_mirror;
  return {
    description: truncate(collapseSpace(doc ? text(doc) : ""), DESCRIPTION_MAX),
    category: detail.categories?.map((c) => c.name).join(", ") || null,
  };
}
