import { strict as assert } from "node:assert";
import { readFile } from "node:fs/promises";
import { before, describe, it, type TestContext } from "node:test";
import { buildAgenda } from "../src/agenda.ts";
import { antique, parseShow, type AntiqueShow } from "../src/adapters/antique.ts";
import { artscape, parseArtscapeDetail, parseArtscapeEvent, type TribeEvent } from "../src/adapters/artscape.ts";
import { parseBaxterDetail, parseBaxterList } from "../src/adapters/baxter.ts";
import { parseZeitzDetail, parseZeitzList, zeitz } from "../src/adapters/zeitz.ts";
import { kirstenbosch, parseConcerts, type SanbiPost } from "../src/adapters/kirstenbosch.ts";
import { galileo, parseGalileoPage } from "../src/adapters/galileo.ts";
import { howler, parseHowlerConfig, parseHowlerHit, parseHowlerPage, type HowlerHit } from "../src/adapters/howler.ts";
import { norval, parseNorvalExhibitions } from "../src/adapters/norval.ts";
import { parseWebticketsEvent, parseWebticketsPage, webtickets } from "../src/adapters/webtickets.ts";
import { priceLabel } from "../src/format.ts";
import { parsePrice } from "../src/text.ts";
import { parseLumaDetail, parseLumaEntry, type LumaDetail, type LumaEntry } from "../src/adapters/luma.ts";
import { fetchSource } from "../src/adapters/index.ts";
import { parseQuicketEvent, quicket, retryDelaysMs } from "../src/adapters/quicket.ts";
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
  it("accepts a record without schedules or locality keys", () => {
    const { schedules: _, ...noSchedules } = apiEvent;
    assert.ok(parseQuicketEvent(noSchedules));
    const { locality: __, ...noLocality } = apiEvent;
    assert.equal(parseQuicketEvent(noLocality), null);
  });
  describe("list", () => {
    type Reply = (page: number, call: number) => Response;
    const ctx = { dataDir: "", window: { from: new Date(), to: new Date() } };
    const pageOf = (results: unknown[], records = 2) => Response.json({ results, pages: 2, records });
    const normal: Reply = (page) => pageOf([{ ...apiEvent, id: page }]);
    const ids = async () => (await quicket.list(ctx)).map((e) => e.id);

    before(() => {
      process.env.QUICKET_API_KEY = "test-key";
      retryDelaysMs.fill(0);
    });

    /** Mocks the API for one test. Returns a count of the requests so far. */
    function mockApi(t: TestContext, reply: Reply) {
      let calls = 0;
      t.mock.method(console, "warn", () => {});
      t.mock.method(globalThis, "fetch", async (url: URL) => {
        assert.equal(url.hostname, "api.quicket.co.za");
        assert.equal(url.searchParams.get("api_key"), "test-key");
        return reply(Number(url.searchParams.get("page")), ++calls);
      });
      return () => calls;
    }

    it("fetches every page", async (t) => {
      mockApi(t, normal);
      assert.deepEqual(await ids(), ["1", "2"]);
    });

    it("retries a page after a server error", async (t) => {
      mockApi(t, (page, call) => (page === 2 && call === 2 ? new Response("", { status: 503 }) : normal(page, call)));
      assert.deepEqual(await ids(), ["1", "2"]);
    });

    it("does not retry a refusal", async (t) => {
      const calls = mockApi(t, (page, call) => (page === 2 ? new Response("", { status: 403 }) : normal(page, call)));
      await assert.rejects(quicket.list(ctx), { message: "Quicket page 2: HTTP 403" });
      assert.equal(calls(), 2);
    });

    it("skips an event repeated on the next page and accepts changed totals", async (t) => {
      mockApi(t, (page) => pageOf([{ ...apiEvent, id: 1 }], page === 1 ? 2 : 3));
      assert.deepEqual(await ids(), ["1"]);
    });

    it("skips a bad record", async (t) => {
      const bad = { ...apiEvent, id: 99, endDate: "2026-11-01T00:00:00" };
      mockApi(t, (page) => pageOf([{ ...apiEvent, id: page }, ...(page === 1 ? [bad] : [])]));
      assert.deepEqual(await ids(), ["1", "2"]);
    });

    it("fails when many records are bad", async (t) => {
      const bad = { ...apiEvent, endDate: "2026-11-01T00:00:00" };
      mockApi(t, (page) => pageOf(Array.from({ length: 6 }, (_, i) => ({ ...bad, id: page * 10 + i }))));
      await assert.rejects(quicket.list(ctx), /failed to parse/);
    });

    it("fails when many records are missing", async (t) => {
      mockApi(t, (page) => pageOf([{ ...apiEvent, id: page }], 50));
      await assert.rejects(quicket.list(ctx), /Incomplete Quicket listing/);
    });
  });
});

