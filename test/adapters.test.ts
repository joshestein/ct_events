import { strict as assert } from "node:assert";
import { readFile } from "node:fs/promises";
import { describe, it } from "node:test";
import { parseBaxterDetail, parseBaxterList, parsePrice } from "../src/adapters/baxter.ts";
import { parseLumaDetail, parseLumaEntry, type LumaDetail, type LumaEntry } from "../src/adapters/luma.ts";
import { fetchSource } from "../src/adapters/index.ts";
import { parseQuicketEvent, quicket } from "../src/adapters/quicket.ts";
import type { Event } from "../src/types.ts";

// Real responses captured on 2026-12-01. JSON fixtures are cut to the fields the adapters consume.
// Baxter is the full list page and the <main> of one production page.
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

const apiEvent = {
  id: 123,
  name: "Show",
  url: "https://www.quicket.co.za/events/123",
  venue: { name: "Theatre" },
  locality: { levelThree: "Cape Town" },
  startDate: "2026-12-01T19:30:00",
  endDate: "2026-12-08T21:30:00",
  schedules: [{ startDate: "2026-12-02T00:30:00+02:00" }, { startDate: "2026-12-01T19:30:00" }],
};
describe("Quicket", () => {
  it("preserves scheduled starts in Cape Town time", () => {
    const event = parseQuicketEvent(apiEvent)!;
    assertWellFormed([event]);
    assert.deepEqual(event.sessions, ["2026-12-01T17:30:00.000Z", "2026-12-01T22:30:00.000Z"]);
  });
  it("requires Cape Town, in-person evidence and a bounded event", () => {
    for (const override of [
      { locality: { levelThree: "Paarl" } },
      { endDate: null },
      { venue: { name: "Zoom" } },
      { venue: null },
    ])
      assert.equal(parseQuicketEvent({ ...apiEvent, ...override }), null);
    assert.ok(parseQuicketEvent({ ...apiEvent, venue: null, description: "Join us in person." }));
  });
  it("uses single-day start times and leaves uncertain times empty", () => {
    const single = { ...apiEvent, schedules: [], endDate: "2026-12-01T22:30:00" };
    assert.deepEqual(parseQuicketEvent(single)?.sessions, ["2026-12-01T17:30:00.000Z"]);
    for (const startDate of ["2026-12-01", "2026-12-01T00:00:00"])
      assert.deepEqual(parseQuicketEvent({ ...single, startDate })?.sessions, []);
    assert.deepEqual(parseQuicketEvent({ ...apiEvent, schedules: [] })?.sessions, []);
  });
  it("files an overnight event with no schedule under the night it starts", () => {
    const night = { ...apiEvent, schedules: [], startDate: "2026-12-05T22:00:00", endDate: "2026-12-06T04:00:00" };
    const event = parseQuicketEvent(night)!;
    assert.deepEqual(event.sessions, ["2026-12-05T20:00:00.000Z"]);
    assert.equal(event.lastDate, "2026-12-05");
  });
  it("fetches every page and rejects partial or repeated pages", async (t) => {
    const old = process.env.QUICKET_API_KEY;
    process.env.QUICKET_API_KEY = "test-key";
    t.after(() => {
      if (old === undefined) delete process.env.QUICKET_API_KEY;
      else process.env.QUICKET_API_KEY = old;
    });
    let failure = false;
    let duplicate = false;
    t.mock.method(globalThis, "fetch", async (url: URL) => {
      assert.equal(url.hostname, "api.quicket.co.za");
      assert.equal(url.searchParams.get("api_key"), "test-key");
      const page = Number(url.searchParams.get("page"));
      if (failure && page === 2) return new Response("", { status: 403 });
      return Response.json({ results: [{ ...apiEvent, id: duplicate ? 1 : page }], pages: 2, records: 2 });
    });
    const ctx = { dataDir: "", window: { from: new Date(), to: new Date() } };
    assert.deepEqual(
      (await quicket.list(ctx)).map((e) => e.id),
      ["1", "2"],
    );
    failure = true;
    await assert.rejects(quicket.list(ctx), { message: "Quicket page 2: HTTP 403" });
    failure = false;
    duplicate = true;
    await assert.rejects(quicket.list(ctx), /Duplicate Quicket/);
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
