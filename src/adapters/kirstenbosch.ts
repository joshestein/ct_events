import { load } from "cheerio/slim";
import { z } from "zod";
import { request } from "../http.ts";
import { DESCRIPTION_MAX, decodeEntities, htmlToText, truncate } from "../text.ts";
import { fromLocalDateTime } from "../time.ts";
import type { Event, Source } from "../types.ts";

// SANBI's WordPress. Each season of the Summer Sunset Concerts is one post with a table: a row per concert, with
// the artist, a dd/mm/yyyy date, and the start time in the description. Only the newest season post is read:
// older seasons use other table formats. Other Kirstenbosch posts give dates only in free text, so they are not
// read (see README "Sources").
// With `search`, WordPress orders by relevance unless told to order by date.
const SEARCH =
  "https://www.sanbi.org/wp-json/wp/v2/event?search=summer%20sunset%20concerts&orderby=date&order=desc&per_page=5&_fields=id,link,title,content";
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
    for (let page = 1; ; page++) {
      const response = await request(`${SEARCH}&page=${page}`);
      const totalPages = response.headers.get("X-WP-TotalPages");
      if (!totalPages || !/^\d+$/.test(totalPages)) throw new Error("SANBI search returned no valid page count");
      // Search also matches posts that only mention the series. The first season post is the newest.
      const season = z
        .array(Post)
        .parse(await response.json())
        .find((post) => /summer sunset concerts/i.test(decodeEntities(post.title.rendered)));
      if (season) return parseConcerts(season);
      if (page >= Number(totalPages)) throw new Error("Kirstenbosch: no Summer Sunset Concerts post");
    }
  },
};

export function parseConcerts(post: SanbiPost): Event[] {
  const $ = load(post.content.rendered);
  return $("tr")
    .toArray()
    .flatMap((row, index) => {
      const cells = $(row).children("td");
      if (!cells.length) return [];
      const nameAndDate = htmlToText(cells.eq(0));
      const description = htmlToText(cells.eq(1));
      if (/^event name:?$/i.test(nameAndDate) && /^descriptions?:?$/i.test(description)) return [];
      const date = /\b(\d{1,2})\s*\/\s*(\d{1,2})\s*\/\s*(\d{4})\b/.exec(nameAndDate);
      if (!date) throw new Error(`Kirstenbosch: unreadable concert date in post ${post.id}, row ${index + 1}`);
      const artist = nameAndDate.slice(0, date.index).trim();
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