describe("Artscape", async () => {
  // Captured on 2026-12-07
  const { events: raw } = JSON.parse(await fixture("artscape-events.json")) as { events: TribeEvent[] };
  const events = raw.map(parseArtscapeEvent);
  const byTitle = (title: string) => events.find((e) => e.title === title)!;

  it("requests productions ending today or later in Cape Town", async (t) => {
    const window = { from: new Date("2026-12-29T22:30:00Z"), to: new Date("2027-01-07T22:30:00Z") };
    t.mock.method(globalThis, "fetch", async (url: string) => {
      const params = new URL(url).searchParams;
      assert.equal(params.get("ends_after"), "2026-12-29");
      assert.equal(params.has("start_date"), false);
      return Response.json({ events: raw.filter((e) => e.title === "THE NUTCRACKER (2026)") });
    });
    const [closingToday] = await artscape.list({ window, dataDir: "" });
    assert.equal(closingToday?.lastDate, "2026-12-30");
  });

  it("keeps the calendar price when the detail page has no ticket price", async (t) => {
    t.mock.method(globalThis, "fetch", async () => new Response("<main></main>"));
    const price = { min: 150, max: 150 };
    const detail = await artscape.detail!.fetch({ ...events[0]!, price });
    assert.deepEqual(detail.price, price);
  });

  it("reads every production", () => {
    assert.equal(events.length, 10);
    assertWellFormed(events);
    assert.equal(byTitle("The Bodyguard – The Musical").category, "Musical");
  });

  it("ignores the plugin's default times", () => {
    const nutcracker = byTitle("THE NUTCRACKER (2026)");
    assert.deepEqual([nutcracker.sessions, nutcracker.times], [[], null]);
    assert.equal(nutcracker.lastDate, "2026-12-30");
    assert.deepEqual(byTitle("OLIVER! (CPT)").times, null);
  });

  it("records the known opening Session once and preserves the run's closing date", () => {
    assert.deepEqual(byTitle("SWAN LAKE").sessions, ["2027-02-03T17:30:00.000Z"]);
    const bodyguard = byTitle("The Bodyguard – The Musical");
    assert.deepEqual(bodyguard.sessions, ["2027-03-12T17:30:00.000Z"]);
    assert.equal(bodyguard.times, null);
    assert.equal(bodyguard.lastDate, "2027-04-18");
  });

  it("files an overnight show under the night it starts", () => {
    const event = parseArtscapeEvent({
      ...raw[0]!,
      start_date: "2026-12-31 22:00:00",
      end_date: "2027-01-01 00:30:00",
    });
    assert.deepEqual(event.sessions, ["2026-12-31T20:00:00.000Z"]);
    assert.equal(event.lastDate, "2026-12-31");
    assert.equal(event.times, null);
  });

  it("reads price and hall from the production page", async () => {
    assert.deepEqual(parseArtscapeDetail(await fixture("artscape-event.html")), {
      venue: "Artscape Opera House",
      price: { min: 220, max: 620 },
    });
    assert.deepEqual(parseArtscapeDetail("<html></html>"), { venue: "Artscape", price: null });
  });
});

