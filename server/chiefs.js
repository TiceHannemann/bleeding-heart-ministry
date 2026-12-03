// Chief briefs: the read-only feed for the four ministry chiefs (docs/CHIEFS.md). The chiefs live on the owner's own
// machine and talk to him in their own voice; this module only supplies facts, computed from what the server already
// holds, at most 3,000 bytes per ministry. No EarthMC requests, no scans, no model, nothing written anywhere.
//
// Most of the picture is in the modules (signals, finance, population, combat, the War Room). The rest (the event log
// of ruins, defections and changes of alliance, and every nation's recent history) lives in the page the collector
// runs and reaches the server only inside the visitors' archive (archive.json.gz). That file is read as it unzips,
// keeping only the last eight days of events and of each nation's series, once per new archive, so a brief costs
// neither the memory of the whole archive nor more than a lookup when a chief asks.
//
// Hard rules from the specification: no sources or methods (no servers, channels, message ids, named players'
// movements or scan times), numbers only where they are extreme and say why, nothing invented (a gap goes under
// "unknowns"), the same inputs give the same output.
const fs = require("fs");
const zlib = require("zlib");
const crypto = require("crypto");
const path = require("path");

const DAY = 864e5, HOUR = 36e5, WINDOW = 24 * HOUR, CAP = 3000, STALE = 2 * HOUR, KEEP = 8 * DAY;
const MINISTRIES = ["attack", "intel", "finance", "population"];

/* ---------- reading the archive without holding it ---------- */
// A small JSON lexer walks the text as it is unzipped and hands over only the top-level parts asked for: whole
// (want[key] = "whole"), one array element at a time (want[key] = element => ...), or field by field (want[key] = a
// further want, for an object such as the last scan). Everything else streams past.
function readArchive(file, want) {
  return new Promise((resolve, reject) => {
    const out = {};
    let depth = 0, inStr = false, esc = false, keyBuf = "", keyFrom = 0, buf = [], from = -1;
    // one context per object whose keys are being read: the top level, and each part asked for field by field.
    // st: 0 key expected, 1 in key, 2 colon expected, 3 value expected, 4 in value, 5 in array (between elements), 6 in element
    let cx = { base:1, want, out, st:0, key:"", spec:null }; const stack = [];
    const endValue = text => { if (cx.spec === "whole") { try { cx.out[cx.key] = JSON.parse(text); } catch {} } cx.spec = null; buf = []; from = -1; };
    const endElement = text => { try { cx.spec(JSON.parse(text)); } catch {} buf = []; from = -1; };
    const src = fs.createReadStream(file), gun = zlib.createGunzip();
    src.on("error", reject); gun.on("error", reject);
    gun.setEncoding("utf8");
    gun.on("data", s => {
      if (from >= 0) from = 0; if (cx.st === 1) keyFrom = 0;
      for (let i = 0; i < s.length; i++) {
        const c = s.charCodeAt(i);
        if (inStr) {
          if (esc) esc = false; else if (c === 92) esc = true;
          else if (c === 34) { inStr = false; if (cx.st === 1) { cx.key = keyBuf + s.slice(keyFrom, i); cx.st = 2; } }
          continue;
        }
        if (c === 32 || c === 10 || c === 13 || c === 9) continue;
        if (cx.st === 3) {
          const spec = cx.want[cx.key] ?? null; cx.spec = spec;
          if (typeof spec === "function" && c === 91) cx.st = 5;
          else if (spec && typeof spec === "object" && c === 123) {
            cx.st = 4; const o = cx.out[cx.key] = {}; stack.push(cx);
            depth++; cx = { base:depth, want:spec, out:o, st:0, key:"", spec:null }; continue;
          } else { cx.st = 4; if (spec === "whole") from = i; }
        } else if (cx.st === 5 && c !== 44 && c !== 93) { cx.st = 6; from = i; }
        if (c === 34) { inStr = true; if (depth === cx.base && cx.st === 0) { cx.st = 1; keyBuf = ""; keyFrom = i + 1; } continue; }
        if (c === 123 || c === 91) { depth++; continue; }
        if (c === 125 || c === 93) {
          depth--;
          if (depth === cx.base && c === 93 && (cx.st === 5 || cx.st === 6)) { if (cx.st === 6) endElement(buf.join("") + s.slice(from, i)); cx.st = 4; }
          else if (depth === cx.base - 1) { if (cx.st === 4) endValue(buf.join("") + (from >= 0 ? s.slice(from, i) : "")); if (stack.length) cx = stack.pop(); }
          continue;
        }
        if (c === 58 && depth === cx.base && cx.st === 2) { cx.st = 3; continue; }
        if (c === 44) {
          if (depth === cx.base && cx.st === 4) { endValue(buf.join("") + (from >= 0 ? s.slice(from, i) : "")); cx.st = 0; }
          else if (depth === cx.base + 1 && cx.st === 6) { endElement(buf.join("") + s.slice(from, i)); cx.st = 5; }
        }
      }
      if (from >= 0) buf.push(s.slice(from));
      if (cx.st === 1) keyBuf += s.slice(keyFrom);
    });
    gun.on("end", () => resolve(out));
    src.pipe(gun);
  });
}

