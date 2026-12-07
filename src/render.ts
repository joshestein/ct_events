import { readFileSync } from "node:fs";
import type { Agenda, Item } from "./agenda.ts";
import {
  clock,
  dayLabel,
  marksLabel,
  placeLabel,
  priceLabel,
  shortDate,
  untilLabel,
  weekdayLong,
  whenLabel,
} from "./format.ts";
import { prefix } from "./text.ts";
import { HOUR, toLocalDate } from "./time.ts";
import type { ClientConfig, Snapshot, Source } from "./types.ts";

// Inlined so the page stays one file that writeAtomic swaps in whole
const style = readFileSync(new URL("./style.css", import.meta.url), "utf8");
const script = readFileSync(new URL("./client.js", import.meta.url), "utf8");

/** The timer runs daily. Older than a day and a bit means a failed run. */
const STALE_AFTER_HOURS = 26;
const SUMMARY_MAX = 160;

const escape = (s: string) =>
  s.replace(/[&<>"']/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[ch] ?? ch);

export function render(agenda: Agenda, sources: Source[], snapshots: (Snapshot | null)[], generatedAt: Date): string {
  const config: ClientConfig = {
    freshness: sources.map((s, i) => ({
      name: s.name,
      fetchedAt: snapshots[i]?.fetchedAt ?? null,
      reused: !!snapshots[i] && snapshots[i].fetchedAt !== generatedAt.toISOString(),
    })),
    staleAfterMs: STALE_AFTER_HOURS * HOUR,
  };
  const count =
    agenda.days.reduce((n, d) => n + d.items.length, 0) +
    agenda.datesOnly.length +
    agenda.ongoing.length +
    agenda.stillRunning.length;

  const days = agenda.days
    .map(
      ({ date, items }) => `
    <section class="day" data-date="${date}" data-label="${dayLabel(date)}">
      <h2><span class="big">${weekdayLong(date)}</span><span class="small">${shortDate(date)}</span></h2>
      <ol>${items.map(row).join("")}</ol>
    </section>`,
    )
    .join("");

  const datesOnly = agenda.datesOnly.length
    ? `<section class="day"><h2><span class="big">Dates only</span></h2><ol>${agenda.datesOnly.map(row).join("")}</ol></section>`
    : "";

  const ongoing = agenda.ongoing.length
    ? `
    <section class="day">
      <h2><span class="big">Ongoing</span><span class="small">New or Closing</span></h2>
      <ol>${agenda.ongoing.map(row).join("")}</ol>
    </section>`
    : "";

  const stillRunning = agenda.stillRunning.length
    ? `
    <section class="still">
      <h2>Still running</h2>
      <ul>${agenda.stillRunning
        .map(
          ({ listing }) =>
            `<li><a href="${escape(listing.url)}" target="_blank" rel="noopener">${escape(listing.title)}</a> <span class="meta">${escape(untilLabel(listing, agenda.from))}</span></li>`,
        )
        .join("")}</ul>
    </section>`
    : "";

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="robots" content="noindex">
<meta name="theme-color" content="#18181A">
<title>Cape Town this week</title>
<link rel="icon" href="data:image/svg+xml,<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 100 100'><text y='.9em' font-size='90'>🎟️</text></svg>">
<link rel="alternate" type="text/markdown" href="events.md">
<link rel="preconnect" href="https://fonts.googleapis.com">
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Crimson+Pro:wght@700&display=swap">
<style>
${style}</style>
</head>
<body>
<div class="wrap">
<header>
  <h1>Cape Town this week</h1>
  <p class="updated"><span id="event-count">${count} ${count === 1 ? "event" : "events"}</span>. Updated ${clock(generatedAt)}, ${dayLabel(agenda.from)}. <a href="events.md">events.md</a></p>
  <div class="stale" hidden></div>
</header>
<main>
${days}${datesOnly}${ongoing}${stillRunning}
</main>
</div>
<script type="application/json" id="config">${JSON.stringify(config).replaceAll("<", "\\u003c")}</script>
<script type="module">
${script}</script>
</body>
</html>
`;
}

function row(item: Item): string {
  const { listing } = item;
  const first = item.sessions[0];
  const last = item.sessions.at(-1);
  const meta = [placeLabel(listing), priceLabel(listing.price), listing.category].filter((s) => s !== null);
  const marks = marksLabel(item);
  const time = first ? clock(first) : "";
  const schedule = whenLabel(item);
  const expiresAt = last && toLocalDate(last) >= listing.lastDate ? last : null;
  return `
      <li class="${listing.soldOut ? "sold-out" : ""}"${expiresAt ? ` data-last="${expiresAt}"` : ""}>
        <span class="when">${first ? `<time datetime="${first}">${time}</time>` : ""}</span>
        <div class="what">
          <a class="name" href="${escape(listing.url)}" target="_blank" rel="noopener">${escape(listing.title)}</a>${marks.map((m) => ` <span class="mark">${m}</span>`).join("")}
          <div class="meta">${meta.map(escape).join(" · ")}</div>
          ${schedule && schedule !== time ? `<div class="sessions">${escape(schedule)}</div>` : ""}
          ${description(listing.description)}
          <div class="links">${listing.links.map((l) => `<a href="${escape(l.url)}" target="_blank" rel="noopener">${escape(l.name)}</a>`).join(" · ")}</div>
        </div>
        ${listing.image ? `<img src="${escape(listing.image)}" alt="" loading="lazy" decoding="async">` : ""}
      </li>`;
}

function description(text: string): string {
  if (!text) return "";
  if (Array.from(text).length <= SUMMARY_MAX) return `<p class="desc">${escape(text)}</p>`;
  const cut = prefix(text, SUMMARY_MAX).replace(/\s+\S*$/, "");
  return `<details class="desc"><summary>${escape(cut)}…</summary>${escape(text.slice(cut.length))}</details>`;
}