describe("Zeitz MOCAA", async () => {
  // Captured on 2026-12-07: the cards of the listing page, and the content of two posts
  const events = parseZeitzList(await fixture("zeitz-list.html"));
  const byTitle = (prefix: string) => events.find((e) => e.title.startsWith(prefix))!;
  const content = async (name: string) =>
    (JSON.parse(await fixture(name)) as { content: { rendered: string } }).content.rendered;

  it("reads every card but the online publication", () => {
    assert.equal(events.length, 11);
    assertWellFormed(events);
    assert.ok(!events.some((e) => e.title.startsWith("Everything but the Exhibition")));
    assert.equal(byTitle("SALA").category, "Exhibitions");
  });

  it("makes a long run Ongoing", () => {
    const sala = byTitle("SALA");
    assert.deepEqual([sala.ongoing, sala.firstDate, sala.lastDate], [true, "2023-12-15", "2027-12-19"]);
    assert.equal(byTitle("Children’s Summer Holiday Programme: Teen").ongoing, false);
  });

  const ctx = { dataDir: "", window: { from: new Date("2026-12-07"), to: new Date("2026-12-15") } };

  it("follows the current/upcoming grid through its final page", async (t) => {
    const first =
      '<div data-zeitz-grid="exhibitions" data-per-page="12">' +
      (await fixture("zeitz-list.html")).replace(
        'class="zeitz-grid__load-more"',
        'class="button zeitz-grid__load-more active"',
      ) +
      '<script>var zeitzExhibitionsData = {"nonce":"test-nonce"};</script>';
    t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
      if (url.endsWith("/exhibitions-and-events/")) return new Response(first);
      assert.equal(url, "https://zeitzmocaa.museum/wp-admin/admin-ajax.php");
      assert.equal(init.method, "POST");
      const params = new URLSearchParams(String(init.body));
      assert.deepEqual(Object.fromEntries(params), {
        action: "zeitz_load_exhibitions",
        nonce: "test-nonce",
        type: "exhibition",
        post_type: "exhibition",
        period: "current-upcoming",
        per_page: "12",
        page: "2",
      });
      return Response.json({
        success: true,
        data: {
          page: 2,
          total: 13,
          hasMore: false,
          html: await fixture("zeitz-list-page2.html"),
        },
      });
    });
    const listed = await zeitz.list(ctx);
    assert.equal(listed.length, 12);
    assert.equal(listed.at(-1)?.title, "SELECTIONS FROM THE COLLECTION");
  });

  it("uses the artwork URL for eager and lazy-loaded cards", () => {
    assert.match(byTitle("SHAKE THE SILO").image!, /^https:.*TheParty/);
    assert.match(byTitle("Children’s Summer Holiday Programme: Junior").image!, /^https:.*Junior-Art-Explorers/);
  });

  it("refreshes postponed sessions and reuses details with no published price", async (t) => {
    const party = byTitle("SHAKE THE SILO");
    const html = await content("zeitz-event.json");
    const current = { ...party, ...parseZeitzDetail(html, party) };
    const fetch = t.mock.method(globalThis, "fetch", () => Response.json({ content: { rendered: html } }));
    const source = { ...zeitz, list: async () => [party] };
    const previous = {
      ...current,
      firstDate: "2026-12-10",
      lastDate: "2026-12-10",
      sessions: ["2026-12-10T18:00:00.000Z"],
    };
    assert.deepEqual(await fetchSource(source, ctx, [previous]), [current]);
    const exhibition = byTitle("SALA");
    const cached = { ...exhibition, description: "Collection exhibition" };
    assert.deepEqual(await fetchSource({ ...zeitz, list: async () => [exhibition] }, ctx, [cached]), [cached]);
    assert.equal(fetch.mock.callCount(), 1);
  });

  it("turns one day with a start time into a Session", async () => {
    const party = byTitle("SHAKE THE SILO");
    const detail = parseZeitzDetail(await content("zeitz-event.json"), party);
    assert.deepEqual([detail.sessions, detail.times], [["2027-02-20T18:00:00.000Z"], null]);
    assert.match(detail.description, /^Zeitz MOCAA presents SHAKE THE SILO/);
    assert.deepEqual(detail.price, { min: 1500, max: 1500 });
  });

  it("keeps the time range as text over several days", async () => {
    const teens = byTitle("Children’s Summer Holiday Programme: Teen");
    const detail = parseZeitzDetail(await content("zeitz-exhibition.json"), teens);
    assert.deepEqual([detail.sessions, detail.times], [[], "10 am–1 pm"]);
    assert.deepEqual(detail.price, { min: 100, max: 150 });
    const withAdultFee = "<p>Entry for Non-members<br>R150 per child. Adult admission is R350.</p>";
    assert.deepEqual(parseZeitzDetail(withAdultFee, teens).price, { min: 150, max: 150 });
  });
});

describe("Kirstenbosch", async () => {
  // Captured on 2026-12-07: the 2026/27 season post and the archived 2025/26 single-column table
  const [season, lastSeason] = JSON.parse(await fixture("kirstenbosch-posts.json")) as SanbiPost[];
  const window = { from: new Date(), to: new Date() };
  const concerts = parseConcerts(season!);

  it("finds the season after a full page of unrelated search hits", async (t) => {
    const pages: number[] = [];
    t.mock.method(globalThis, "fetch", async (url: string) => {
      const page = Number(new URL(url).searchParams.get("page"));
      pages.push(page);
      const unrelated = Array.from({ length: 5 }, (_, id) => ({ ...season, id, title: { rendered: "Garden news" } }));
      return Response.json(page === 1 ? unrelated : [season], { headers: { "X-WP-TotalPages": "2" } });
    });
    const events = await kirstenbosch.list({ dataDir: "", window });
    assert.deepEqual(pages, [1, 2]);
    assert.deepEqual(events, concerts);
  });

  it("reads only the newest season post, ordered by date", async (t) => {
    const urls: string[] = [];
    t.mock.method(globalThis, "fetch", async (url: string) => {
      urls.push(url);
      return Response.json([season, lastSeason], { headers: { "X-WP-TotalPages": "3" } });
    });
    // The older season's format would throw if it were read
    assert.deepEqual(await kirstenbosch.list({ dataDir: "", window }), concerts);
    assert.equal(urls.length, 1);
    assert.match(urls[0]!, /orderby=date&order=desc/);
  });

  it("reads one Event per row of the season table", () => {
    assert.equal(concerts.length, 19);
    const carnival = concerts.find((c) => c.title.includes("Carnival of the Animals"));
    assert.equal(carnival?.firstDate, "2027-02-07");
    assert.deepEqual(carnival.sessions, ["2027-02-07T15:30:00.000Z"]);
    assertWellFormed(concerts);
    assert.equal(concerts[2]!.title, "Kirstenbosch Summer Sunset Concert: Mandisi Dyantyis");
    assert.match(concerts[2]!.description, /^Join Mandisi Dyantyis at Kirstenbosch/);
  });

  it("rejects a partial season when a concert row has an unreadable date", () => {
    const rendered = season!.content.rendered.replace("22/11/2026", "22 November 2026");
    assert.throws(() => parseConcerts({ ...season!, content: { rendered } }), /unreadable concert date.*row 2/);
  });

  it("finds the start time in any wording, not the gate time", () => {
    assert.ok(concerts.every((c) => c.sessions.length === 1));
    // "Gates open at 16:00, with music from 17:15"
    assert.equal(concerts[2]!.sessions[0], "2026-12-06T15:15:00.000Z");
    // "... take the stage at 17:15"
    assert.equal(concerts.find((c) => c.firstDate === "2027-03-21")!.sessions[0], "2027-03-21T15:15:00.000Z");
  });

  it("keeps the full concert name across separately formatted paragraphs", () => {
    const concert = concerts.find((c) => c.firstDate === "2027-03-07");
    assert.equal(
      concert?.title,
      "Kirstenbosch Summer Sunset Concert: Rachmaninoff’s Third – The Cape Town Philharmonic Orchestra in collaboration with the Cape Town International Piano Competition",
    );
  });
});

