import { strict as assert } from "node:assert";
import { describe, it } from "node:test";
import { buildAgenda, kindOf, marksOf, sameVenue, titleKey } from "../src/agenda.ts";
import { sources } from "../src/adapters/index.ts";
import { whenLabel } from "../src/format.ts";
import { render } from "../src/render.ts";
import { renderMarkdown } from "../src/markdown.ts";
import { addDays, fromLocalDateTime, toLocalDate } from "../src/time.ts";
import type { Event } from "../src/types.ts";

// Tue 1 Dec 2026, 08:00 SAST
const now = new Date("2026-12-01T06:00:00Z");
const today = "2026-12-01";

/** A SAST wall-clock time on `today` + `days` */
const at = (days: number, time: string) =>
  new Date(fromLocalDateTime(`${addDays(today, days)}T${time}:00`)).toISOString();

function event(overrides: Partial<Event>): Event {
  const sessions = overrides.sessions ?? [at(2, "19:30")];
  const dates = sessions.map((s) => toLocalDate(s)).sort();
  return {
    id: "1",
    source: "quicket",
    title: "Event",
    venue: "Venue",
    area: null,
    sessions,
    firstDate: dates[0] ?? today,
    lastDate: dates.at(-1) ?? today,
    times: null,
    ongoing: false,
    price: null,
    soldOut: false,
    description: "",
    category: null,
    url: "https://example.com/1",
    image: null,
    ...overrides,
  };
}

const nightly = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => at(from + i, "19:30"));

describe("kindOf", () => {
  it("calls Sessions on most nights over more than 7 days a Run", () => {
    assert.equal(kindOf(event({ sessions: nightly(-3, 20) })), "run");
  });

  it("calls a weekly Event with many dates a single Event, not a Run", () => {
    const weekly = Array.from({ length: 10 }, (_, i) => at(i * 7 - 21, "19:30"));
    assert.equal(kindOf(event({ sessions: weekly })), "single");
  });

  it("uses the date range when the Source gives no Sessions", () => {
    assert.equal(
      kindOf(event({ source: "baxter", sessions: [], firstDate: "2026-12-04", lastDate: "2027-01-02" })),
      "run",
    );
    assert.equal(
      kindOf(
        event({ source: "baxter", sessions: [], times: "20:15", firstDate: "2026-12-01", lastDate: "2026-12-05" }),
      ),
      "single",
    );
  });
});

describe("marksOf", () => {
  it("marks New from 7 days before today to 7 days after", () => {
    assert.deepEqual(marksOf(event({ firstDate: "2026-11-24", lastDate: "2027-03-01" }), today), ["New"]);
    assert.deepEqual(marksOf(event({ firstDate: "2026-11-23", lastDate: "2027-03-01" }), today), []);
    assert.deepEqual(marksOf(event({ firstDate: "2026-12-07", lastDate: "2027-03-01" }), today), ["New"]);
  });

  it("marks Closing when the end is in the next 14 days", () => {
    assert.deepEqual(marksOf(event({ firstDate: "2026-10-01", lastDate: "2026-12-14" }), today), ["Closing"]);
    assert.deepEqual(marksOf(event({ firstDate: "2026-10-01", lastDate: "2026-12-15" }), today), []);
  });
});

