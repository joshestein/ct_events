// Browser script. render.ts inlines it as a module, with a ClientConfig as JSON in #config.

/**
 * @param {string} selector
 * @param {ParentNode} [root]
 */
const $ = (selector, root = document) => {
  const el = root.querySelector(selector);
  if (!(el instanceof HTMLElement)) throw new Error(`No element for ${selector}`);
  return el;
};

/**
 * @param {string} selector
 * @param {ParentNode} [root]
 */
const $$ = (selector, root = document) =>
  [...root.querySelectorAll(selector)].filter((el) => el instanceof HTMLElement);

/** @type {import("./types.ts").ClientConfig} */
const config = JSON.parse($("#config").textContent ?? "");
const now = Date.now();
// As in time.ts. South Africa has no daylight saving.
const TIME_ZONE = "Africa/Johannesburg";
const DAY_MS = 24 * 60 * 60 * 1000;

// The page is built once a day, and a phone can show this tab again hours later. Reload then.
const RELOAD_AFTER_MS = 60 * 60 * 1000;
const reloadIfOld = () => {
  if (document.visibilityState === "visible" && Date.now() - now > RELOAD_AFTER_MS) location.reload();
};
document.addEventListener("visibilitychange", reloadIfOld);
window.addEventListener("pageshow", (event) => event.persisted && reloadIfOld());

const localDate = new Intl.DateTimeFormat("en-CA", { timeZone: TIME_ZONE }).format;
const when = new Intl.DateTimeFormat("en-GB", {
  timeZone: TIME_ZONE,
  weekday: "short",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
}).format;

// Drop Events whose last Session in the window has started since the build
$$("li[data-last]").forEach((li) => {
  if (Date.parse(li.dataset.last ?? "") < now) li.remove();
});
$$(".day").forEach((day) => {
  if (!day.querySelector("li")) day.remove();
});

const count = $$("main li").length;
$("#event-count").textContent = `${count} ${count === 1 ? "event" : "events"}`;

const today = localDate(now);
const tomorrow = localDate(now + DAY_MS);
$$(".day[data-date]").forEach((day) => {
  const rel = day.dataset.date === today ? "Today" : day.dataset.date === tomorrow ? "Tomorrow" : "";
  if (!rel) return;
  $(".big", day).textContent = rel;
  $(".small", day).textContent = day.dataset.label ?? "";
});

const stale = config.freshness.flatMap(({ name, fetchedAt, reused }) => {
  if (!fetchedAt) return [`${name}: no data yet`];
  const t = Date.parse(fetchedAt);
  return reused || now - t > config.staleAfterMs ? [`${name}: data from ${when(t)}`] : [];
});
const staleBox = $(".stale");
staleBox.hidden = stale.length === 0;
staleBox.replaceChildren(...stale.map((s) => Object.assign(document.createElement("p"), { textContent: s })));