describe("Galileo", async () => {
  // Captured on 2026-12-07: the cards of /movies/ page 1
  const page = await fixture("galileo-page.html");
  const screenings = parseGalileoPage(page);

  it("reads one Event per screening, with its Venue and start", () => {
    assert.equal(screenings.length, 10);
    assertWellFormed(screenings);
    const first = screenings[0]!;
    assert.deepEqual(
      [first.title, first.venue, first.sessions, first.category],
      [
        "Call Me By Your Name",
        "Battery Park, V&A Waterfront",
        ["2026-12-09T18:15:00.000Z"],
        "Open-air film: Romantic Drama",
      ],
    );
  });

  it("stops reading pages once the screenings pass the window", async (t: TestContext) => {
    const urls: string[] = [];
    t.mock.method(globalThis, "fetch", async (url: string) => (urls.push(url), new Response(page)));
    // The fixture's last screening (19 Dec) is after this window, so page 1 is enough
    const window = { from: new Date("2026-12-07T06:00:00Z"), to: new Date("2026-12-15T06:00:00Z") };
    await galileo.list({ window, dataDir: "unused" });
    assert.deepEqual(urls, ["https://thegalileo.co.za/movies/"]);
  });

  const ctx = {
    window: { from: new Date("2026-12-07T06:00:00Z"), to: new Date("2026-12-19T06:00:00Z") },
    dataDir: "unused",
  };

  it("skips repeated screening IDs and keeps paging after a full overlapping page", async (t) => {
    const card = (id: number) =>
      `<div class="ue-grid-item" data-link="/movie/${id}/" data-postid="${id}">
        <time datetime="19 December 2026"></time><h3 class="wcs-class__title titledesktop">Same film</h3></div>`;
    const ids = Array.from({ length: 20 }, (_, i) => i + 1);
    const pages = [ids.slice(0, 10), ids.slice(9, 19), ids.slice(19)];
    t.mock.method(globalThis, "fetch", async () => new Response(pages.shift()!.map(card).join("")));
    const events = await galileo.list(ctx);
    assert.deepEqual(
      events.map((event) => event.id),
      ids.map(String),
    );
  });

  it("keeps a full final page when the following page returns 404", async (t) => {
    const fetch = t.mock.method(globalThis, "fetch", async (url: string) =>
      url.endsWith("/page/2/") ? new Response(null, { status: 404 }) : new Response(page),
    );
    assert.deepEqual(await galileo.list(ctx), screenings);
    assert.equal(fetch.mock.callCount(), 2);
  });

  it("propagates a first-page 404", async (t) => {
    t.mock.method(globalThis, "fetch", async () => new Response(null, { status: 404 }));
    await assert.rejects(galileo.list(ctx), { status: 404 });
  });

  it("propagates a later page's server error", async (t) => {
    t.mock.method(globalThis, "fetch", async (url: string) =>
      url.endsWith("/page/2/") ? new Response(null, { status: 500 }) : new Response(page),
    );
    await assert.rejects(galileo.list(ctx), { status: 500 });
  });
});