describe("buildAgenda", () => {
  it("keeps only Upcoming Events, and lists each under its first day", () => {
    const agenda = buildAgenda(
      sources,
      [
        event({ id: "past", title: "Past", sessions: [at(0, "07:00")] }),
        event({ id: "later", title: "Later", sessions: [at(8, "19:30")] }),
        event({ id: "both", title: "Thu and Sat", sessions: [at(2, "19:30"), at(4, "14:00")] }),
      ],
      now,
    );
    const titles = agenda.days.flatMap((d) => d.items.map((i) => `${d.date} ${i.listing.title}`));
    assert.deepEqual(titles, ["2026-12-03 Thu and Sat"]);
  });

  it("sorts timed sessions before date-only listings on the same day", () => {
    const events = [
      event({ title: "A", sessions: [] }),
      event({ title: "Late", sessions: [at(0, "19:00")] }),
      event({ title: "Early", sessions: [at(0, "10:00")] }),
    ];
    const items = buildAgenda(sources, events, now).days[0]!.items;
    assert.deepEqual(
      items.map((item) => item.listing.title),
      ["Early", "Late", "A"],
    );
  });

  it("puts Runs that are neither New nor Closing in Still running", () => {
    const run = event({ title: "Long run", sessions: nightly(-30, 40) });
    const opening = event({ id: "2", title: "Opening run", sessions: nightly(3, 40) });
    const agenda = buildAgenda(sources, [run, opening], now);
    assert.deepEqual(
      agenda.stillRunning.map((i) => i.listing.title),
      ["Long run"],
    );
    const shown = agenda.days.flatMap((d) => d.items);
    assert.deepEqual(
      shown.map((i) => [i.listing.title, i.marks]),
      [["Opening run", ["New"]]],
    );
  });

  it("lists a multi-day Event with no Sessions or times once, under Dates only in both outputs", () => {
    const agenda = buildAgenda(
      sources,
      [event({ sessions: [], firstDate: "2026-11-29", lastDate: "2026-12-04" })],
      now,
    );
    assert.equal(agenda.datesOnly.length, 1);
    assert.equal(agenda.days.length + agenda.stillRunning.length, 0);
    for (const output of [render(agenda, sources, [], now), renderMarkdown(agenda, sources, now)]) {
      assert.match(output, /Dates only/);
      assert.match(output, /29 Nov to 4 Dec. session times unavailable/);
    }
  });

  it("decides Dates Only from the data, not the Source", () => {
    const range = { sessions: [], firstDate: "2026-11-29", lastDate: "2026-12-04" };
    assert.equal(kindOf(event({ ...range, source: "baxter" })), "datesOnly");
    assert.equal(kindOf(event({ ...range, source: "quicket", times: "20:15" })), "single");
  });

  it("treats a long Event with no Sessions as a Run", () => {
    const long = event({ title: "Long", sessions: [], firstDate: "2026-11-01", lastDate: "2027-01-31" });
    const closing = event({ id: "2", title: "Closing", sessions: [], firstDate: "2026-11-01", lastDate: "2026-12-10" });
    const agenda = buildAgenda(sources, [long, closing], now);
    assert.equal(agenda.datesOnly.length, 0);
    assert.deepEqual(
      agenda.stillRunning.map((i) => i.listing.title),
      ["Long"],
    );
    assert.deepEqual(
      agenda.days.flatMap((d) => d.items).map((i) => [i.listing.title, i.marks]),
      [["Closing", ["Closing"]]],
    );
  });

  it("shows a New Ongoing Event in its own section", () => {
    const exhibition = event({ sessions: [], ongoing: true, firstDate: "2026-11-28", lastDate: "2027-02-28" });
    assert.equal(buildAgenda(sources, [exhibition], now).ongoing.length, 1);
  });

  it("merges the same Event from two Sources on a shared date, and the Venue's details win", () => {
    const baxter = event({
      id: "flamenco",
      source: "baxter",
      title: "Flamenco Íntimo",
      sessions: [],
      firstDate: "2026-12-01",
      lastDate: "2026-12-05",
      times: "20:15",
      venue: "Baxter Theatre",
      price: { min: 180, max: 200 },
      url: "https://baxter.uct.ac.za/events/flamenco-intimo",
    });
    const quicket = event({
      id: "q1",
      title: "FLAMENCO INTIMO!",
      venue: "The Baxter Theatre Centre",
      sessions: [at(3, "20:15")],
      url: "https://q/1",
    });
    const agenda = buildAgenda(sources, [quicket, baxter], now);
    const items = agenda.days.flatMap((d) => d.items);
    assert.equal(items.length, 1);
    assert.equal(items[0]!.listing.source, "baxter");
    assert.deepEqual(
      items[0]!.listing.links.map((l) => l.name),
      ["Baxter", "Quicket"],
    );
    // Quicket's one Session must not appear as a time on Baxter's first day
    assert.equal(agenda.days[0]!.date, "2026-12-01");
    assert.deepEqual(items[0]!.sessions, []);
    assert.equal(whenLabel(items[0]!), "20:15. 1 Dec to 5 Dec");
  });

  it("does not merge two Events from one Source, or at two Venues", () => {
    const woodstock = event({ id: "a", title: "Open Mic Night", venue: "Woodstock Exchange" });
    const muizenberg = event({ id: "b", title: "Open Mic Night", venue: "Muizenberg Pavilion" });
    const lumaMuizenberg = { ...muizenberg, id: "c", source: "luma" as const };
    assert.equal(buildAgenda(sources, [woodstock, muizenberg], now).days[0]!.items.length, 2);
    assert.equal(buildAgenda(sources, [woodstock, lumaMuizenberg], now).days[0]!.items.length, 2);
  });

  it("shows the dated Artscape opening Session alongside the short production range in both outputs", () => {
    const production = event({ source: "artscape", sessions: [at(1, "19:30")], lastDate: addDays(today, 4) });
    const agenda = buildAgenda(sources, [production], now);
    for (const output of [render(agenda, sources, [], now), renderMarkdown(agenda, sources, now)]) {
      assert.match(output, /2 Dec 19:30\. 2 Dec to 5 Dec/);
    }
  });

  it("uses the date range when the Sessions stop before the end date", () => {
    // Quicket's weekly bingo: the listed dates end in November, the Event ends in 2027
    const bingo = event({
      title: "Tiki Bingo",
      sessions: [at(-40, "19:00"), at(-33, "19:00"), at(-19, "19:00")],
      lastDate: "2027-12-23",
    });
    // A Luma conference: one start yesterday, ends tomorrow
    const conference = event({
      id: "2",
      title: "Conference",
      sessions: [at(-1, "09:00")],
      lastDate: addDays(today, 1),
    });
    const done = event({ id: "3", title: "Done", sessions: [at(-1, "09:00")] });
    const shown = buildAgenda(sources, [bingo, conference, done], now).days.flatMap((d) => d.items);
    assert.deepEqual(
      shown.map((i) => [i.listing.title, i.dates[0], i.sessions.length]),
      [
        ["Conference", today, 0],
        ["Tiki Bingo", today, 0],
      ],
    );
  });

  it("does not merge the same title on different dates", () => {
    const a = event({ id: "a", source: "luma", title: "Open Mic", sessions: [at(1, "19:00")] });
    const b = event({ id: "b", title: "Open Mic", sessions: [at(5, "19:00")] });
    assert.equal(buildAgenda(sources, [a, b], now).days.flatMap((d) => d.items).length, 2);
  });
});

