export type SourceId =
  | "antique"
  | "artscape"
  | "baxter"
  | "galileo"
  | "howler"
  | "kirstenbosch"
  | "luma"
  | "norval"
  | "quicket"
  | "webtickets"
  | "zeitz";

/** See CONTEXT.md "Event" */
export type Event = {
  /** Unique inside its Source */
  id: string;
  source: SourceId;
  title: string;
  /** null when the Source does not name the Venue */
  venue: string | null;
  /** Suburb, when the Source gives it */
  area: string | null;
  /** Known Session starts, UTC ISO 8601 ("2026-12-04T17:30:00.000Z"). Empty when the Source gives only dates. */
  sessions: string[];
  /** Local dates ("2026-12-04") of the whole Event, also outside the Upcoming window */
  firstDate: string;
  lastDate: string;
  /** Free-text times when the Source gives no Sessions, such as "20:15. Saturday Matinee: 15:00" */
  times: string | null;
  ongoing: boolean;
  /** Rand. A null maximum means a starting price. */
  price: { min: number; max: number | null } | null;
  soldOut: boolean;
  /** When present, the agenda derives Sold Out from the Upcoming Session starts. */
  soldOutBySession?: Record<string, boolean>;
  /** Plain text */
  description: string;
  /** As the Source gives it. Shown, never filtered on. */
  category: string | null;
  url: string;
  image: string | null;
};

export type Snapshot = {
  fetchedAt: string;
  events: Event[];
};

export type TimeWindow = { from: Date; to: Date };

export type FetchContext = {
  window: TimeWindow;
  /** For state an adapter keeps between runs */
  dataDir: string;
};

export type Source = {
  id: SourceId;
  name: string;
  /** Every Event the Source lists, also outside the window. The page picks the Upcoming ones at render time. */
  list: (ctx: FetchContext) => Promise<Event[]>;
  /**
   * Fields that only an Event's own page has. They are read for a new Event, then reused from the last
   * Snapshot, unless `refresh` says to read them again.
   */
  detail?: {
    fields: readonly (keyof Event)[];
    fetch: (event: Event) => Promise<Partial<Event>>;
    refresh?: (event: Event, window: TimeWindow, previous: Event) => boolean;
  };
};

/** One Event as shown, after merging duplicates from other Sources */
export type Listing = Event & { links: { source: SourceId; name: string; url: string }[] };

/** Server values the browser script reads from the page's #config JSON */
export type ClientConfig = {
  freshness: { name: string; fetchedAt: string | null; reused: boolean }[];
  staleAfterMs: number;
};
