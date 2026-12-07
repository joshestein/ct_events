import { join } from "node:path";
import { fetchSource, sources } from "./adapters/index.ts";
import { buildAgenda } from "./agenda.ts";
import { renderMarkdown } from "./markdown.ts";
import { render } from "./render.ts";
import { loadSnapshot, saveSnapshot, writeAtomic } from "./store.ts";
import { DAY, UPCOMING_DAYS } from "./time.ts";
import type { Snapshot } from "./types.ts";

try {
  process.loadEnvFile();
} catch (err) {
  if (!(err instanceof Error && "code" in err && err.code === "ENOENT")) throw err;
}

const dataDir = process.env.EVENTS_DATA_DIR ?? "data";
const outDir = process.env.EVENTS_OUT_DIR ?? "dist";

const now = new Date();
// One day more than Upcoming: a Snapshot is used until the next run
const window = { from: now, to: new Date(now.getTime() + (UPCOMING_DAYS + 1) * DAY) };

let failed = false;
const snapshots = await Promise.all(
  sources.map(async (source): Promise<Snapshot | null> => {
    const previous = await loadSnapshot(dataDir, source.id);
    try {
      const snapshot = {
        fetchedAt: now.toISOString(),
        events: await fetchSource(source, { window, dataDir }, previous?.events ?? []),
      };
      await saveSnapshot(dataDir, source.id, snapshot);
      console.log(`${source.name}: ${snapshot.events.length} events`);
      return snapshot;
    } catch (err) {
      console.error(`${source.name}: update failed, keeping last good data`, err);
      failed = true;
      return previous;
    }
  }),
);

const agenda = buildAgenda(
  sources,
  snapshots.flatMap((s) => s?.events ?? []),
  now,
);
await writeAtomic(join(outDir, "index.html"), render(agenda, sources, snapshots, now));
await writeAtomic(join(outDir, "events.md"), renderMarkdown(agenda, sources, now));
console.log(`Wrote ${outDir}/index.html and events.md`);

// Non-zero exit marks the systemd run as failed, so `systemctl status` shows a broken adapter
if (failed) process.exitCode = 1;