describe("Antique", async () => {
  // Captured on 2026-12-07, cut to the fields the adapter reads
  const { data } = JSON.parse(await fixture("antique-widget.json")) as { data: AntiqueShow[] };
  const shows = data.map(parseShow);

  it("reads every show with its performances as Sessions", () => {
    assert.equal(shows.length, 3);
    assertWellFormed(shows);
    const stacey = shows[0]!;
    assert.deepEqual(
      [stacey.title, stacey.firstDate, stacey.lastDate, stacey.sessions.length, stacey.sessions[0]],
      ["Stacey's Bay", "2026-12-01", "2026-12-12", 6, "2026-12-08T17:30:00.000Z"],
    );
    assert.equal(stacey.url, "https://theantique.co.za/show/staceysbay");
    assert.match(stacey.image!, /^https:\/\/theantique\.co\.za\/thumb\/upload\/theantique\/showimage\/file\/31_/);
  });

  it("reads published prices through the widget schema", async (t) => {
    const body = await fixture("antique-widget.json");
    t.mock.method(globalThis, "fetch", async () => new Response(body));
    const events = await antique.list({ dataDir: "", window: { from: new Date(), to: new Date() } });
    assert.deepEqual(
      events.map((e) => e.price),
      Array(3).fill({ min: 200, max: 200 }),
    );
  });

  it("takes the range across performances and keeps free distinct from unknown", () => {
    const show = data[0]!;
    const performance = show.performances[0]!;
    const prices = [
      { status: "Published", price: "0.00" },
      { status: "Draft", price: "500.00" },
    ];
    const free = { ...performance, seatings: [{ ticketprices: prices }] };
    assert.deepEqual(parseShow({ ...show, performances: [free, performance] }).price, { min: 0, max: 200 });
    assert.equal(parseShow({ ...show, performances: [{ ...performance, seatings: [] }] }).price, null);
  });

  it("derives Sold Out from the Upcoming Sessions each time a Snapshot is shown", () => {
    const show = data[0]!;
    const first = { ...show.performances[0]!, ticketsleft: 0 };
    const nextWeek = { ...first, date: "2026-12-14 19:30:00", ticketsleft: 5 };
    const current = { ...show, closes: "2026-12-14", performances: [first, nextWeek] };
    const event = parseShow(current);
    const badge = (e: Event, day: string) =>
      buildAgenda([antique], [e], new Date(day)).days[0]!.items[0]!.listing.soldOut;
    assert.equal(badge(event, "2026-12-07"), true);
    assert.equal(badge(event, "2026-12-08"), false);
    const unknown = { ...first, date: "2026-12-09 19:30:00", ticketsleft: null };
    assert.equal(badge(parseShow({ ...current, performances: [first, unknown] }), "2026-12-07"), false);
    assert.equal(badge(parseShow({ ...current, external: 1 }), "2026-12-07"), false);
  });
});

