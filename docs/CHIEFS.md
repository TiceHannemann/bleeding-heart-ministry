# Chief briefs — the read-only feed for the ministry chiefs

The owner runs four "chiefs" — Intelligence, Attack, Finance, Population — on his own machine (Hermes
Agent, hourly). Each one talks to him on Telegram in a fixed persona and argues with him when he
pushes back. This document specifies **the only thing the server has to provide for them**: a compact,
computed brief per ministry. Nothing else in this repository changes.

The chiefs themselves are **not** built here. Do not add model calls to this server.

## The constraint that drives the whole design

The owner's full intel history is roughly **830,000 tokens** (3.3 M characters across 246 items). It
does not fit in any context window, and reading it four times per hour costs real money. Every chief
therefore reads a **digest of at most 3,000 bytes**, produced here, once.

**Enforce that cap in code.** If the brief grows past it, drop the least important entries, not the
cap. A brief that is 30 KB is a design failure even if it is correct.

## What to add

1. **`server/chiefs.js`** — a module that computes a brief from data the server already holds.
   Pure computation. **No EarthMC API calls** (the collector already made them), no re-scan, no model.
2. **One route** in `server/server.js`:

```
GET /api/chief/:ministry      ministry ∈ attack | intel | finance | population
header: x-chief-token: <CHIEF_READ_TOKEN>
```

3. **`CHIEF_READ_TOKEN`** in `/root/bh.env` on the VPS — a secret, never in the repo. Check it the
   same way `chatTokenOk()` already checks `CHAT_UPLOAD_TOKEN` (length compare, then
  `crypto.timingSafeEqual`). Missing or wrong token → `403` with a clear message. If the variable is
   unset, the route returns `503` and says so — it must never fall open, and must never fall back to
   the password session.
4. A line in `server/DEPLOY.md` and in `/root/bh.env` documentation naming `CHIEF_READ_TOKEN`.

## Response shape

Exactly this, for every ministry. Facts only — the persona supplies the voice.

```jsonc
{
  "ministry":   "intel",
  "at":         1796292313395,          // ms, when computed
  "window_hours": 24,
  "stale":      false,                  // true if the underlying scan is older than 2 hours
  "headline":   "One line. What changed that matters.",
  "changed": [                          // max 5, most consequential first
    { "what": "telegraphic fact",
      "so_what": "why a minister would care",
      "confidence": "low | moderate | high" }
  ],
  "extremes": [                         // max 3; ONLY numbers that are extreme or undeniable
    { "metric": "towns_lost", "value": 3, "why_extreme": "three in one day, the worst since 12 Nov" }
  ],
  "unknowns": [                         // max 3; what the chief must NOT pretend to know
    "No player scan since 09:40Z."
  ]
}
```

`headline`, `changed`, `extremes` and `unknowns` are all required. Empty arrays are correct and
normal — a quiet day should return `"changed": []`, not an invented observation.

## What each ministry's brief is built from

Use what the modules already expose. Do not add scans.

