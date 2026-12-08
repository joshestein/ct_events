import { mapLimit } from "../http.ts";
import type { Event, FetchContext, Source } from "../types.ts";
import { antique } from "./antique.ts";
import { artscape } from "./artscape.ts";
import { baxter } from "./baxter.ts";
import { galileo } from "./galileo.ts";
import { howler } from "./howler.ts";
import { kirstenbosch } from "./kirstenbosch.ts";
import { luma } from "./luma.ts";
import { norval } from "./norval.ts";
import { quicket } from "./quicket.ts";
import { webtickets } from "./webtickets.ts";
import { zeitz } from "./zeitz.ts";

/** Venues first: list order breaks ties when two Sources list the same Event */
export const sources: Source[] = [
  antique,
  artscape,
  baxter,
  galileo,
  kirstenbosch,
  norval,
  zeitz,
  webtickets,
  howler,
  luma,
  quicket,
];

/**
 * Every Event the Source lists, with its detail fields. `previous` is the last good Snapshot's Events: their
 * details are reused, so only new Events (or ones the Source asks to refresh) cost a request.
 */
export async function fetchSource(source: Source, ctx: FetchContext, previous: Event[]): Promise<Event[]> {
  const events = await source.list(ctx);
  // No Events at all means a changed page or API, not a quiet week. Keep the last good Snapshot.
  if (events.length === 0) throw new Error(`${source.name}: no events`);
  const { detail } = source;
  if (!detail) return events;

  const known = new Map(previous.map((e) => [e.id, e]));
  return mapLimit(events, 4, async (event) => {
    const prev = known.get(event.id);
    const cached: Partial<Event> | null =
      prev && !detail.refresh?.(event, ctx.window, prev)
        ? Object.fromEntries(detail.fields.map((field) => [field, prev[field]]))
        : null;
    return { ...event, ...(cached ?? (await detail.fetch(event))) };
  });
}