describe("Webtickets", async () => {
  // Captured on 2026-12-08: page 1 of 7 of the Western Cape listing, and one Labia film page
  const page = await fixture("webtickets-page.html");
  const events = parseWebticketsPage(page);
  const byTitle = (prefix: string) => events.find((e) => e.title.startsWith(prefix));

  const card = (meta: string) =>
    `<div class="product-card mb-30"><a href="event.aspx?itemid=1"></a><div class="product-card-meta">${meta}</div>` +
    `<h3 class="product-card-title"> <a href="event.aspx?itemid=1">Show</a></h3><ul class="product-card-category product-card-venue"><li>Labia Theatre</li></ul></div>`;
  it("reads Cape Town cards with the next start as a Session", () => {
    assert.equal(events.length, 30);
    assert.equal(byTitle("Langa walking tour")?.venue, "Guga S'thebe");
    assert.equal(priceLabel(byTitle("Canal Walk Holiday Ice Slides")!.price), "From R35");
    for (const [prefix, start, end] of [
      ["Nik Rabinowitz", "2026-12-04", "2027-01-02"],
      ["PLAIN CHRISTMAS", "2026-12-08", "2026-12-19"],
    ] as const) {
      const event = byTitle(prefix)!;
      assert.deepEqual([event.firstDate, event.lastDate, event.sessions], [start, end, []]);
    }
    assertWellFormed(events);
    assert.deepEqual(
      [byTitle("WICKER")?.venue, byTitle("WICKER")?.sessions, byTitle("WICKER")?.price],
      ["Labia Theatre", ["2026-12-08T09:30:00.000Z"], { min: 90, max: 90 }],
    );
  });

  it("skips cards outside Cape Town, always-on tickets and free-text dates", () => {
    // Gansbaai and Mossel Bay are outside Cape Town; Simon's Town is in it
    const sharks = events.filter((e) => e.title.startsWith("Shark Cage Diving")).map((e) => e.venue);
    assert.deepEqual(sharks, ["Simon's Town"]);
    // "From 08 Dec 2026" with no time: museum entry, the cableway
    assert.equal(byTitle("Table Mountain Cableway"), undefined);
    assert.equal(parseWebticketsPage(card("February 05, 2027 - February 07, 2027")).length, 0);
    assert.deepEqual(parseWebticketsPage(card("07 Mar 2027"))[0]?.sessions, []);
    assert.equal(
      parseWebticketsPage(card("07 Mar 2027").replace("Labia Theatre", "KKNK Feesterrein, Oudtshoorn")).length,
      0,
    );
  });

  it("skips malformed dates per card", () => {
    for (const bad of ["08 Dce 2026 11:30", "08 Dec 2026 25:00", "31 Feb 2026", "8 - 1 December 2026"]) {
      assert.equal(parseWebticketsPage(card(bad) + card("07 Mar 2027")).length, 1);
    }
  });

  it("accepts local venues and rejects unrelated waterfronts and partial suburb names", () => {
    const at = (venue: string) => parseWebticketsPage(card("07 Mar 2027").replace("Labia Theatre", venue)).length;
    for (const local of [
      "Strandfontein Pavilion",
      "V&amp;A Waterfront",
      "Guga S’thebe",
      "Gordon’s Bay",
      "Strand",
      "GrandWest",
      "Masque Theatre",
    ])
      assert.equal(at(local), 1);
    for (const outside of ["Knysna Waterfront", "Strandveld Vineyards, Elim", "Malanga"]) assert.equal(at(outside), 0);
  });

  it("uses confirmed booking times when the listing's first session is past", async (t) => {
    const from = new Date("2026-12-08T09:22:00Z");
    const to = new Date("2026-12-15T09:22:00Z");
    const dates: string[] = [];
    t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
      if (url.includes("category.aspx"))
        return new Response('<span id="spanPageOf">Page 1 of 1</span>' + card("From 08 Dec 2026 10:00"));
      if (url.includes("event.aspx"))
        return new Response(
          // Out of order: the next day is the 9th, not the first slot in the HTML
          ["10", "09", "08"].map((day) => `<a onclick=setPerformance(1,0,'${day}-Dec-2026')>`).join(""),
        );
      assert.match(url, /Ajax.aspx\/displayPerformances$/);
      dates.push(JSON.parse(String(init.body)).date);
      return Response.json({ d: "<div class='ec-time'><i></i>10:00</div><div class='ec-time'><i></i>12:00</div>" });
    });
    const events = await webtickets.list({ window: { from, to }, dataDir: "unused" });
    assert.deepEqual(dates, ["08-Dec-2026", "09-Dec-2026"]);
    assert.deepEqual(buildAgenda([webtickets], events, from).days[0]?.items[0]?.sessions, [
      "2026-12-08T10:00:00.000Z",
      "2026-12-09T08:00:00.000Z",
      "2026-12-09T10:00:00.000Z",
    ]);
  });

  it("keeps the listing start when the booking calendar fails", async (t) => {
    const from = new Date("2026-12-08T06:00:00Z");
    t.mock.method(console, "warn", () => {});
    t.mock.method(globalThis, "fetch", async (url: string) => {
      if (url.includes("category.aspx"))
        return new Response('<span id="spanPageOf">Page 1 of 1</span>' + card("From 08 Dec 2026 10:00"));
      if (url.includes("event.aspx")) return new Response("<a onclick=setPerformance(1,0,'08-Dec-2026')>");
      return Response.json({});
    });
    const events = await webtickets.list({ window: { from, to: new Date("2026-12-15T06:00:00Z") }, dataDir: "unused" });
    assert.deepEqual(
      events.map((e) => e.sessions),
      [["2026-12-08T08:00:00.000Z"]],
    );
  });

  it("reads nested card and detail text across markup variations", () => {
    const html = card("07 Mar 2027")
      .replace('class="product-card mb-30"', "data-id='1' class='mb-30 featured product-card'")
      .replace(">Show</a>", "><strong>Jazz</strong> &amp; Blues</a>");
    assert.equal(parseWebticketsPage(html)[0]?.title, "Jazz & Blues");
    assert.deepEqual(
      parseWebticketsEvent(`<div id='EventPanel_event_description'><p>One <span>act</span></p><p>Two<br>acts</p></div>
      <a class='extra event-category'>Music &amp; <b>Dance</b></a>`),
      { description: "One act Two acts", category: "Music & Dance" },
    );
  });

  it("reads the description and category from the event page", async () => {
    const detail = parseWebticketsEvent(await fixture("webtickets-event.html"));
    assert.equal(detail.category, "Movies & Film");
    assert.match(detail.description, /^Directed: Alex Huston Fischer/);
  });

  it("reads every page the listing reports", async (t: TestContext) => {
    const urls: string[] = [];
    t.mock.method(
      globalThis,
      "fetch",
      async (url: string) => new Response(page.replace("Page 1 of 7", `Page ${urls.push(url)} of 7`)),
    );
    await webtickets.list({ window: { from: new Date("2026-12-01"), to: new Date("2026-12-07") }, dataDir: "unused" });
    assert.equal(urls.length, 7);
    assert.match(urls[6]!, /&page=7$/);
  });
  it("rejects missing, repeated and out-of-bounds pagination", async (t) => {
    for (const pager of ["", "Page 1 of 21", "Page 1 of 2"]) {
      const mock = t.mock.method(
        globalThis,
        "fetch",
        async () => new Response(`<span id="spanPageOf">${pager}</span>`),
      );
      await assert.rejects(
        webtickets.list({ window: { from: new Date(), to: new Date() }, dataDir: "unused" }),
        /pagination/,
      );
      mock.mock.restore();
    }
  });
});

