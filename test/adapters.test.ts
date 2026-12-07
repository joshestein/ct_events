import { strict as assert } from "node:assert";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import { parseBaxterDetail, parseBaxterList, parsePrice } from "../src/adapters/baxter.ts";
import { parseLumaDetail, parseLumaEntry, type LumaDetail, type LumaEntry } from "../src/adapters/luma.ts";
import { fetchSource } from "../src/adapters/index.ts";
import { parseAlgoliaConfig, parseQuicketHit, quicket, type QuicketHit } from "../src/adapters/quicket.ts";
import type { Event } from "../src/types.ts";

// Real responses captured on 2026-12-01. JSON fixtures are cut to the fields the adapters read, and Quicket to
// 41 hits. Baxter is the full list page and the <main> of one production page.
const fixture = (name: string) => readFile(new URL(`fixtures/${name}`, import.meta.url), "utf8");

function assertWellFormed(events: Event[]) {
  for (const e of events) {
    assert.ok(e.title.length > 0, "title");
    assert.match(e.firstDate, /^\d{4}-\d{2}-\d{2}$/, `firstDate for ${e.title}`);
    assert.ok(e.lastDate >= e.firstDate, `lastDate for ${e.title}`);
    assert.ok(
      e.sessions.every((s) => !Number.isNaN(Date.parse(s))),
      `sessions for ${e.title}`,
    );
    assert.ok(e.url.startsWith("https://"), "url");
    assert.ok(!/<[a-z/]/i.test(e.description), `no HTML in description of ${e.title}`);
  }
}

describe("Luma", async () => {
  const { entries } = JSON.parse(await fixture("luma-events.json")) as { entries: LumaEntry[] };
  const detail = JSON.parse(await fixture("luma-event.json")) as LumaDetail;
  const events = entries.map(parseLumaEntry).filter((e) => e !== null);

  it("keeps in-person Events", () => {
    assert.equal(events.length, 25);
    assertWellFormed(events);
  });

  it("drops online-only Events", () => {
    const online = { ...entries[0]!, event: { ...entries[0]!.event, location_type: "online" } };
    assert.equal(parseLumaEntry(online), null);
  });

  it("reads price in rand, free and Sold Out", () => {
    const dinner = events.find((e) => e.title === "Female Founders Dinner");
    assert.deepEqual(dinner?.price, { min: 750, max: 750 });
    assert.deepEqual(events.find((e) => e.title.startsWith("Hike to"))?.price, { min: 0, max: 0 });
    const soldOut = { ...entries[0]!, ticket_info: { ...entries[0]!.ticket_info!, is_sold_out: true } };
    assert.equal(parseLumaEntry(soldOut)?.soldOut, true);
  });

  it("uses the venue name and suburb", () => {
    const tribunal = events.find((e) => e.id === "evt-oUzPjNxQ0bH8pPK");
    assert.equal(tribunal?.venue, "Centre for the Book");
    assert.equal(tribunal?.area, "Cape Town City Centre");
    assert.equal(tribunal?.url, "https://luma.com/kpmafjc5");
  });

  it("reads the description and category from the detail", () => {
    const tribunal = parseLumaDetail(detail);
    assert.match(tribunal.description, /^Antarctica, including the surrounding Southern Ocean/);
    assert.equal(tribunal.category, "Climate");
  });
});

describe("Quicket", async () => {
  const { hits } = JSON.parse(await fixture("quicket-hits.json")) as { hits: QuicketHit[] };
  const events = hits.map(parseQuicketHit).filter((e) => e !== null);

  it("keeps every in-person Event", () => {
    assert.equal(events.length, hits.length);
    assertWellFormed(events);
  });

  it("drops online and open-ended Events", () => {
    assert.equal(parseQuicketHit({ ...hits[0]!, Type: "Online event" }), null);
    assert.equal(parseQuicketHit({ ...hits[0]!, Indefinite: true }), null);
  });

  it("reads each date as a Session", () => {
    const tours = events.find((e) => e.id === "409968");
    assert.equal(tours?.sessions.length, 9);
    assert.equal(tours?.sessions[0], "2026-12-05T18:00:00.000Z");
  });

  it("reads the suburb from the address", () => {
    assert.equal(events.find((e) => e.id === "410299")?.area, "Tyger Valley");
    assert.equal(events.find((e) => e.id === "400010")?.area, "Rosebank");
  });

  it("finds the Algolia key in the site bundle", () => {
    const js =
      'baseAPI_URL:"https://api.quicket.co.za/api",algoliaKey:"abc123",algoliaAppId:"APPID",algoliaIndex:"products"';
    assert.deepEqual(parseAlgoliaConfig(js), { appId: "APPID", key: "abc123", index: "products" });
    assert.throws(() => parseAlgoliaConfig("no config here"));
  });
});