// what the briefs need from the archive, kept until the next archive replaces it. With a home town (a Kingdom without
// a nation) it also keeps that town and its region from the last scan: each town's home block, claims and limit, its
// residents' last logins, and the daily frame from about a day before, to see what moved
const REGION = 96, NEAR = 24; // chunks between home blocks
function archiveCache(file, version, homeTown) {
  const C = { v:undefined, data:null, err:null, loading:null };
  async function load() {
    const now = Date.now(), since = now - KEEP, events = [], series = new Map(), town = homeTown(), all = [];
    let hb = null, prev = null;
    const want = {
      frame:"whole",
      events:e => { if (e && typeof e.at === "number" && e.at >= since && typeof e.type === "string") events.push(e); },
      series:s => { if (s?.name && Array.isArray(s.pts)) { const pts = s.pts.filter(p => Array.isArray(p) && p[0] >= since); if (pts.length) series.set(s.name, pts); } },
    };
    if (town) Object.assign(want, {
      lastScan:{ details:t => {
        const h = t?.coordinates?.homeBlock; if (!t?.name || !Array.isArray(h)) return;
        all.push({ n:t.name, hb:[+h[0], +h[1]], b:t.stats?.numTownBlocks ?? null, max:t.stats?.maxTownBlocks ?? t.stats?.maxClaims ?? null, res:t.stats?.numResidents ?? (t.residents || []).length,
          ru:!!t.status?.isRuined, oc:!!t.status?.isOverClaimed, people:[...new Set([t.mayor?.name, ...(t.residents || []).map(r => typeof r === "string" ? r : r?.name)].filter(Boolean))] });
        if (t.name.toLowerCase() === town.toLowerCase()) hb = [+h[0], +h[1]];
      }, lastOnline:"whole" },
      // the daily frame nearest a day ago, its towns within the region only (the last scan comes first in the archive)
      frames:f => { if (!hb || !f?.t || !f.at || f.at > now - 12 * HOUR || (prev && Math.abs(prev.at - (now - DAY)) <= Math.abs(f.at - (now - DAY)))) return;
        prev = { at:f.at, t:Object.fromEntries(Object.entries(f.t).filter(([, v]) => v.x != null && Math.hypot(v.x / 16 - hb[0], v.z / 16 - hb[1]) <= REGION)) }; },
    });
    const got = await readArchive(file, want);
    let T = null;
    if (town) {
      const home = all.find(t => t.n.toLowerCase() === town.toLowerCase()) || null, lo = got.lastScan?.lastOnline || {};
      const region = home ? all.map(t => ({ ...t, d:Math.hypot(t.hb[0] - home.hb[0], t.hb[1] - home.hb[1]) })).filter(t => t.d <= REGION && t !== home) : [];
      // a town falls when its most recent login is older than the purge limit; only the region's are kept
      const lastOf = t => { const ls = t.people.map(p => lo[p]).filter(v => typeof v === "number"); return ls.length ? Math.max(...ls) : null; };
      T = { name:town, prev, home:home && { ...home, d:0, last:lastOf(home), logins:home.people.map(p => lo[p]).filter(v => typeof v === "number").sort((a, b) => b - a) },
        region:region.map(t => ({ n:t.n, d:t.d, b:t.b, max:t.max, ru:t.ru, oc:t.oc, last:lastOf(t) })) };
    }
    return { relations:got.frame?.n || null, events:events.sort((a, b) => a.at - b.at), series, town:T };
  }
  // a new archive is read in the background; the first request after boot waits for it
  return async function get() {
    const v = version() + "|" + (homeTown() || "");
    if (C.v === v && (C.data || C.err)) return C;
    if (!C.loading) C.loading = (fs.existsSync(file) ? load() : Promise.reject(new Error("no archive yet")))
      .then(d => Object.assign(C, { v, data:d, err:null }), e => Object.assign(C, { v, data:null, err:e.message })).finally(() => { C.loading = null; });
    if (C.data || C.err) return C;
    await C.loading; return C;
  };
}