describe("Norval Foundation", async () => {
  // Captured on 2026-12-08: the Events Calendar API, and the "Currently On" part of /exhibitions/
  const calendar = await fixture("norval-events.json");
  const html = await fixture("norval-exhibitions.html");
  const exhibitions = parseNorvalExhibitions(html);

  it("lists the calendar and exhibitions with their advertised dates and venues", async (t) => {
    const window = { from: new Date("2026-12-08"), to: new Date("2026-12-15") };
    t.mock.method(globalThis, "fetch", async (url: string) => {
      const { pathname } = new URL(url);
      if (pathname === "/exhibitions/") return new Response(html);
      assert.equal(pathname, "/wp-json/tribe/events/v1/events");
      return new Response(calendar);
    });
    const events = await norval.list({ window, dataDir: "" });
    assert.deepEqual(
      events.filter((e) => e.category === "Exhibition"),
      exhibitions,
    );
    const workshops = events.filter((e) => e.title.startsWith("Holiday Art Club"));
    assert.deepEqual(
      workshops.map((e) => e.firstDate),
      [
        "2026-12-10",
        "2026-12-11",
        "2026-12-14",
        "2026-12-15",
        "2026-12-17",
        "2026-12-18",
        "2027-01-04",
        "2027-01-05",
        "2027-01-06",
        "2027-01-07",
        "2027-01-08",
      ],
    );
    assert.ok(workshops.every((e) => e.lastDate === e.firstDate));
    for (const [id, title, start] of [
      ["9851", "Casablanca – Royale", "2027-01-30T18:15:00.000Z"],
      ["9855", "My Best Friend’s Wedding – Royale", "2027-02-27T18:00:00.000Z"],
    ] as const) {
      const film = events.find((e) => e.id === id)!;
      assert.equal(film.title, title);
      assert.deepEqual(film.sessions, [start]);
      const agenda = buildAgenda([galileo, norval], [film, { ...film, title, source: "galileo" }], new Date(start));
      assert.deepEqual(
        agenda.days[0]?.items[0]?.listing.links.map((link) => link.source),
        ["galileo", "norval"],
      );
    }
    assertWellFormed(events);
    const talk = events.find((e) => e.title.startsWith("The Norval Exchange"))!;
    assert.deepEqual([talk.sessions, talk.price], [["2026-12-10T16:00:00.000Z"], { min: 250, max: 250 }]);
    assert.equal(events.find((e) => e.title.startsWith("Curator-led"))!.price, null);
  });

  it("reads each exhibition once, as Ongoing, with its artist", () => {
    assert.equal(exhibitions.length, 9);
    assertWellFormed(exhibitions);
    const stern = exhibitions.find((e) => e.title.startsWith("Looking Closer to Home"))!;
    assert.deepEqual(
      [stern.title, stern.firstDate, stern.lastDate, stern.ongoing],
      ["Looking Closer to Home: Irma Stern", "2026-10-02", "2027-01-10", true],
    );
    for (const [title, venue, area] of [
      ["Interior Weather", "Mount Nelson", "Gardens"],
      ["Cape Grace x Norval Foundation", "Cape Grace", "V&A Waterfront"],
      ["Norval Student Art Prize 2026", "Norval Foundation", "Steenberg"],
    ]) {
      const exhibition = exhibitions.find((e) => e.title === title)!;
      assert.deepEqual([exhibition.venue, exhibition.area], [venue, area]);
    }
    assert.ok(exhibitions.every((e) => e.image?.startsWith("https://")));
  });

  it("resolves relative links, ignores slider copies, and classifies short ranges", () => {
    const card = `<div class="jet-listing-grid__item"><h5>Short show</h5>
      <span class="elementor-shortcode">3 February – 5 February 2027</span>
      <a class="elementor-button" href="short-show/">Read more</a>
      <span class="fs-text-medium"><span class="jet-listing-dynamic-field__content">Artist</span></span></div>`;
    const result = parseNorvalExhibitions(card.replace("<h5>Short show</h5>", "") + card + card);
    assert.equal(result.length, 1);
    const [show] = result;
    assert.deepEqual(
      [show?.title, show?.description, show?.firstDate, show?.ongoing, show?.url],
      ["Short show: Artist", "", "2027-02-03", false, "https://www.norvalfoundation.org/exhibitions/short-show/"],
    );
    assert.throws(
      () => parseNorvalExhibitions(html + card.replace("3 February", "TBC")),
      /unreadable dates for Short show/,
    );
    assert.throws(
      () => parseNorvalExhibitions(html + card.replace('href="short-show/"', "")),
      /missing exhibition link for Short show/,
    );
  });

  it("fails loudly on a page without exhibition cards", () => {
    assert.throws(() => parseNorvalExhibitions("<html></html>"), /no exhibition cards/);
  });
});

