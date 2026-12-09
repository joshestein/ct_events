# Cape Town events this week

All Upcoming Events in Cape Town on one static page at `joshstein.io/events/`, with the same data at `events.md` for an LLM to judge. The page does not filter or rank. A systemd timer rebuilds it each day at 05:00. Sources are configured in `src/adapters/index.ts`. Terms are in [CONTEXT.md](CONTEXT.md).

## Sources

- **Step 1:** Luma, Quicket, Baxter
- **Step 2:** Artscape, Zeitz MOCAA, Norval Foundation, Kirstenbosch, Galileo, Antique, Webtickets, Howler. Webtickets covers the Labia and Cape Town City Hall (Cape Philharmonic), so they have no adapter of their own. Magnet is dropped: it is a touring company, and its Cape Town shows are on the Baxter and Artscape listings. Meetup is dropped: its terms forbid scraping.
- **Later:**
  - Iziko: its posts are announcements with dates in free text, in many formats, so a parser would put Events on the wrong day.
  - Independent theatres: Theatre Arts (Observatory), Masque Theatre (Muizenberg), Kalk Bay Theatre. First check whether Quicket or Webtickets already list their shows.
- **Not used:** Computicket. Its event API needs a CSRF token and a JavaScript challenge, which is bot protection.

Quicket reads all pages of the official event list and filters on Cape Town locality. This release omits Quicket price and Sold Out. Baxter gives times as text, not Sessions. Webtickets lists only by province: a card is kept when its Venue names Cape Town, a suburb or a known Venue. Timed “From” cards show the first listed start. Once its date arrives, the adapter also reads booking times for today and the next day offered in the displayed calendar within the fetch window. Explicit date ranges are kept without inferred Sessions. Howler (festivals and club nights) searches its public Algolia index, which has no city field: a hit is kept when its venue names Cape Town or its address identifies the city or a distinctive Cape Town locality.

## Rules

- Online-only events are dropped. Sold Out Events stay. "Cape Town" is each Source's own filter.
- Two Events merge only when they come from different Sources and have the same title (ignoring recognized city tags and age ratings such as "(CPT)" and "(16LNS)"), a shared date and the same Venue. Baxter gives no Session times, so a date is the strictest match.
- New and Closing Runs and Ongoing Events get a full entry. Others show by title only.
- `events.md` descriptions stop at 200 characters. More than 4 start times in a day show as a range: "10:00-20:00 (11 times)".

## Quicket setup and cutover

Set `QUICKET_API_KEY` in the service environment or in a private `.env` in the project directory.
Before updating the running service, run this read-only check from the new checkout on the server with the same key and snapshot directory:

```sh
EVENTS_DATA_DIR=/var/lib/events node --env-file-if-exists=.env scripts/check-quicket.ts
```

Check the elapsed time against the service’s 15-minute limit and investigate missing events or sessions over the overlapping dates. Compare representative session starts and single-day fallback times with the public listings. The check leaves the last good snapshot intact. The daily job replaces it only after a complete successful refresh. If there is no date overlap, the check reports that coverage could not be verified.

## Local

```sh
pnpm install
pnpm start   # writes data/*.json, dist/index.html and dist/events.md
pnpm test
```

## VPS setup (once)

Install Node 24 and pnpm with Volta (`volta install node@24 pnpm`). systemd does not load Volta's PATH, so the unit sets it.

```sh
git clone https://github.com/joshestein/ct_events.git ~/events
(cd ~/events && pnpm install --frozen-lockfile --prod)
sudo mkdir -p /var/www/events && sudo chown $USER /var/www/events

sudo tee /etc/systemd/system/events.service >/dev/null <<EOF
[Unit]
Description=Fetch Cape Town events and render the dashboard
Wants=network-online.target
After=network-online.target

[Service]
Type=oneshot
# A oneshot has no start timeout. A hung request must not block the next day's run.
TimeoutStartSec=15min
User=$USER
WorkingDirectory=$HOME/events
Environment=PATH=$HOME/.volta/bin:/usr/local/bin:/usr/bin:/bin
# "-": a failed pull still runs the fetch with the current code
ExecStartPre=-/bin/sh scripts/update.sh
ExecStart=$HOME/.volta/bin/node src/main.ts
# /var/lib/events keeps the last good Snapshot per Source
StateDirectory=events
Environment=EVENTS_DATA_DIR=/var/lib/events
Environment=EVENTS_OUT_DIR=/var/www/events
EOF

sudo tee /etc/systemd/system/events.timer >/dev/null <<EOF
[Unit]
Description=Refresh the events dashboard daily

[Timer]
OnCalendar=*-*-* 05:00:00 Africa/Johannesburg
Persistent=true

[Install]
WantedBy=timers.target
EOF

sudo systemctl daemon-reload && sudo systemctl enable --now events.timer && sudo systemctl start events.service
```

Add the `/events` block to the `joshstein.io` site in `/etc/caddy/Caddyfile`, next to `/yoga` and `/surf`. Then run `sudo systemctl reload caddy`.

```caddy
redir /events /events/
handle_path /events/* {
    root * /var/www/events
    file_server
}
```

## Old data warning on the page

A Source's fetch failed, and the page shows its last good data. Find the error with `journalctl -u events.service -n 50`.
