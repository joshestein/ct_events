// Compare the first API fetch before enabling it on the daily server. Never writes the snapshot.
import { fetchSource } from "../src/adapters/index.ts";
import { quicket } from "../src/adapters/quicket.ts";
import { loadSnapshot } from "../src/store.ts";
import { addDays, fetchWindow, toLocalDate, UPCOMING_DAYS } from "../src/time.ts";

const dataDir = process.env.EVENTS_DATA_DIR ?? "data";
const previous = await loadSnapshot(dataDir, "quicket");
if (!previous) throw new Error("No previous Quicket snapshot for comparison");
const start = new Date();
const from = toLocalDate(start);
const fetched = toLocalDate(previous.fetchedAt);
const to = addDays(from < fetched ? from : fetched, UPCOMING_DAYS - 1);
const events = await fetchSource(quicket, { dataDir, window: fetchWindow(start) }, []);
console.log(`Fetched ${events.length} Cape Town events in ${Math.round((Date.now() - +start) / 1000)}s`);
if (to < from)
  throw new Error("Previous snapshot has no overlapping Upcoming dates; live coverage comparison unavailable");
console.log(`Comparing ${from} to ${to} against snapshot from ${previous.fetchedAt}`);
const byId = new Map(events.map((event) => [event.id, event]));
let compared = 0;
for (const old of previous.events) {
  if (old.firstDate > to || old.lastDate < from) continue;
  compared++;
  const current = byId.get(old.id);
  const missing = old.sessions.filter(
    (s) => Date.parse(s) >= +start && toLocalDate(s) <= to && !current?.sessions.includes(s),
  );
  if (!current || missing.length) {
    console.log(
      old.id,
      old.title,
      current ? `missing session starts: ${missing.join(", ")}` : "missing event",
      old.url,
    );
    process.exitCode = 1;
  }
}
console.log(`Compared ${compared} overlapping event records`);