describe("titleKey", () => {
  it("ignores a ticket site's bracketed suffix", () => {
    assert.equal(titleKey("HISTORY BOYS (CPT)"), titleKey("History Boys"));
    assert.equal(titleKey("WICKER (16LNS)"), "wicker");
    assert.notEqual(titleKey("Hamlet (in Afrikaans)"), titleKey("Hamlet (in English)"));
    assert.equal(titleKey("WILDWOOD (10-12PG L V)"), "wildwood");
    assert.notEqual(titleKey("Hamlet (in Afrikaans) tonight"), titleKey("Hamlet"));
  });
});

describe("sameVenue", () => {
  it("ignores generic words", () => {
    assert.ok(sameVenue("Baxter Theatre", "The Baxter Theatre Centre"));
    assert.ok(!sameVenue("City Hall, Cape Town", "Century City, Cape Town"));
    assert.ok(
      !sameVenue("Cape Town City Hall", "St George's Cathedral, Wale Street, Cape Town City Centre, Cape Town"),
    );
    assert.ok(!sameVenue("Artscape, Opera House, Cape Town", "Artscape, Arena, Cape Town"));
    assert.ok(!sameVenue("Woodstock Exchange", "Woodstock Brewery"));
    assert.ok(!sameVenue("Artscape Theatre", "Baxter Theatre"));
    assert.ok(!sameVenue("Cape Town", "Cape Town"));
    assert.ok(!sameVenue(null, "Baxter Theatre"));
  });

  it("matches the same Venue named at different lengths", () => {
    assert.ok(sameVenue("Artscape Opera House", "Artscape, Opera House, Cape Town"));
    assert.ok(sameVenue("Baxter Theatre", "The Pam Golding Theatre at The Baxter"));
    assert.ok(sameVenue("Kirstenbosch Garden", "Kirstenbosch, Cape Town"));
    assert.ok(sameVenue("Norval Foundation", "Norval Foundation Steenberg Western Cape"));
    assert.ok(!sameVenue("Artscape Opera House", "Concert Hall - Baxter Theatre Centre"));
  });
});

describe("renderMarkdown", () => {
  it("writes one entry per Event, with its link", () => {
    const agenda = buildAgenda(sources, [event({ title: "Jazz | Night", description: "Live jazz." })], now);
    const md = renderMarkdown(agenda, sources, now);
    assert.match(md, /^# Cape Town events, Tue 1 Dec to Mon 7 Dec/);
    assert.match(
      md,
      /## Thu 3 Dec\n\n- \*\*Jazz \/ Night\*\* \| 19:30 \| Venue\n {2}Live jazz\.\n {2}Quicket: https:\/\/example\.com\/1/,
    );
  });
});

describe("HTML agenda", () => {
  const page = (events: Event[]) => render(buildAgenda(sources, events, now), sources, [], now);

  it("shows both times on a single date and expires at the second session", () => {
    const second = at(0, "12:00");
    const html = page([event({ sessions: [at(0, "10:00"), second] })]);
    assert.match(html, /class="sessions">10:00 \+ 12:00</);
    assert.ok(html.includes(`data-last="${second}"`));
  });

  it("keeps a multi-day listing after its only published start", () => {
    const html = page([event({ sessions: [at(0, "10:00")], lastDate: addDays(today, 1) })]);
    assert.doesNotMatch(html, /<li[^>]+data-last=/);
  });

  it("counts a listing shown only in Still running", () => {
    assert.match(page([event({ sessions: nightly(-30, 40) })]), /id="event-count">1 event</);
  });
});

describe("whenLabel", () => {
  const label = (sessions: string[]) =>
    whenLabel(buildAgenda(sources, [event({ sessions })], now).days.flatMap((d) => d.items)[0]!);
  const hourly = (days: number, from: number, to: number) =>
    Array.from({ length: to - from + 1 }, (_, i) => at(days, `${String(from + i).padStart(2, "0")}:00`));

  it("lists up to 4 start times", () => {
    assert.equal(label(hourly(1, 10, 13)), "10:00 + 11:00 + 12:00 + 13:00");
  });

  it("shows more start times as a range, per day", () => {
    assert.equal(
      label([...hourly(1, 13, 20), ...hourly(2, 10, 20)]),
      "Wed 13:00-20:00 (8 times), Thu 10:00-20:00 (11 times)",
    );
  });
});
