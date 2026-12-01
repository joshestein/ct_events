# Cape Town events this week

All Upcoming Events in Cape Town on one static page at `joshstein.io/events/`, with the same data at `events.md` for an LLM to judge. The page does not filter or rank. A systemd timer rebuilds it each day at 05:00. Terms are in [CONTEXT.md](CONTEXT.md).

## Sources

- **Step 1:** Luma, Quicket, Baxter
- **Step 2:** Meetup, Artscape, Magnet, Galileo, Kirstenbosch, Antique, Labia, Cape Philharmonic, Zeitz MOCAA, Iziko
- **Later:** Webtickets

## Rules

- Online-only events are dropped. Sold Out Events stay. "Cape Town" is each Source's own filter.
- Two Sources merge into one Event only when the title and a Session start are the same.
- New and Closing Runs and Ongoing Events get a full entry. Others show by title only.
- `events.md` descriptions stop at 300 characters.