| Ministry | Read from | `changed` is about |
|---|---|---|
| **intel** | `SIG.events()`, `STATUS().signals`, collector manifest `events24h` | alliances, enmities, wars, denouncements, mergers, leadership changes — the last 24 h, most consequential first |
| **attack** | `collector.status()`, the latest `lastScan` frame, `COMBAT.status()` / `snapshot`, `WAR.read()` | towns about to ruin, overclaim candidates, war-room targets and leases, combat tempo, threats to the home nation |
| **finance** | `FIN.status()`, `inferFlows()`, `KEYED.ledger()` | only swings that are plainly extreme (a nation's balance collapsing, a market moving far outside its usual band) — gold amounts belong here only when they are the story |
| **population** | `POP.status()`, `population` meta, `status()` on the scan | towns lost, players leaving, migration corridors opening, recruitment surges |

`stats`, `frame`, `lastScan`, `ml`, `signals`, `stats`, `keyed`, `history`, `population`, `combat` and
`tracks` are the meta keys already hydrated for the page — the same data is available to the server.

## Hard rules

- **No sources and methods.** No Discord channel names, no server names, no message ids, no named players' movements, no scan times beyond a coarse freshness flag. This text is pasted into the owner's phone and may end up in a releasable report; that rule in `AGENT-HANDOFF.md` sections "Releasable reports omit" applies here.
- **No walls of numbers.** A number appears only in `extremes`, only when it is extreme or undeniable, and always with a `why_extreme`. Otherwise the chief is told to speak in words.
- **Never invent.** If a module has no data, put the fact in `unknowns` and leave the array empty. A confident brief built on a missing scan is worse than an empty one.
- **Deterministic.** Same inputs, same output. No randomness, no model.
- **Cheap.** The route must answer in well under a second and must not touch the network.
- **Read-only.** No mutation of any store, no `collector.refresh()`.

## Home when the Kingdom is a free town, not a nation

`HOME_NATION` names a nation and drives `sides()` — allies, enemies, and the `tie()` weighting that
decides what matters. **The Kingdom currently has no nation.** Ivory_Bay is a free town: three
residents, 36 of 36 claim blocks, no nation bonus, and no other town within three chunks. Setting
`HOME_NATION=Ivory_Bay` would not work — it is a town name, it will match no nation, and the brief
would keep reporting `known: false` while looking configured.

So the brief needs a second, weaker notion of home:

```
HOME_TOWN=Ivory_Bay        # env, alongside HOME_NATION; either or both may be set
```

When `HOME_NATION` is unset and `HOME_TOWN` is set, build the brief around the town:

- **Relevance by proximity, not alliance.** A town's `coordinates.homeBlock` is in chunks (16 blocks
  each). Treat a town as *near* when its homeBlock is within **24 chunks** (about 384 blocks) of
  Ivory_Bay's, and *regional* within 96 chunks. Rank `changed` by that distance first, then by
  importance.
- **`tie()` must degrade honestly.** With no nation there are no allies or enemies; do not invent
  them, do not treat everyone as neutral-and-irrelevant either. Weight a near town's event above a
  distant one, and say nothing about alliances at all.
- **Ivory_Bay's own exposure is the headline when it moves.** From its town object report:
  `status.isOverClaimed`, `status.isRuined`, `stats.numTownBlocks` against `stats.maxTownBlocks`
  (full is 36/36 — there is no headroom), `stats.numResidents`, and `timestamps.lastOnline` for the
  residents. A resident going quiet for 42 days is the ruin clock starting.
- **Watch the empty region.** Towns appearing, growing or dying inside the 24-chunk radius is the
  only territorial news that concerns a free town. The rest of the world is context.
- **`unknowns` says it once, plainly:** "The Kingdom holds no nation, so there are no allies or
  enemies to weigh." Do not repeat it on every item.

Nothing else changes: same response shape, same 3,000-byte cap, same no-model rule, same
fail-closed auth.

## Failure behaviour

| Situation | Response |
|---|---|
| `CHIEF_READ_TOKEN` unset | `503`, message says the read token is not configured |
| Wrong or missing `x-chief-token` | `403`, same wording style as the chat-token rejection |
| Unknown ministry | `404` |
| Underlying scan older than 2 h | `200` with `"stale": true` and an entry in `unknowns` |
| A module threw | `200`, that ministry's fields empty, reason in `unknowns` |

## Acceptance test

```bash
for m in intel attack finance population; do
  curl -sS -H "x-chief-token: $CHIEF_READ_TOKEN" \
    "http://31.220.63.12:8080/api/chief/$m" -o /tmp/$m.json -w "$m -> http=%{http_code} bytes=%{size_download}\n"
  python -c "import json;d=json.load(open('/tmp/$m.json'));print('   ', d['headline'])"
done
```

Every ministry must return `http=200`, **under 3,000 bytes**, valid JSON, and a `headline`. Add a test
in `tests/` that asserts the byte cap and that an unset token yields `503` rather than an open door.

## How the owner's side consumes it

Each chief is a Hermes cron job on the PC. It fetches its own endpoint, then writes 3–6 sentences in
its persona. Nothing about that depends on this repository beyond the contract above.

```
set -a; . "$LOCALAPPDATA/hermes/.env"; set +a
curl -sS -H "x-chief-token: $CHIEF_READ_TOKEN" "$BH_SERVER/api/chief/intel"
```