/* ---------- writing ---------- */
// counts in words, larger quantities in round terms: numbers belong in "extremes" only
const NUM = ["no", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten"];
const few = n => n <= 10 ? NUM[n] : n < 20 ? "more than ten" : n < 100 ? "dozens of" : "hundreds of";
const count = (n, w, ws = w + "s") => `${few(n)} ${n === 1 ? w : ws}`;
const Cap = s => s.charAt(0).toUpperCase() + s.slice(1);
// a sentence cut to length at a clause or a word, never mid-word
function clip(s, n) {
  s = String(s || "").replace(/\s+/g, " ").trim().replace(/\.$/, "");
  if (s.length <= n) return s;
  const cut = s.slice(0, n - 1), at = Math.max(cut.lastIndexOf(", "), cut.lastIndexOf("; "));
  return (at > n * 0.5 ? cut.slice(0, at) : cut.slice(0, cut.lastIndexOf(" ") > 0 ? cut.lastIndexOf(" ") : n - 1)) + "…";
}
const share = r => r >= 2 ? "more than doubled" : r >= 1.5 ? "rose by half or more" : r >= 1.33 ? "rose by more than a third" : r >= 1.25 ? "rose by more than a quarter"
  : r <= 0.25 ? "fell by three quarters or more" : r <= 0.5 ? "halved or worse" : r <= 0.67 ? "fell by more than a third" : r <= 0.75 ? "fell by more than a quarter" : r > 1 ? "rose sharply" : "fell sharply";

// the cap is enforced here: the least important entries go first, never the cap
function fit(b) {
  const size = () => Buffer.byteLength(JSON.stringify(b));
  b.headline = clip(b.headline, 200);
  for (const x of b.changed) { x.what = clip(x.what, 180); x.so_what = clip(x.so_what, 160); }
  for (const x of b.extremes) x.why_extreme = clip(x.why_extreme, 160);
  b.unknowns = b.unknowns.map(u => clip(u, 160) + ".");
  while (size() > CAP) {
    if (b.changed.length > 2) b.changed.pop();
    else if (b.extremes.length > 1) b.extremes.pop();
    else if (b.unknowns.length > 1) b.unknowns.pop();
    else if (b.changed.length) b.changed.pop();
    else if (b.extremes.length) b.extremes.pop();
    else if (b.unknowns.length) b.unknowns.pop();
    else { b.headline = clip(b.headline, 100); break; }
  }
  return b;
}

/* ---------- shared facts ---------- */
const at24 = (pts, now) => { let best = null; for (const p of pts) if (p[0] <= now - WINDOW + 3 * HOUR) best = p; return best && p0Ok(best, now) ? best : null; };
const p0Ok = (p, now) => p[0] >= now - WINDOW - 6 * HOUR;
const last = pts => pts[pts.length - 1];
const S = { a30:1, towns:4, falling:9, take:10, dHQ:11 }; // the series' columns (the page's nationPoint)

// home: the Kingdom's nation (HOME_NATION, else the page's own setting). A Kingdom without a nation names its town
// instead (HOME_TOWN, used only while HOME_NATION is unset): then there are no allies or enemies, and nearness decides
const homeTown = () => !process.env.HOME_NATION && process.env.HOME_TOWN ? process.env.HOME_TOWN.trim() : null;
const NO_NATION = "The Kingdom holds no nation, so there are no allies or enemies to weigh";
function context(D, now) {
  const st = D.collector.status(), manifest = latestManifest(D.runsDir), town = homeTown();
  const home = process.env.HOME_NATION || (town ? null : manifest?.home) || null;
  return { st, home, town, stale:!st.lastOk || now - st.lastOk > STALE, manifest };
}
function latestManifest(dir) {
  try { const r = fs.readdirSync(dir).filter(d => /^\d{8}T\d{4}Z$/.test(d)).sort().pop(); return r ? JSON.parse(fs.readFileSync(path.join(dir, r, "manifest.json"), "utf8")) : null; } catch { return null; }
}
// how a nation stands to the Kingdom, from the server's own alliance lists
function sides(A, home) {
  const rel = A?.data?.relations, h = home && rel?.[home];
  const allies = new Set([...(h?.al || []), ...Object.entries(rel || {}).filter(([, v]) => (v.al || []).includes(home)).map(([k]) => k)]);
  const enemies = new Set([...(h?.en || []), ...Object.entries(rel || {}).filter(([, v]) => (v.en || []).includes(home)).map(([k]) => k)]);
  return { known:!!h, ally:n => allies.has(n), enemy:n => enemies.has(n), ours:n => n === home || allies.has(n) };
}
const staleNote = "The latest scan is more than two hours old, so the server's own figures may be behind";

/* ---------- Intelligence: diplomacy, the last day ---------- */
const DIPLO = ["alliance", "non_aggression_pact", "war_or_hostility", "peace_or_truce", "merger_or_annexation", "leadership_or_internal", "raid_or_attack_plan", "sanctions_or_trade"];
function effect(s) {
  if (s.relation) return s.relation;
  if (s.type === "war_or_hostility" || s.type === "raid_or_attack_plan") return "hostile";
  const ended = /\b(left|leav|ended|terminat|withdr|broke|dissolv|cut|exit|sever|expel)/i.test(s.summary || "");
  return s.type === "alliance" ? (ended ? "ended" : "formed") : s.type === "non_aggression_pact" ? (ended ? "ended" : "pact") : s.type === "peace_or_truce" ? "peace" : null;
}
const WHY = { hostile:"a new hostile pair; either side may now look for allies", ended:"an alliance has broken, and its members are open to new alignments",
  formed:"a new alliance shifts the balance between the blocs", pact:"the two have agreed not to fight each other", peace:"a conflict is winding down",
  leadership_or_internal:"new leadership can change a nation's direction", merger_or_annexation:"one nation takes in another's land and people",
  raid_or_attack_plan:"an attack is being planned or carried out", sanctions_or_trade:"trade between them is under pressure" };
const EVENT = {
  ally_add:e => [`${e.ns[0]} allied with ${e.who}`, "formed", 3], ally_drop:e => [`${e.ns[0]} ended its alliance with ${e.who}`, "ended", 3],
  enemy_add:e => [`${e.ns[0]} declared ${e.who} an enemy`, "hostile", 4], enemy_drop:e => [`${e.ns[0]} withdrew its enmity toward ${e.who}`, "peace", 2],
  leader_change:e => [`Leadership of ${e.ns[0]} changed hands`, "leadership_or_internal", 3], nation_gone:e => [`${e.ns[0]} dissolved`, null, 3],
  nation_new:e => [`${e.ns[0]} was founded`, null, 1],
};
function intel(D, A, X, now) {
  const side = sides(A, X.home), items = [], unknowns = [], pairs = new Set();
  const tie = ns => ns.includes(X.home) ? ["involves the Kingdom directly", 3] : ns.some(side.ally) ? ["a Kingdom ally is party to it", 2] : ns.some(side.enemy) ? ["a declared enemy of the Kingdom is party to it", 1] : null;
  const sigs = D.signals.events().filter(s => s.last >= now - WINDOW && DIPLO.includes(s.type) && Array.isArray(s.nations));
  for (const s of sigs) {
    const fx = effect(s), t = tie(s.nations);
    items.push({ rank:(s.importance || 1) + (t?.[1] || 0), at:s.last, key:s.summary, what:s.summary, so_what:t ? `${t[0]}; ${WHY[fx] || WHY[s.type] || "it changes the picture"}` : WHY[fx] || WHY[s.type] || "it changes the diplomatic picture", confidence:s.confidence || "low" });
    if (s.nations.length === 2) pairs.add([...s.nations].sort().join("|"));
  }
  // the server's own records of alliances and enmities, where no report already covers the pair
  const ev = A.data ? A.data.events.filter(e => e.at >= now - WINDOW && EVENT[e.type]) : [];
  for (const e of ev) {
    const pair = e.who ? [e.ns[0], e.who].sort().join("|") : null;
    if (pair && (pairs.has(pair) || pairs.has(e.type + pair))) continue;
    if (pair) pairs.add(e.type + pair);
    const [raw, fx, base] = EVENT[e.type](e), ns = [e.ns[0], e.who].filter(Boolean), t = tie(ns);
    const what = X.home ? Cap(raw.replace(new RegExp(`\\b${X.home.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`, "g"), "the Kingdom")) : raw;
    items.push({ rank:base + (t?.[1] || 0), at:e.at, key:what, what, so_what:t ? `${t[0]}; ${WHY[fx] || "it changes the picture"}` : WHY[fx] || "the map of nations has changed", confidence:"high" });
  }
  items.sort((a, b) => b.rank - a.rank || b.at - a.at || a.key.localeCompare(b.key));
  const changed = items.slice(0, 5).map(({ what, so_what, confidence }) => ({ what, so_what, confidence }));
  // extreme: far more diplomatic movement in a day than the week's usual
  const extremes = [];
  if (A.data) {
    // one change per pair, kind and day, whichever side's list it showed in (alliances on EarthMC are often one-sided)
    const once = new Map(); for (const e of A.data.events) if (/^(ally|enemy)_/.test(e.type) && e.who) once.set(e.type.slice(0, 4) + [e.ns[0], e.who].sort().join("|") + Math.floor(e.at / DAY), e.at);
    const dip = [...once.values()], today = dip.filter(t => t >= now - WINDOW).length + sigs.length;
    const days = Math.max(1, Math.min(7, (now - WINDOW - (A.data.events[0]?.at ?? now)) / DAY)), avg = dip.filter(t => t < now - WINDOW).length / days;
    if (today >= 4 && today >= 2.5 * Math.max(avg, 0.5)) extremes.push({ metric:"diplomatic_changes", value:today, why_extreme:`${today} changes of alliance, enmity or government in a day, against about ${Math.round(avg * 10) / 10} a day over the past week` });
  } else unknowns.push("The server's own record of alliances and enmities could not be read, so only reported announcements are counted");
  if (X.town) unknowns.unshift(NO_NATION);
  if (!D.signals.events().some(s => s.last >= now - 2 * DAY)) unknowns.push("No intelligence reports have arrived in two days; announcements made since then are unknown");
  if (changed.some(c => c.confidence !== "high")) unknowns.push("Some of these rest on reports that are not yet confirmed by the governments concerned");
  return { headline:changed[0] ? clip(changed[0].what, 140) : "No change of alliance, enmity or government in the last day.", changed, extremes, unknowns };
}

/* ---------- Attack, for a Kingdom that is one free town ----------
   No nation, so no allies or enemies: what matters is nearness. The town itself comes first (ruined, over its claim
   limit, residents lost or gone quiet, the ruin clock), then what moved within 24 chunks of it, then within 96; the
   rest of the world follows as context. Ranks: the town 20 and up, near 12 and up, the region 6 and up, the world below. */
const RUIN_DAYS = 42;
function townItems(A, X, now, items, extremes, unknowns) {
  unknowns.push(NO_NATION);
  const T = A.data?.town;
  if (!T?.home) { unknowns.push(`${X.town} was not in the latest scan, so its own exposure is unknown`); return; }
  const h = T.home, name = h.n, full = h.max != null && h.b != null && h.b >= h.max, was = T.prev?.t?.[name];
  // the town itself
  if (h.ru) items.push({ rank:30, k:"0", what:`${name} has fallen to ruin`, so_what:"the Kingdom's only town is lost, and what is left in it is open to looting", confidence:"high" });
  if (h.oc || (h.max != null && h.b > h.max))
    items.push({ rank:29, k:"0", what:`${name} holds more land than its claim limit allows`, so_what:"any neighbouring town can overclaim the surplus now", confidence:"high" });
  if (was?.r != null && h.res < was.r)
    items.push({ rank:28, k:"0", what:`${name} lost ${count(was.r - h.res, "resident")} in the last day`, so_what:full ? "every claim block is in use, so a smaller town falls over its limit and can be overclaimed" : "a smaller town has a lower claim limit", confidence:"high" });
  if (h.last != null) {
    const eta = h.last + RUIN_DAYS * DAY - now;
    if (eta < 14 * DAY) items.push({ rank:27, k:"0", what:`${name} falls to ruin within ${eta < 3 * DAY ? "three days" : eta < 7 * DAY ? "a week" : "two weeks"} unless a resident logs in`, so_what:"a single login by any resident resets the clock", confidence:"high" });
    if (eta < 3 * DAY) extremes.push({ metric:"days_to_ruin", value:Math.max(0, Math.round(eta / DAY * 10) / 10), why_extreme:"the Kingdom's only town is days from ruin" });
    const quiet = h.logins.filter(l => now - l > 7 * DAY).length;
    if (quiet) items.push({ rank:24, k:"0", what:`${Cap(few(quiet))} of ${name}'s ${count(h.res, "resident")} ${quiet === 1 ? "has" : "have"} not logged in for over a week`,
      so_what:full ? "residents who stop playing stop counting toward the claim limit, and the town has no claim blocks to spare" : "the ruin clock runs from the last login, and reaches six weeks only if they all go quiet", confidence:"high" });
  } else unknowns.push(`The last logins of ${name}'s residents were not in the latest scan, so its ruin clock cannot be read`);
  // what moved around it in the last day, nearest first
  const where = d => d <= NEAR ? `within a few hundred blocks of ${name}` : "in the surrounding region";
  const dist = (x, z) => Math.hypot(x / 16 - h.hb[0], z / 16 - h.hb[1]);
  const EV = { town_new:[1.5, e => `${e.town} was founded ${where(e.d)}`, "a new neighbour; watch whether it grows toward the Kingdom's land"],
    town_ruin:[2, e => `${e.town}, ${where(e.d)}, fell to ruin`, "its contents are open to looting and its land is free to claim"],
    town_gone:[1, e => `${e.town}, ${where(e.d)}, was deleted`, "its land is free to claim"],
    land:[1, e => `${e.town}, ${where(e.d)}, ${e.dd > 0 ? "claimed" : "gave up"} ${few(Math.abs(e.dd))} chunks`, null] };
  for (const e of A.data.events) {
    if (e.at < now - WINDOW || !EV[e.type] || e.x == null || e.z == null || e.town === name) continue;
    const d = dist(e.x, e.z); if (d > REGION) continue;
    const [w, what, so] = EV[e.type], ev = { ...e, d, dd:e.d };
    items.push({ rank:(d <= NEAR ? 12 : 6) + w - d / 1000, k:"1" + e.town, what:what(ev), so_what:so || (e.d > 0 ? (d <= NEAR ? "a neighbour is growing toward the Kingdom's land" : "a town in the region is growing") : "land near the Kingdom has been freed"), confidence:"high" });
  }
  // neighbours due to fall within three days, or holding more land than their limit
  for (const t of T.region) {
    if (t.ru) continue;
    const near = t.d <= NEAR, eta = t.last != null ? t.last + RUIN_DAYS * DAY - now : null;
    if (eta != null && eta < 3 * DAY) items.push({ rank:(near ? 12 : 6) + 1.2 - t.d / 1000, k:"2" + t.n, what:`${t.n}, ${where(t.d)}, is due to fall to ruin within three days`, so_what:"the nearest looting there will be, with no war needed", confidence:"moderate" });
    if (t.oc || (t.max != null && t.b != null && t.b > t.max)) items.push({ rank:(near ? 12 : 6) + 0.8 - t.d / 1000, k:"3" + t.n, what:`${t.n}, ${where(t.d)}, holds more land than its claim limit allows`,
      so_what:full ? `its surplus can be overclaimed, though ${name} has no claim blocks to spare to take it` : "its surplus can be overclaimed by a neighbour", confidence:"high" });
  }
}

/* ---------- Attack: targets, threats and tempo ---------- */
function attack(D, A, X, now) {
  const side = sides(A, X.home), items = [], unknowns = [], extremes = [];
  if (!A.data) unknowns.push("The server's record of towns and nations could not be read, so targets and threats are unknown");
  else {
    const rows = [...A.data.series].map(([n, pts]) => ({ n, p:last(pts), p24:at24(pts, now) })).filter(r => r.n !== X.home);
    // threats: an enemy whose nearest town to ours has come markedly closer in a day
    if (X.home && side.known) for (const r of rows) if (side.enemy(r.n) && r.p24 && r.p[S.dHQ] != null && r.p24[S.dHQ] != null && r.p24[S.dHQ] - r.p[S.dHQ] >= 300)
      items.push({ rank:6, k:r.n, what:`${r.n}, a declared enemy, now holds land markedly closer to the Kingdom than a day ago`, so_what:"an enemy is closing in; border towns should be kept active and within their claim limits", confidence:"high" });
    // towns that fell to ruin today: their contents are open to anyone
    const fell = new Map();
    for (const e of A.data.events) if (e.type === "town_ruin" && e.at >= now - WINDOW && e.ns?.[0] && !side.ours(e.ns[0])) fell.set(e.ns[0], (fell.get(e.ns[0]) || 0) + 1);
    for (const [n, k] of [...fell].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, 2))
      items.push({ rank:3.5 + (side.enemy(n) ? 1 : 0), k:n, what:`${Cap(count(k, "town"))} of ${n} fell to ruin in the last day`, so_what:side.enemy(n) ? "an enemy's towns are open to looting now" : "their contents are open to looting now", confidence:"high" });
    // towns due to fall within three days, nation by nation
    for (const r of rows.filter(r => r.p[S.falling] > 0 && !side.ours(r.n)).sort((a, b) => b.p[S.falling] - a.p[S.falling] || a.n.localeCompare(b.n)).slice(0, 2))
      items.push({ rank:3 + (side.enemy(r.n) ? 1 : 0), k:r.n, what:`${r.n} has ${count(r.p[S.falling], "town")} due to fall to ruin within three days`, so_what:"raiding parties can be in place before the purge", confidence:"moderate" });
    // overclaim: the most land open to taking now
    const oc = rows.filter(r => r.p[S.take] >= 16 && !side.ours(r.n)).sort((a, b) => b.p[S.take] - a.p[S.take] || a.n.localeCompare(b.n))[0];
    if (oc) items.push({ rank:2 + (side.enemy(oc.n) ? 1 : 0), k:oc.n, what:`${oc.n} holds ${few(oc.p[S.take])} chunks more than its residents support`, so_what:"the surplus can be overclaimed without a war", confidence:"moderate" });
    // extremes: a wave of ruins, or of towns about to fall
    const ruins = A.data.events.filter(e => e.type === "town_ruin"), today = ruins.filter(e => e.at >= now - WINDOW).length;
    const days = Math.max(1, Math.min(7, (now - WINDOW - (A.data.events[0]?.at ?? now)) / DAY)), avg = ruins.filter(e => e.at < now - WINDOW).length / days;
    if (today >= 5 && today >= 2 * Math.max(avg, 1)) extremes.push({ metric:"towns_ruined_24h", value:today, why_extreme:`${today} towns fell to ruin in a day, against about ${Math.round(avg)} a day over the past week` });
    const due = rows.reduce((s, r) => s + (r.p[S.falling] || 0), 0), due24 = rows.reduce((s, r) => s + (r.p24?.[S.falling] || 0), 0);
    if (due >= 10 && due24 && due >= 2 * due24) extremes.push({ metric:"towns_due_to_fall", value:due, why_extreme:`${due} towns are due to fall within three days, twice as many as a day ago` });
  }
  if (X.home && A.data && !side.known) unknowns.push("The Kingdom's own alliances were not in the latest records, so threats to it cannot be judged");
  if (X.town) townItems(A, X, now, items, extremes, unknowns);
  else if (!X.home) unknowns.push("The home nation is not set, so threats to the Kingdom cannot be judged");
  // fighting: conflicts with kills in the last day, the Kingdom's own first
  const C = (() => { try { return D.combat.snapshot(D.population.nationOf); } catch { return null; } })();
  if (!C) unknowns.push("There are no kill records, so the tempo of fighting is unknown");
  else {
    if (C.last < now - 3 * DAY) unknowns.push("No kill has been recorded in three days, so the fighting picture may be out of date");
    for (const c of (C.conflicts || []).filter(c => c.last >= now - WINDOW).slice(0, 6)) {
      const ours = side.ours(c.A) || side.ours(c.B);
      items.push({ rank:ours ? 4.5 : 1.5, k:c.A + c.B, what:`Fighting between ${c.A} and ${c.B} continued in the last day${c.kind === "war" || c.kind === "raid" ? `, at the level of a ${c.kind}` : ""}`,
        so_what:ours ? "the Kingdom or an ally is in it" : "two rivals are wearing each other down", confidence:"high" });
    }
    const today = C.daily?.at(-1)?.[1] || 0, prior = (C.daily || []).slice(0, -1), avg = prior.length ? prior.reduce((s, d) => s + d[1], 0) / prior.length : 0;
    if (C.live && today >= 10 && today >= 3 * Math.max(avg, 1)) extremes.push({ metric:"kills_today", value:today, why_extreme:`${today} kills so far today, against about ${Math.round(avg)} a day over the month` });
  }
  // the War Room: raids claimed and left lying
  const W = D.warroom.read();
  const stuck = (W.raids || []).filter(r => r.status === "claimed" && now - (r.upd || r.at) > DAY).length, open = (W.raids || []).filter(r => r.status === "open").length;
  if (stuck) items.push({ rank:2, k:"raids", what:`${Cap(count(stuck, "raid"))} on the board ${stuck === 1 ? "has" : "have"} been claimed for over a day without being carried out`, so_what:"targets may be lost while they sit claimed", confidence:"high" });
  else if (open >= 3) items.push({ rank:1, k:"raids", what:`${Cap(count(open, "raid"))} on the board ${open === 1 ? "is" : "are"} waiting for an officer to claim ${open === 1 ? "it" : "them"}`, so_what:"the board has more targets than takers", confidence:"high" });
  items.sort((a, b) => b.rank - a.rank || a.k.localeCompare(b.k));
  const changed = items.slice(0, 5).map(({ what, so_what, confidence }) => ({ what, so_what, confidence }));
  return { headline:changed[0] ? clip(changed[0].what, 140) : "No new target or threat in the last day.", changed, extremes:extremes.slice(0, 3), unknowns };
}

