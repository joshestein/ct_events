import type { Agenda, Item } from "./agenda.ts";
import { clock, dayLabel, marksLabel, placeLabel, priceLabel, untilLabel, whenLabel } from "./format.ts";
import { collapseSpace, truncate } from "./text.ts";
import type { Source } from "./types.ts";

/** See README "Rules": short descriptions keep the file near 40k tokens, inside LLM fetch limits */
const DESCRIPTION_MAX = 200;

/** events.md: the same Events as the page, as plain text for an LLM to read and judge */
export function renderMarkdown(agenda: Agenda, sources: Source[], generatedAt: Date): string {
  const lines = [
    `# Cape Town events, ${dayLabel(agenda.from)} to ${dayLabel(agenda.to)}`,
    "",
    `Updated ${clock(generatedAt)}, ${dayLabel(agenda.from)}. Sources: ${sources.map((s) => s.name).join(", ")}.`,
    "Each Event is listed once. Nothing is filtered or ranked.",
    "",
  ];

  for (const day of agenda.days) {
    lines.push(`## ${dayLabel(day.date)}`, "", ...day.items.flatMap(entry), "");
  }
  if (agenda.datesOnly.length) lines.push("## Dates only", "", ...agenda.datesOnly.flatMap(entry), "");
  if (agenda.ongoing.length) {
    lines.push("## Exhibitions and other Ongoing Events, New or Closing", "", ...agenda.ongoing.flatMap(entry), "");
  }
  if (agenda.stillRunning.length) {
    lines.push("## Still running", "");
    for (const { listing } of agenda.stillRunning) {
      lines.push(`- ${oneLine(listing.title)} (${untilLabel(listing, agenda.from)})`);
    }
    lines.push("");
  }
  return lines.join("\n");
}

function entry(item: Item): string[] {
  const { listing } = item;
  const head = [
    `**${listing.title}**`,
    whenLabel(item),
    placeLabel(listing),
    priceLabel(listing.price),
    listing.category,
    marksLabel(item).join(", "),
  ];
  const lines = [
    `- ${head
      .filter((s): s is string => !!s)
      .map(oneLine)
      .join(" | ")}`,
  ];
  if (listing.description) lines.push(`  ${truncate(oneLine(listing.description), DESCRIPTION_MAX)}`);
  lines.push(`  ${listing.links.map((l) => `${l.name}: ${l.url}`).join(" ")}`);
  return lines;
}

const oneLine = (s: string) => collapseSpace(s).replaceAll("|", "/");