describe("Howler", async () => {
  // Captured on 2026-12-08: the Algolia hits for the next 8 days, all countries, and one event page's meta tags
  const { hits } = JSON.parse(await fixture("howler-hits.json")) as { hits: HowlerHit[] };
  const events = hits.flatMap(parseHowlerHit);
  const byTitle = (prefix: string) => events.find((e) => e.title.startsWith(prefix));

  it("keeps in-person Events in Cape Town", () => {
    assert.equal(hits.length, 135);
    assert.equal(byTitle("WLDR - Beer Mile"), undefined);
    assert.equal(byTitle("JUST."), undefined); // Woodstock alone is ambiguous in a worldwide search.
    assert.equal(byTitle("Black Coffee")?.area, null);
    for (const title of ["The Christmas Chronicles", "Christmas Slime Making", "Christmas Bauble Decorating"]) {
      assert.equal(byTitle(title)?.area, "Brackenfell", title);
    }
    assert.equal(byTitle("VICE")?.area, "De Waterkant");
    assertWellFormed(events);
    // Johannesburg: Rivonia
    assert.equal(byTitle("K-POP SOCIAL"), undefined);
    const cocoon = byTitle("COCOON")!;
    assert.deepEqual(
      [cocoon.venue, cocoon.area, cocoon.sessions, cocoon.category],
      ["Cafe Caprice", "Camps Bay", ["2026-12-11T16:00:00.000Z"], "Nightlife"],
    );
    const online = { ...hits.find((h) => h.name.startsWith("COCOON"))!, online_streaming: true };
    assert.deepEqual(parseHowlerHit(online), []);
    // Some hits have null for online_streaming
    assert.equal(parseHowlerHit({ ...online, online_streaming: null }).length, 1);
  });

  it("files a night that ends after midnight under the night it starts", () => {
    const hit = { ...hits.find((h) => h.name.startsWith("COCOON"))!, end_time: "2026-12-12T04:00:00.000+02:00" };
    assert.equal(parseHowlerHit(hit)[0]!.lastDate, "2026-12-11");
  });

  it("shows every festival date and skips invalid or long-running listings", () => {
    const hit = hits.find((h) => h.name.startsWith("COCOON"))!;
    const festival = parseHowlerHit({ ...hit, end_time: "2026-12-12T11:00:00+02:00" });
    const agenda = buildAgenda([], festival, new Date("2026-12-10T12:00:00Z"));
    assert.deepEqual(agenda.datesOnly[0]?.dates, ["2026-12-11", "2026-12-12"]);
    assert.deepEqual(parseHowlerHit({ ...hit, end_time: "2028-12-12T11:00:00Z" }), []);
    assert.deepEqual(parseHowlerHit({ ...hit, start_time: "TBC" }), []);
  });

  it("reads the Algolia config from the home page", () => {
    const html = '<script>window.config={"algolia":{"applicationId":"APP","apiKey":"KEY"},"google":{}}</script>';
    assert.deepEqual(parseHowlerConfig(html), { applicationId: "APP", apiKey: "KEY" });
    assert.throws(() => parseHowlerConfig("<html></html>"), /Algolia config not found/);
  });

  it("fetches every search page and rejects a capped result", async (t) => {
    const ctx = { window: { from: new Date("2026-12-08"), to: new Date("2026-12-16") }, dataDir: "unused" };
    const local = hits.find((hit) => hit.name.startsWith("COCOON"))!;
    let nbPages = 2;
    t.mock.method(globalThis, "fetch", async (_url: string, init: RequestInit) => {
      if (!init.body)
        return new Response('<script>window.config={"algolia":{"applicationId":"APP","apiKey":"KEY"}}</script>');
      const { page } = JSON.parse(String(init.body));
      return Response.json({ hits: [page === 0 ? hits[0] : local], nbPages, nbHits: 2 });
    });
    assert.deepEqual(
      (await howler.list(ctx)).map((event) => event.id),
      [local.objectID],
    );
    nbPages = 1;
    await assert.rejects(howler.list(ctx), /returned 1 of 2 hits/);
  });

  it("keeps the listing when the detail page is gone", async (t) => {
    t.mock.method(globalThis, "fetch", async () => new Response(null, { status: 404 }));
    assert.deepEqual(await howler.detail!.fetch(events[0]!), { description: "", image: null });
  });

  it("reads description and a stable image from the event page", async () => {
    const detail = parseHowlerPage(await fixture("howler-event.html"));
    assert.match(detail.description, /^COCOON returns to Café Caprice/);
    assert.match(detail.image!, /^https:\/\/d1as2iufift1z3\.cloudfront\.net\/rails\/active_storage\/blobs\//);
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
    assert.equal(priceLabel(parsePrice("From R0")), "From R0");
    assert.equal(priceLabel(parsePrice("R0")), "Free");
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