/* ---------- Finance: only the swings that are plainly the story ---------- */
function finance(D, A, X, now) {
  const F = D.finance._state, st = D.finance.status(), side = sides(A, X.home), items = [], extremes = [], unknowns = [];
  if (!st.deepAt) unknowns.push("There has been no player and property scan yet, so wealth counts banks only");
  else if (now - st.deepAt > DAY) unknowns.push("The last player and property scan is more than a day old, so members' gold may have moved since");
  if (st.deepErr) unknowns.push("The last player and property scan failed, so the newest figures may be missing");
  // nations: wealth that collapsed or soared in a day
  const swings = [];
  for (const [n, pts] of Object.entries(F.series?.nations || {})) {
    const p = last(pts), p24 = at24(pts, now);
    if (!p || !p24 || p[0] < now - 6 * HOUR || p24[1] < 5000) continue;
    const r = p[1] / p24[1], d = p[1] - p24[1];
    if ((r <= 0.65 || r >= 1.5) && Math.abs(d) >= 2000) swings.push({ n, r, d });
  }
  swings.sort((a, b) => Math.abs(b.d) - Math.abs(a.d) || a.n.localeCompare(b.n));
  for (const s of swings.slice(0, 3)) {
    const rel = s.n === X.home ? "" : side.enemy(s.n) ? "a declared enemy; " : side.ally(s.n) ? "a Kingdom ally; " : "";
    items.push({ what:`${s.n === X.home ? "The Kingdom's" : `${s.n}'s`} wealth ${share(s.r)} in a day`,
      so_what:rel + (s.d < 0 ? "a fall this steep usually means a treasury emptied, a town sold or members leaving" : "a rise this steep usually comes from a merger, a sale or a large transfer"), confidence:"moderate" });
  }
  if (swings[0]) extremes.push({ metric:"nation_wealth_change_pct", value:Math.round((swings[0].r - 1) * 100), why_extreme:`${swings[0].n}'s wealth ${share(swings[0].r)} in a day, the largest swing among nations` });
  // the property market: the median asking price far outside its band over the week
  const G = (F.series?.global || []).filter(p => p[0] >= now - 7 * DAY && p[6] != null), g = last(G), g24 = G.length ? at24(G, now) : null;
  if (g && g24 && G.length >= 6) {
    const xs = G.slice(0, -1).map(p => p[6]), mean = xs.reduce((s, v) => s + v, 0) / xs.length, sd = Math.sqrt(xs.reduce((s, v) => s + (v - mean) ** 2, 0) / xs.length);
    if (sd > 0 && Math.abs(g[6] - mean) >= 3 * sd && Math.abs(g[6] / g24[6] - 1) >= 0.25) {
      items.push({ what:`The asking price of property ${share(g[6] / g24[6])} in a day, far outside its usual range`, so_what:g[6] > g24[6] ? "land is suddenly dear; buying can wait" : "land is suddenly cheap; a buying window may be open", confidence:"moderate" });
      extremes.push({ metric:"property_median_price", value:Math.round(g[6]), why_extreme:`the median asking price is more than three standard deviations from its week's average of ${Math.round(mean)}` });
    }
  }
  // the Kingdom's own books (with an EarthMC key and the owner's name)
  const bank = (() => { try { return D.keyed.snapshot()?.bank; } catch { return null; } })();
  for (const [k, b] of Object.entries(bank || {})) {
    const es = (b?.entries || []).filter(e => e.at && e.bal != null).sort((a, c) => a.at - c.at), now0 = b?.bal, before = [...es].reverse().find(e => e.at <= now - WINDOW);
    if (now0 != null && before?.bal > 1000 && now0 / before.bal <= 0.6)
      items.unshift({ what:`The Kingdom's ${k === "nation" ? "national" : "town"} treasury ${share(now0 / before.bal)} in a day`, so_what:"the books should be checked for a withdrawal nobody planned", confidence:"high" });
  }
  const changed = items.slice(0, 5);
  return { headline:changed[0] ? clip(changed[0].what, 140) : "No financial swing large enough to matter in the last day.", changed, extremes:extremes.slice(0, 3), unknowns };
}

