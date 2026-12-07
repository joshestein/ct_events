import { z } from "zod";
import { request } from "../http.ts";
import { DESCRIPTION_MAX, decodeEntities, htmlToText, truncate } from "../text.ts";
import { fromLocalDateTime } from "../time.ts";
import type { Event, Source } from "../types.ts";

// SANBI's WordPress. Each season of the Summer Sunset Concerts is one post with a table: a row per concert, with
// the artist, a dd/mm/yyyy date, and the start time in the description. Other Kirstenbosch posts give dates
// only in free text, so they are not read (see README "Sources").
const SEARCH =
  "https://www.sanbi.org/wp-json/wp/v2/event?search=summer%20sunset%20concerts&per_page=5&_fields=id,link,title,content";
const SERIES = "Kirstenbosch Summer Sunset Concert";

const Post = z.object({
  id: z.number(),
  link: z.string(),
  title: z.object({ rendered: z.string() }),
  content: z.object({ rendered: z.string() }),
});

export type SanbiPost = z.infer<typeof Post>;

export const kirstenbosch: Source = {
  id: "kirstenbosch",
  name: "Kirstenbosch",
  list: async () => {
    const events: Event[] = [];
    const seen = new Set<number>();
    for (let page = 1; ; page++) {
      const response = await request(`${SEARCH}&page=${page}`);
      const totalPages = response.headers.get("X-WP-TotalPages");
      if (!totalPages || !/^\d+$/.test(totalPages)) throw new Error("SANBI search returned no valid page count");
      for (const post of z.array(Post).parse(await response.json())) {
        // Search also matches posts that only mention the series.
        if (seen.has(post.id) || !/summer sunset concerts/i.test(decodeEntities(post.title.rendered))) continue;
        seen.add(post.id);
        events.push(...parseConcerts(post));
      }
      if (page >= Number(totalPages)) return events;
    }
  },
};

export function parseConcerts(post: SanbiPost): Event[] {
  const rows = post.content.rendered.split(/<tr[\s>]/).slice(1);
  return rows.flatMap((row) => {
    // Cell contents, after each <td ...> tag's attributes
    const [who = "", about = ""] = row
      .split(/<td\b/)
      .slice(1)
      .map((cell) => cell.slice(cell.indexOf(">") + 1));
    const nameAndDate = htmlToText(who);
    const date = /\b(\d{1,2})\s*\/\s*(\d{1,2})\s*\/\s*(\d{4})\b/.exec(nameAndDate);
    // The header row has no date
    if (!date) return [];
    const artist = nameAndDate.slice(0, date.index).trim();
    const description = htmlToText(about);
    const day = `${date[3]}-${date[2]!.padStart(2, "0")}-${date[1]!.padStart(2, "0")}`;
    // The wording varies ("music from 17:15", "take the stage at 17:15"), but the first time after the gate time
    // is the start
    const start = /\b(\d{1,2})[:h](\d{2})\b/.exec(description.replace(/gates? open at \d{1,2}[:h]\d{2}/i, ""));
    return [
      {
        id: `${post.id}-${day}`,
        source: "kirstenbosch",
        title: `${SERIES}: ${artist}`,
        venue: "Kirstenbosch Garden",
        area: "Newlands",
        sessions: start
          ? [new Date(fromLocalDateTime(`${day}T${start[1]!.padStart(2, "0")}:${start[2]}:00`)).toISOString()]
          : [],
        firstDate: day,
        lastDate: day,
        times: null,
        ongoing: false,
        price: null,
        soldOut: false,
        description: truncate(description, DESCRIPTION_MAX),
        category: "Music",
        url: post.link,
        image: null,
      } satisfies Event,
    ];
  });
}
