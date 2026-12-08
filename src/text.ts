import { load, type CheerioAPI } from "cheerio/slim";
import type { Event } from "./types.ts";

/** Cap on a stored description. The page and events.md cut it shorter. */
export const DESCRIPTION_MAX = 2000;

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };

export function decodeEntities(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (match, code: string) => {
    if (code[0] === "#") {
      const n = code[1] === "x" || code[1] === "X" ? parseInt(code.slice(2), 16) : parseInt(code.slice(1), 10);
      return Number.isNaN(n) || n > 0x10ffff ? match : String.fromCodePoint(n);
    }
    return ENTITIES[code.toLowerCase()] ?? match;
  });
}

/** Readable text from HTML or a selected subtree, preserving spaces between blocks. */
export function htmlToText(html: string | ReturnType<CheerioAPI>): string {
  const root = typeof html === "string" ? load(html).root() : html.clone();
  root.find("script, style").remove();
  root.find("br").replaceWith(" ");
  root.find("p, div, li, ul, ol, h1, h2, h3, h4, h5, h6").before(" ").after(" ");
  return collapseSpace(root.text());
}

export const collapseSpace = (s: string) => s.replace(/\s+/g, " ").trim();

/** The first `max` code points. String.slice counts UTF-16 units and can split an emoji. */
export function prefix(s: string, max: number): string {
  return Array.from(s).slice(0, max).join("");
}

/** Cut at a word boundary and add an ellipsis */
export function truncate(s: string, max: number): string {
  if (Array.from(s).length <= max) return s;
  const cut = prefix(s, max - 1);
  const space = cut.lastIndexOf(" ");
  return `${(space > cut.length * 0.6 ? cut.slice(0, space) : cut).replace(/[\s,.;:–-]+$/, "")}…`;
}

/** Key for the strict duplicate match: case, accents, punctuation and spacing do not count */
export function normaliseTitle(title: string): string {
  return title
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

/** "Price: R180 - R200" -> 180 to 200. "Free" -> 0. */
export function parsePrice(text: string): Event["price"] {
  const amounts = [...text.matchAll(/R\s?(\d[\d\s,]*(?:\.\d+)?)/g)].map(([, n]) => Number(n!.replace(/[\s,]/g, "")));
  if (amounts.length === 1 && /^\s*from\b/i.test(text)) return { min: amounts[0]!, max: null };
  if (amounts.length) return { min: Math.min(...amounts), max: Math.max(...amounts) };
  return /\bfree\b/i.test(text) ? { min: 0, max: 0 } : null;
}