/* ---------- Population: towns lost, players leaving, corridors, recruiting ---------- */
function population(D, A, X, now) {
  const P = D.population.snapshot(), ps = D.population.status(), side = sides(A, X.home), items = [], extremes = [], unknowns = [];
  if (!P) unknowns.push("No player scan has been read yet, so moves between nations are unknown");
  else if (!ps.at || now - ps.at > DAY) unknowns.push("The last player scan is more than a day old, so moves since then are unknown");
  // towns lost to ruin or deleted, nation by nation
  if (A.data) {
    const lost = new Map();
    for (const e of A.data.events) if ((e.type === "town_ruin" || e.type === "town_gone") && e.at >= now - WINDOW && e.ns?.[0]) lost.set(e.ns[0], (lost.get(e.ns[0]) || 0) + 1);
    for (const [n, k] of [...lost].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, 2)) if (k >= 2 || side.ours(n))
      items.push({ rank:(n === X.home ? 6 : side.ally(n) ? 4 : 2) + k / 10, k:n, what:`${n === X.home ? "The Kingdom" : n} lost ${count(k, "town")} in the last day`, so_what:"fewer towns means fewer residents and weaker claims", confidence:"high" });
    const all = A.data.events.filter(e => e.type === "town_ruin" || e.type === "town_gone"), today = all.filter(e => e.at >= now - WINDOW).length;
    const days = Math.max(1, Math.min(7, (now - WINDOW - (A.data.events[0]?.at ?? now)) / DAY)), avg = all.filter(e => e.at < now - WINDOW).length / days;
    if (today >= 5 && today >= 2 * Math.max(avg, 1)) extremes.push({ metric:"towns_lost_24h", value:today, why_extreme:`${today} towns lost in a day across the server, against about ${Math.round(avg)} a day over the week` });
  } else unknowns.push("The server's record of towns could not be read, so towns lost are unknown");
  if (P) {
    const moves = (P.moves || []).filter(m => m[5] >= now - WINDOW), byN = new Map(), nat = n => byN.get(n) || byN.set(n, { n, in:0, out:0 }).get(n);
    for (const m of moves) { if (m[1]) nat(m[1]).out++; if (m[2]) nat(m[2]).in++; }
    // players leaving: a nation whose members left in numbers
    for (const x of [...byN.values()].filter(x => x.out - x.in >= 3).sort((a, b) => (b.out - b.in) - (a.out - a.in) || a.n.localeCompare(b.n)).slice(0, 2))
      items.push({ rank:(x.n === X.home ? 6 : side.ally(x.n) ? 4 : 2.5) + (x.out - x.in) / 20, k:x.n, what:`${x.n === X.home ? "The Kingdom" : x.n} lost ${count(x.out - x.in, "member")} to other nations or to none in the last day`,
        so_what:"departures on this scale usually follow a lost war, a merger or an absent government", confidence:"high" });
    // recruiting: a nation taking in members far faster than its week's pace
    const week = new Map(); for (const m of (P.moves || [])) if (m[2] && m[5] < now - WINDOW) week.set(m[2], (week.get(m[2]) || 0) + 1);
    for (const x of [...byN.values()].filter(x => x.in >= 5 && x.in >= 3 * Math.max(1, (week.get(x.n) || 0) / 6)).sort((a, b) => b.in - a.in || a.n.localeCompare(b.n)).slice(0, 1))
      items.push({ rank:x.n === X.home ? 3 : side.enemy(x.n) ? 3.5 : 2, k:x.n + "+", what:`${x.n === X.home ? "The Kingdom" : x.n} took in ${count(x.in, "new member")} in the last day, far above its usual pace`,
        so_what:"a recruiting drive that, if it holds, shifts strength within a fortnight", confidence:"high" });
    // corridors: a flow of players between two nations that did not exist before the last day
    const pair = new Map(); for (const m of (P.moves || [])) if (m[1] && m[2]) { const k = m[1] + "→" + m[2], e = pair.get(k) || { from:m[1], to:m[2], today:0, before:0 }; m[5] >= now - WINDOW ? e.today++ : e.before++; pair.set(k, e); }
    const opened = [...pair.values()].filter(e => e.today >= 3 && !e.before).sort((a, b) => b.today - a.today || a.from.localeCompare(b.from))[0];
    if (opened) items.push({ rank:side.ours(opened.from) || side.ours(opened.to) ? 4 : 2.2, k:opened.from + opened.to, what:`A new flow of players from ${opened.from} to ${opened.to} opened in the last day`, so_what:"players are choosing a side; the receiving nation is the one gaining", confidence:"moderate" });
    // newcomers to the server: a day far above the month's pace
    const daily = P.daily || [], d = daily.at(-1), prior = daily.slice(0, -1).filter(x => x[1] > 0), avg = prior.length ? prior.reduce((s, x) => s + x[1], 0) / prior.length : 0;
    if (d && d[0] >= now - 2 * DAY && avg && d[1] >= 2 * avg && d[1] >= 20) extremes.push({ metric:"new_players_today", value:d[1], why_extreme:`${d[1]} new players joined the server today, against about ${Math.round(avg)} a day over the month` });
  }
  items.sort((a, b) => b.rank - a.rank || a.k.localeCompare(b.k));
  const changed = items.slice(0, 5).map(({ what, so_what, confidence }) => ({ what, so_what, confidence }));
  return { headline:changed[0] ? clip(changed[0].what, 140) : "No town lost, exodus or recruiting surge worth reporting in the last day.", changed, extremes:extremes.slice(0, 3), unknowns };
}

