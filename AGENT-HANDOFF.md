# Agent handoff: Bleeding Heart Ministry (as of commit 7a98453, 2026-11-03)

Read this first. `README-HANDOFF.md` is an **older** handoff from the standalone-file era: its owner preferences (section 2), data rules (section 5) and Forecast Lab notes (section 6) still hold. Its parts on the password gate, the claude.ai War Room artifact and "next steps" are out of date. `server/DEPLOY.md` is current and describes every feature from the operator's side.

## What this is

An intelligence site for the nation **Bleeding_Heart** on **EarthMC, Terra Nostra world** (never Aurora). It uses the EarthMC API v4 at `https://api.earthmc.net/v4` and the Squaremap live map at `https://map.earthmc.net`.

- **Repo:** public on GitHub at `TiceHannemann/bleeding-heart-ministry`, branch `main`. Full git history is included in this zip.
- **Hosting:** the owner's Hostinger VPS, using Docker. `docker-compose.yml` builds straight from the GitHub repo. Rebuild with `docker compose --env-file /root/bh.env up -d --build`.
- **Secrets:** all secrets live only in `/root/bh.env` on the VPS: `EMC_KEY`, `EMC_PLAYER`, `CHAT_UPLOAD_TOKEN`, `WARROOM_KEY`, and later `ANTHROPIC_API_KEY`.
- **Access:** the site is **open** (no `MINISTRY_PASSWORD`), so anyone with the URL sees everything, including the Ledger and the War Room plan.

## Architecture

- **`app/earthmc-ruin-scanner.html`** is the whole client: one file of about 5,800 lines and 620 KB, holding all the ministries. Edit this file directly. There is no build step.
- **`server/`** is Node/Express (`server.js`). `collector.js` runs the HTML page itself in a headless Playwright persistent context. That page scans and archives into IndexedDB. The server passes its own data to the page as IndexedDB `meta` keys, and exports an archive for visitors (`client-sync.js`). The meta keys are: stats, frame, lastScan, ml, signals, finance, keyed, history, population, combat, tracks.
- **Server modules:**

  | File | What it does |
  |---|---|
  | `finance.js` | Player and quarter scans every few hours. Its `onPlayers` callback feeds the next module. |
  | `population.js` | Recruits, townless players, migration moves and corridors. |
  | `combat.js` | Kills from Discord exports (`deaths.js` parses "☠ Victim was killed by Killer"). Classifies conflicts as war, raid, hunting, skirmish, feud or incident, and players as hunter, feud or fighter. |
  | `warroom.js` | Shared marks for the War Room: waypoint, route, target, danger, rally, note. Read through `GET /api/warroom?rev=`; changed through `POST /api/warroom`, which needs sign-in or the `x-war-key` header. |
  | `keyed.js` | Features that use the EarthMC API key: mcMMO leaderboards, new-day events and the Ledger. |
  | `signals.js` | Discord chat read by Claude (`claude-opus-5-5`). Needs `ANTHROPIC_API_KEY`, which is not set yet. |
  | `history.js` | Holds the uploaded history of Terra Nostra. |

- **Tools:** `tools/` holds the owner's PC-side uploaders:
  - `discord-kills.js` extracts kills from exports and sends them.
  - `discord-digest.js` distils exports for the history.
  - `send-chat.ps1` and `send-history.ps1` upload chat and history.
- **Ministries in the HTML:**

  | Ministry | Pages |
  |---|---|
  | Attack | Ruin Hunter, Overclaim, War Room |
  | Intelligence | Nations, Movement, Briefing Room, Forecast Lab, Combat (`#rankings`) |
  | Finance | Markets, Property, Flows, Ledger |
  | Population | Recruits, Migration |

- **Adding a page:** update `MINISTRY`, `MINISTRY_HOME`, `PAGES`, `pageFromHash`, the nav, the CSS `only-` rules, the `render()` dispatch and the `drawMap()` layer. Watch top-level `const` ordering, because temporal dead zone errors break page load.
- **Map:** the globe is the default view. The world border (x −64512..64512, z −32256..32256) maps equirectangularly onto the whole sphere (`geoOf` and `mcOf`), and zoom goes toward the cursor.
- **Visual kit for the "what stands out" rows and table bars:** `vBar`, `vDiv`, `vCols`, `vHours`, `leadRow`, `chip`, `sparkSvg`, `meter`.
- **Releasable reports** omit three things:
  - sources and methods: Discord servers read, named players' movements, collection hours, the Forecast Lab record;
  - the Kingdom's own weak points and plans;
  - stance and hostility ratings, except declared enmity.

  They add an "Alliance" section instead.

## Running and testing (Windows, the owner's machine)

1. Run `cd server && npm install`. The tests use the installed Edge, since Playwright's bundled Chromium is not installed.
2. Run the end-to-end server test with:
   ```powershell
   $env:NODE_PATH="server\node_modules"; $env:BROWSER_CHANNEL="msedge"; node -r .\dev\use-edge.js tests\server-test.js
   ```
   It should print "no errors". The browser regression tests in `tests/` (`run-all.sh` lists them) run the same way. `deep-test` and `moves-test` print a harmless `TargetClosedError` at exit. `portal-test` needs `BH_GATE_PASSWORD`.
3. For a local preview, run `node dev/run-local.js` and open http://localhost:8790/gov. Run `node dev/shoot-pages.js out` to take full-page screenshots of every page.
4. Real data is **not** included: no scan archive, no kills, no history, no chat. They stay out of the public repo and live on the VPS volume (`/data`). The local preview starts empty and scans the live API.

## Owner's preferences

- **Communication:** the owner wants to see things working end to end, and prefers a recommendation to a list of options.
- **Design:** minimal, dark and Swiss. The owner is strongly against clutter, repetition and walls of numbers. Each page should lead with a visual "what stands out" row, and tables should carry bars.
- **Reports:** written as real government prose, with numbered sections and tables only in the annexes.
- **Do not:**
  - put keys or tokens in the repo, the browser, the archive or `/api/status`;
  - recommend Discord self-bots.

## Open items

- The owner still has to rebuild the VPS to pick up the last two commits (Population, Combat, War Room and the visual pass).
- The owner may add `WARROOM_KEY` to `/root/bh.env`.
- The owner needs to send kills with:
  ```bash
  node tools/discord-kills.js <exports> --send http://SITE:8080 --token <upload token>
  ```
- The history may not have been uploaded yet.
- Chat intelligence (`ANTHROPIC_API_KEY`) is deferred.
- Finance lead cards were checked only on test data, because there was no real player scan locally.
- Overclaim, the Briefing Room and the Ledger tables have not had the visual pass yet.
