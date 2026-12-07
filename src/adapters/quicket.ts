import { join } from "node:path";
import { z } from "zod";
import { HttpError, getText, postJson } from "../http.ts";
import { readCachedJson, writeAtomic } from "../store.ts";
import { htmlToText } from "../text.ts";
import { toLocalDate } from "../time.ts";
import type { Event, FetchContext, Source, TimeWindow } from "../types.ts";

// quicket.co.za searches with Algolia. The search-only key is public in the site's JS bundle (~3MB). Keep the last
// key in the data dir and read the bundle again only when Algolia refuses it. quicket.co.za blocks some
// non-browser clients, so a normal run does not touch it. The public API (api.quicket.co.za) needs a key we do
// not have.
const LISTING = "https://www.quicket.co.za/events/south-africa/western-cape/cape-town/";
const CITY = "Cape Town";

const Hit = z.object({
  objectID: z.string(),
  ProductName: z.string(),
  ProductUrl: z.string(),
  /** HTML, cut by Quicket at 300 characters */
  ProductDescription: z.string(),
  DateFrom: z.number(),
  DateTo: z.number(),
  /** Unix seconds of each Session start, past ones too. Can stop before DateTo. */
  Dates: z.array(z.number()),
  VenueName: z.string().nullish(),
  AddressFormatted: z.string().nullish(),
  Categories: z.array(z.string()),
  ImageUrl_Medium: z.string().nullish(),
  Type: z.string(),
  Indefinite: z.boolean(),
});

const Result = z.object({ hits: z.array(Hit), nbPages: z.number() });

export type QuicketHit = z.infer<typeof Hit>;
const AlgoliaConfig = z.object({ appId: z.string(), key: z.string(), index: z.string() });
type AlgoliaConfig = z.infer<typeof AlgoliaConfig>;

export const quicket: Source = {
  id: "quicket",
  name: "Quicket",
  list: async (ctx) => (await search(ctx)).map(parseQuicketHit).filter((e) => e !== null),
};

async function search({ window, dataDir }: FetchContext): Promise<QuicketHit[]> {
  const path = join(dataDir, "quicket-algolia.json");
  const saved = AlgoliaConfig.safeParse(await readCachedJson(path)).data;
  if (saved) {
    try {
      return await query(saved, window);
    } catch (err) {
      if (!(err instanceof HttpError && (err.status === 401 || err.status === 403))) throw err;
    }
  }
  const config = await readAlgoliaConfig();
  const hits = await query(config, window);
  await writeAtomic(path, JSON.stringify(config));
  return hits;
}

async function query(config: AlgoliaConfig, window: TimeWindow): Promise<QuicketHit[]> {
  const from = Math.floor(window.from.getTime() / 1000);
  const to = Math.floor(window.to.getTime() / 1000);
  const result = Result.parse(
    await postJson(
      `https://${config.appId}-dsn.algolia.net/1/indexes/${config.index}/query`,
      { query: "", hitsPerPage: 1000, filters: `City:'${CITY}' AND DateTo >= ${from} AND DateFrom <= ${to}` },
      { "X-Algolia-Application-Id": config.appId, "X-Algolia-API-Key": config.key },
    ),
  );
  // Algolia stops at 1000 hits a page. A week in Cape Town is ~300.
  if (result.nbPages > 1) throw new Error(`Quicket: more than one page of hits (${result.nbPages})`);
  return result.hits;
}

async function readAlgoliaConfig(): Promise<AlgoliaConfig> {
  const html = await getText(LISTING);
  const bundle = /src="(\/app-elements\/main\.[0-9a-f]+\.js)"/.exec(html)?.[1];
  if (!bundle) throw new Error("Quicket: no main bundle in listing page");
  return parseAlgoliaConfig(await getText(new URL(bundle, LISTING).toString()));
}

export function parseAlgoliaConfig(js: string): AlgoliaConfig {
  const field = (name: string) => new RegExp(`${name}:"([^"]+)"`).exec(js)?.[1];
  const [key, appId, index] = [field("algoliaKey"), field("algoliaAppId"), field("algoliaIndex")];
  if (!key || !appId || !index) throw new Error("Quicket: Algolia config not found in bundle");
  return { appId, key, index };
}

/** null for an online or open-ended Event */
export function parseQuicketHit(hit: QuicketHit): Event | null {
  // "Indefinite" Events have no end date: tours and day passes that are always on. CONTEXT.md: not Events.
  if (hit.Type !== "Physical event" || hit.Indefinite) return null;
  const date = (seconds: number) => new Date(seconds * 1000);
  return {
    id: hit.objectID,
    source: "quicket",
    title: hit.ProductName.trim(),
    venue: hit.VenueName?.trim() || null,
    area: suburb(hit.AddressFormatted),
    sessions: [...new Set(hit.Dates)].sort((a, b) => a - b).map((s) => date(s).toISOString()),
    firstDate: toLocalDate(date(hit.DateFrom)),
    lastDate: toLocalDate(date(hit.DateTo)),
    times: null,
    ongoing: false,
    // Not in the search index. The event page has it, but one request per Event is ~300 a day.
    price: null,
    soldOut: false,
    description: htmlToText(hit.ProductDescription),
    category: hit.Categories.join(", ") || null,
    url: new URL(hit.ProductUrl, "https://www.quicket.co.za").toString(),
    image: hit.ImageUrl_Medium ? `https:${hit.ImageUrl_Medium}` : null,
  };
}

/** "257B Blaauwberg Road, , Table View, 7439, Cape Town, ..." -> "Table View" */
function suburb(address: string | null | undefined): string | null {
  const parts = (address ?? "").split(",").map((p) => p.trim());
  const postCode = parts.findIndex((p) => /^\d{4}$/.test(p));
  const before = postCode > 0 ? parts[postCode - 1] : undefined;
  return before && before !== CITY && !/\d/.test(before) ? before : null;
}