const BUILD = { intel, attack, finance, population };

/* ---------- the route ---------- */
// checked the way chatTokenOk checks CHAT_UPLOAD_TOKEN: lengths first, then a constant-time comparison
function chiefTokenOk(req) {
  const want = process.env.CHIEF_READ_TOKEN, got = req.headers["x-chief-token"];
  if (!want || typeof got !== "string") return false;
  const a = Buffer.from(got), b = Buffer.from(want);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}
// deps: { collector, signals, finance, keyed, population, combat, warroom, runsDir, archive (path) }
function create(D) {
  const archive = archiveCache(D.archive, () => D.collector.status().archiveVersion || null, homeTown);
  async function brief(ministry, now = Date.now()) {
    const X = context(D, now);
    let A; try { A = await archive(); } catch (e) { A = { data:null, err:e.message }; }
    let b;
    try { b = BUILD[ministry](D, A, X, now); }
    catch (e) { b = { headline:`The ${ministry} brief could not be computed.`, changed:[], extremes:[], unknowns:[`The figures could not be read (${String(e.message || e).replace(/(?:[A-Za-z]:)?[\\/][^\s)]*/g, "a file")})`] }; }
    if (X.stale && !b.unknowns.includes(staleNote)) b.unknowns.unshift(staleNote);
    return fit({ ministry, at:now, window_hours:24, stale:X.stale, headline:b.headline, changed:b.changed.slice(0, 5), extremes:b.extremes.slice(0, 3), unknowns:b.unknowns.slice(0, 3) });
  }
  async function handler(req, res) {
    res.setHeader("Cache-Control", "no-store");
    // an unset token never opens the door, and the password session is never a way in
    if (!process.env.CHIEF_READ_TOKEN) return res.status(503).json({ error:"The chief read token is not configured. Set CHIEF_READ_TOKEN on the server to turn the chief briefs on." });
    if (!chiefTokenOk(req)) return res.status(403).json({ error:"Chief briefs need the x-chief-token header matching CHIEF_READ_TOKEN on the server." });
    const m = String(req.params.ministry || "");
    if (!MINISTRIES.includes(m)) return res.status(404).json({ error:"No such ministry. Ask for attack, intel, finance or population." });
    res.type("json").send(JSON.stringify(await brief(m)));
  }
  // a new archive is read in the background once the scan that wrote it has finished, so a chief's request only looks it up
  if (D.warm !== false) setInterval(() => { if (!D.collector.status().running) archive().catch(() => {}); }, 2 * 6e4).unref();
  return { brief, handler };
}

module.exports = { create, readArchive, chiefTokenOk, CAP, MINISTRIES };