describe("Baxter", async () => {
  const events = parseBaxterList(await fixture("baxter-list.html"));
  const detail = parseBaxterDetail(await fixture("baxter-event.html"));

  it("reads every production from the list", () => {
    assert.equal(events.length, 21);
    assertWellFormed(events);
  });

  it("reads the date range", () => {
    const flamenco = events[0]!;
    assert.equal(flamenco.title, "Flamenco Íntimo");
    assert.equal(flamenco.firstDate, "2026-12-01");
    assert.equal(flamenco.lastDate, "2026-12-05");
    assert.equal(flamenco.url, "https://baxter.uct.ac.za/events/flamenco-intimo");
  });

  it("reads price, times and description from the production page", () => {
    assert.deepEqual(detail.price, { min: 180, max: 200 });
    assert.equal(detail.times, "20:15. Saturday Matinee: 15:00");
    assert.match(detail.description, /^Flamenco Íntimo is an intimate performance/);
    assert.ok(!detail.description.includes("Related events"), "stops before related events");
  });

  it("fails loudly on a page without the list", () => {
    assert.throws(() => parseBaxterList("<html>Maintenance</html>"));
  });
});

describe("parsePrice", () => {
  it("reads ranges, single prices and free", () => {
    assert.deepEqual(parsePrice("Price: R180 - R200"), { min: 180, max: 200 });
    assert.deepEqual(parsePrice("Tickets: R1 200"), { min: 1200, max: 1200 });
    assert.deepEqual(parsePrice("Price: Free"), { min: 0, max: 0 });
    assert.equal(parsePrice("Price: TBC"), null);
  });
});

describe("fetchSource", () => {
  const window = { from: new Date("2026-12-01T06:00:00Z"), to: new Date("2026-12-09T06:00:00Z") };
  const listed = (id: string): Event => ({ ...parseBaxterList(baxterList)[0]!, id, description: "", price: null });
  let baxterList = "";

  it("reads details for new Events and reuses them for known ones", async () => {
    baxterList = await fixture("baxter-list.html");
    let reads = 0;
    const source = {
      id: "baxter" as const,
      name: "Test",
      list: async () => [listed("old"), listed("new")],
      detail: {
        fields: ["description", "price"] as const,
        fetch: async () => (reads++, { description: "fresh", price: { min: 1, max: 1 } }),
      },
    };
    const previous = [{ ...listed("old"), description: "cached", price: { min: 9, max: 9 } }];
    const events = await fetchSource(source, { window, dataDir: "unused" }, previous);
    assert.equal(reads, 1);
    assert.deepEqual(
      events.map((e) => [e.id, e.description, e.price?.min]),
      [
        ["old", "cached", 9],
        ["new", "fresh", 1],
      ],
    );
  });
});

describe("Quicket Algolia key", () => {
  it("reads the key from the site again when Algolia refuses the saved one", async (t) => {
    const dataDir = await mkdtemp(join(tmpdir(), "events-quicket-"));
    t.after(() => rm(dataDir, { recursive: true }));
    await writeFile(
      join(dataDir, "quicket-algolia.json"),
      JSON.stringify({ appId: "A", key: "old", index: "products" }),
    );

    const calls: string[] = [];
    t.mock.method(globalThis, "fetch", async (url: string, init?: { headers?: Record<string, string> }) => {
      const key = init?.headers?.["X-Algolia-API-Key"];
      calls.push(key ? `algolia ${key}` : url.replace("https://www.quicket.co.za", ""));
      if (key === "old") return new Response("", { status: 403 });
      if (key === "new") return Response.json({ hits: [], nbPages: 1 });
      if (url.endsWith(".js")) return new Response('algoliaKey:"new",algoliaAppId:"A",algoliaIndex:"products"');
      return new Response('<script src="/app-elements/main.abc123.js"></script>');
    });

    const window = { from: new Date(), to: new Date() };
    assert.deepEqual(await quicket.list({ window, dataDir }), []);
    assert.deepEqual(calls, [
      "algolia old",
      "/events/south-africa/western-cape/cape-town/",
      "/app-elements/main.abc123.js",
      "algolia new",
    ]);
    const saved = JSON.parse(await readFile(join(dataDir, "quicket-algolia.json"), "utf8")) as { key: string };
    assert.equal(saved.key, "new");
  });
});
