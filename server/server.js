// Kingdom of The Bleeding Heart — hosted server
// Serves the ministries at / (and /gov), behind an optional password checked here, on the server,
// and runs the hourly collector, which scans EarthMC and writes fresh intelligence reports.
const express = require("express");
const crypto = require("crypto");
const fs = require("fs");
const path = require("path");
const zlib = require("zlib");
const { DATA, APP, ASSETS, readJSON, writeJSON } = require("./paths");
const collector = require("./collector");
const { scansPage } = require("./scans-page");
const { MC_CSS } = require("./mc-style");

const PORT = +process.env.PORT || 8080;
const EVERY_MIN = Math.max(15, +process.env.SCAN_EVERY_MINUTES || 60);

// The ministry password comes only from MINISTRY_PASSWORD on the host. Without it the whole site is open, with no sign-in.
const OPEN = !process.env.MINISTRY_PASSWORD;
const sha = s => crypto.createHash("sha256").update(s).digest("hex");
if (OPEN) console.log("No MINISTRY_PASSWORD set: the ministries are open to everyone (archive uploads are off).");
const passwordOk = pw => {
  if (OPEN) return false;
  const want = sha("bh-ministry:" + process.env.MINISTRY_PASSWORD);
  const got = sha("bh-ministry:" + String(pw || ""));
  return crypto.timingSafeEqual(Buffer.from(got), Buffer.from(want));
};

// Sessions: a signed cookie holding its expiry. The secret is kept on the data volume so restarts don't sign everyone out.
const SECRET = process.env.SESSION_SECRET || (() => {
  const f = path.join(DATA, "session-secret");
  try { return fs.readFileSync(f, "utf8"); } catch {}
  const s = crypto.randomBytes(32).toString("hex"); fs.writeFileSync(f, s); return s;
})();
const SESSION_DAYS = 14;
const sign = v => crypto.createHmac("sha256", SECRET).update(v).digest("hex");
const makeSession = () => { const exp = String(Date.now() + SESSION_DAYS * 864e5); return exp + "." + sign(exp); };
const cookieOf = (req, name) => (req.headers.cookie || "").split(/;\s*/).map(c => c.split("=")).find(([k]) => k === name)?.[1];
function signedIn(req) {
  if (OPEN) return true;
  const v = cookieOf(req, "bh_s"); if (!v) return false;
  const [exp, mac] = v.split(".");
  if (!exp || !mac || +exp < Date.now()) return false;
  const want = sign(exp);
  return mac.length === want.length && crypto.timingSafeEqual(Buffer.from(mac), Buffer.from(want));
}
const setSession = res => res.setHeader("Set-Cookie", `bh_s=${makeSession()}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${SESSION_DAYS * 86400}${process.env.INSECURE_COOKIE ? "" : "; Secure"}`);
const needLogin = (req, res, next) => signedIn(req) ? next() : req.path.startsWith("/api/") ? res.status(401).json({ error:"sign in first" }) : res.redirect("/login?next=" + encodeURIComponent(req.originalUrl));

// slow down password guessing: five tries per address per ten minutes
const tries = new Map();
const tooMany = ip => { const now = Date.now(), t = (tries.get(ip) || []).filter(x => now - x < 10 * 6e4); tries.set(ip, t); return t.length >= 5; };

const app = express();
app.set("trust proxy", 1);
app.disable("x-powered-by");
app.use((req, res, next) => { res.setHeader("X-Content-Type-Options", "nosniff"); res.setHeader("Referrer-Policy", "same-origin"); next(); });

app.use("/assets", express.static(ASSETS, { maxAge:"7d" }));
app.get("/healthz", (req, res) => res.json({ ok:true, ...collector.status() }));

/* ---------- Sign-in ---------- */
const loginPage = (err, next) => `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Government Sign-in</title><link rel="icon" href="/assets/logo/logo-64.png"><style>${MC_CSS}
body{min-height:100vh;display:grid;place-items:center;padding:16px}
form{width:100%;max-width:400px;padding:20px 22px 22px}.c{display:flex;gap:12px;align-items:center;margin-bottom:24px}.c img{width:48px;height:48px;image-rendering:pixelated}.c b{text-shadow:var(--shadow)}.c small{display:block;color:var(--mut);font-size:16px}
label{display:block;color:var(--mut);margin-bottom:6px}input{width:100%}
button{margin-top:14px;width:100%;background:#3f8f5c;box-shadow:inset 2px 2px 0 #6fc28e,inset -2px -2px 0 #2a5e3d}
.e{color:var(--red);min-height:24px;margin-top:10px}a{color:var(--mut)}</style></head><body>
<form method="post" action="/login" class="mc-panel"><div class="c"><img src="/assets/logo/logo-128.png" alt=""><div><b>Kingdom of The Bleeding Heart</b><small>Government staff sign-in</small></div></div>
<input type="hidden" name="next" value="${String(next || "/gov").replace(/[^\w\/#?=&.-]/g, "")}">
<label for="pw">Ministry password</label><input id="pw" name="password" type="password" autocomplete="current-password" autofocus required>
<button>Sign in</button><div class="e">${err || ""}</div></form></body></html>`;
app.get("/login", (req, res) => signedIn(req) ? res.redirect("/gov") : res.type("html").send(loginPage("", req.query.next)));
app.post("/login", express.urlencoded({ extended:false, limit:"4kb" }), (req, res) => {
  if (OPEN) return res.redirect("/gov");
  const ip = req.ip;
  if (tooMany(ip)) return res.status(429).type("html").send(loginPage("Too many attempts. Wait ten minutes and try again.", req.body.next));
  if (!passwordOk(req.body.password)) { tries.get(ip).push(Date.now()); return res.status(401).type("html").send(loginPage("Incorrect password.", req.body.next)); }
  tries.delete(ip); setSession(res);
  const next = String(req.body.next || "/gov");
  res.redirect(next.startsWith("/") && !next.startsWith("//") ? next : "/gov");
});
app.post("/logout", (req, res) => { res.setHeader("Set-Cookie", "bh_s=; Path=/; Max-Age=0"); res.redirect("/login"); });

/* ---------- Government website ---------- */
// The page is the same standalone file; the server adds a small script that pulls the hourly archive into the browser.
const SYNC = fs.readFileSync(path.join(__dirname, "client-sync.js"), "utf8");
const govHtml = () => fs.readFileSync(path.join(APP, "earthmc-ruin-scanner.html"), "utf8")
  .replace("<head>", `<head>\n<script>window.BH_SERVER = true;</script>`)
  .replace(/<\/body>(?![\s\S]*<\/body>)/, `<script>\n${SYNC}\n</script>\n</body>`)
  .replace(/<a href="kingdom-of-the-bleeding-heart.html">[^<]*<\/a>/g, "");
// the collector signs itself in with a one-time token, so it never needs the password
// the ministries are the home page; there is no separate public website
app.get(["/", "/index.html", "/gov", "/earthmc-ruin-scanner.html"], (req, res, next) => {
  if (req.query.ct && collector.tokenOk(req.query.ct)) { setSession(res); return res.type("html").send(govHtml()); }
  next();
}, needLogin, (req, res) => res.type("html").setHeader("Cache-Control", "no-store").send(govHtml()));

/* ---------- Intelligence API (signed-in only) ---------- */
// The live map's player feed, relayed: browsers can't read it directly (CORS). Shared by everyone for a few seconds,
// so any number of open pages makes at most one request to the map every three seconds.
// Every fresh reading also goes to the movement history (trails.js), which reads the feed itself when no page asks.
const PLAYERS_SRC = process.env.PLAYERS_FEED || "https://map.earthmc.net/tiles/players.json";
const TRAILS = require("./trails");
let playersCache = { at:0, body:null, p:null };
async function playersFeed() {
  if (Date.now() - playersCache.at > 3000) {
    playersCache.p ||= fetch(PLAYERS_SRC, { headers:{ "User-Agent":"BleedingHeart-Ministry" }, signal:AbortSignal.timeout(10000) })
      .then(async r => { if (!r.ok) throw new Error("map answered " + r.status); playersCache = { at:Date.now(), body:await r.text(), p:null }; TRAILS.record(playersCache.body, playersCache.at); })
      .finally(() => { playersCache.p = null; });
    await playersCache.p;
  }
  return playersCache.body;
}
app.get("/api/players", needLogin, async (req, res) => {
  try { const body = await playersFeed(); res.setHeader("Cache-Control", "no-store"); res.type("json").send(body); }
  catch (e) { res.status(502).json({ error:String(e.message || e) }); }
});
TRAILS.start(playersFeed);
for (const sig of ["SIGTERM", "SIGINT"]) process.once(sig, () => { TRAILS.flushSync(); process.exit(0); });
// a player's movement history: ?player=Name&days=7 (or from and to, in ms); at most 400 days at a time
app.get("/api/trail", needLogin, (req, res) => {
  const name = String(req.query.player || ""), to = +req.query.to || Date.now();
  const from = +req.query.from || to - Math.min(400, Math.max(1, +req.query.days || 7)) * 864e5;
  if (!name || name.length > 32) return res.status(400).json({ error:"Which player? Add ?player=Name." });
  res.setHeader("Cache-Control", "no-store"); res.json({ ...TRAILS.history(name, Math.max(from, to - 400 * 864e5), to), status:TRAILS.status() });
});
app.get("/api/trail/names", needLogin, (req, res) => res.json(TRAILS.names(String(req.query.q || "").slice(0, 32))));
app.get("/api/status", needLogin, (req, res) => res.json({ ...collector.status(), trails:TRAILS.status(), open:OPEN }));
// the browser checks this first, and only downloads the archive when it has changed
app.get("/api/archive/version", needLogin, (req, res) => res.json({ version:collector.status().archiveVersion || null }));
app.get("/api/archive", needLogin, (req, res) => {
  const gz = path.join(DATA, "archive.json.gz");
  if (!fs.existsSync(gz)) return res.status(404).json({ error:"No scan yet. The first hourly scan is running or about to start." });
  res.setHeader("Cache-Control", "no-store");
  if (/\bgzip\b/.test(req.headers["accept-encoding"] || "")) { res.setHeader("Content-Encoding", "gzip"); res.type("json"); return fs.createReadStream(gz).pipe(res); }
  res.type("json"); fs.createReadStream(gz).pipe(zlib.createGunzip()).pipe(res);
});
// earlier collection from Watch mode in a browser: upload the exported archive and it is merged at the next scan
app.post("/api/import", needLogin, express.text({ type:"*/*", limit:"200mb" }), (req, res) => {
  // with no password anyone could send one, so uploads need a password to be set
  if (OPEN) return res.status(403).json({ error:"Archive uploads are off while the site has no password. Set MINISTRY_PASSWORD to turn them on." });
  let j; try { j = JSON.parse(req.body); } catch { return res.status(400).json({ error:"That isn't JSON." }); }
  if (j?.kind !== "bleeding-heart-archive") return res.status(400).json({ error:"That file isn't an intelligence archive." });
  fs.mkdirSync(path.join(DATA, "imports"), { recursive:true });
  fs.writeFileSync(path.join(DATA, "imports", `${Date.now()}.json`), req.body);
  res.json({ ok:true, message:"Archive received. It will be merged into the server's archive at the next scan." });
});
// Discord chat exports (DiscordChatExporter JSON). Accepted from a signed-in user when the site has a password,
// or from anything holding CHAT_UPLOAD_TOKEN (sent as the x-chat-token header): with no password, the token is the only way in,
// so strangers can't feed the briefings.
const SIG = require("./signals");
const chatTokenOk = req => !!process.env.CHAT_UPLOAD_TOKEN && typeof req.headers["x-chat-token"] === "string" &&
  req.headers["x-chat-token"].length === process.env.CHAT_UPLOAD_TOKEN.length && crypto.timingSafeEqual(Buffer.from(req.headers["x-chat-token"]), Buffer.from(process.env.CHAT_UPLOAD_TOKEN));
// an open site with no CHAT_UPLOAD_TOKEN set takes uploads from anyone (the owner's choice); setting the token locks them again
const uploadOk = req => chatTokenOk(req) || (OPEN ? !process.env.CHAT_UPLOAD_TOKEN : signedIn(req));
const COMBAT = require("./combat");
app.post("/api/chat-import", express.text({ type:"*/*", limit:"100mb" }), (req, res) => {
  if (!uploadOk(req)) return res.status(403).json({ error:"Chat uploads need the x-chat-token header matching CHAT_UPLOAD_TOKEN on the server." });
  try {
    // a batch of relay items ({ items:[...] }, see intel/RELAY-CONTRACT.md) is already analysed and joins the briefings now
    let j = null; try { j = JSON.parse(req.body); } catch {}
    if (SIG.isItems(j)) { const r = SIG.receiveItems(j); collector.refresh(); return res.json({ ok:true, ...r, message:`Received ${r.items} items (${r.added} new events). They reach the briefings within a few minutes.` }); }
    const messages = SIG.receive(req.body);
    // an export of the in-game chat bridge also carries the server's kills
    const k = COMBAT.add(COMBAT.fromExport(JSON.parse(req.body)));
    if (k.added) collector.refresh();
    res.json({ ok:true, messages, kills:k.added, message:"Received. It is read at the next hourly run." });
  }
  catch (e) { res.status(400).json({ error:e.message }); }
});
// kills read from Discord exports on your own computer (tools/discord-kills.js); same rule as chat uploads
app.post("/api/kills-import", express.text({ type:"*/*", limit:"50mb" }), (req, res) => {
  if (!uploadOk(req)) return res.status(403).json({ error:"Kill uploads need the x-chat-token header matching CHAT_UPLOAD_TOKEN on the server." });
  let j; try { j = JSON.parse(req.body); } catch { return res.status(400).json({ error:"That isn't JSON." }); }
  if (j?.kind !== "kills" || !Array.isArray(j.kills)) return res.status(400).json({ error:"That isn't a kills file." });
  const r = COMBAT.add(j.kills); collector.refresh();
  res.json({ ok:true, ...r, message:`Received ${r.added.toLocaleString()} new kills (${r.total.toLocaleString()} on record). They reach the ministries within a few minutes.` });
});
app.get("/api/signals", needLogin, (req, res) => res.json({ status:SIG.status(), events:SIG.events().sort((a, b) => b.last - a.last).slice(0, 200) }));
// the history of Terra Nostra written from the Discord archives (tools/send-history.ps1); same rule as chat uploads
const HISTORY = require("./history");
app.post("/api/history-import", express.text({ type:"*/*", limit:"20mb" }), (req, res) => {
  if (!uploadOk(req)) return res.status(403).json({ error:"History uploads need the x-chat-token header matching CHAT_UPLOAD_TOKEN on the server." });
  try { const r = HISTORY.save(req.body); collector.refresh(); res.json({ ok:true, ...r, message:"Received. It reaches the Briefing Room within a few minutes." }); }
  catch (e) { res.status(400).json({ error:e.message }); }
});

// the War Room: marks on the map, the raid board and written plans, shared live. Anyone who can open the ministries sees them; changing them needs a
// signed-in officer (when the site has a password) or the war room key in the x-war-key header
const WAR = require("./warroom");
app.get("/api/warroom", needLogin, (req, res) => res.json({ ...WAR.read(req.query.rev), canKey:WAR.hasKey(), open:OPEN }));
app.post("/api/warroom", needLogin, express.json({ limit:"200kb" }), (req, res) => {
  if (OPEN ? !WAR.keyOk(req.headers["x-war-key"]) : !signedIn(req) && !WAR.keyOk(req.headers["x-war-key"]))
    return res.status(403).json({ error:WAR.hasKey() ? "The war room key is needed to change the plan." : "Set WARROOM_KEY on the server to let officers change the plan.", needKey:true });
  try { res.json({ ok:true, rev:WAR.change(req.body?.op, req.body?.item, req.body?.by, req.body?.coll) }); }
  catch (e) { res.status(400).json({ error:e.message }); }
});

// at most one extra scan per ten minutes, however many people press the button
app.post("/api/scan-now", needLogin, (req, res) => {
  const st = collector.status();
  if (st.running || (st.lastRun && Date.now() - st.lastRun < 10 * 6e4)) return res.status(429).json({ error:"A scan ran in the last ten minutes. Try again later.", ...st });
  collector.runSoon(); res.json({ ok:true, ...collector.status() });
});

/* ---------- Hourly reports ---------- */
const RUNS = path.join(DATA, "runs");
const runList = () => { try { return fs.readdirSync(RUNS).filter(d => /^\d{8}T\d{4}Z$/.test(d)).sort().reverse(); } catch { return []; } };
app.get("/api/reports", needLogin, (req, res) => res.json(runList().slice(0, +req.query.limit || 48).map(r => readJSON(path.join(RUNS, r, "manifest.json"))).filter(Boolean)));
app.get("/reports/:run/:file", needLogin, (req, res) => {
  const { run, file } = req.params;
  if (!/^(\d{8}T\d{4}Z|latest)$/.test(run) || !/^[\w.-]+\.(pdf|txt)$/.test(file)) return res.status(404).end();
  const dir = run === "latest" ? runList()[0] : run;
  if (!dir) return res.status(404).send("No reports yet.");
  const f = path.join(RUNS, dir, file);
  if (!fs.existsSync(f)) return res.status(404).send("Not found.");
  res.setHeader("Cache-Control", "private, max-age=300");
  res.sendFile(f);
});
// the hourly reports live in the Briefing Room now ("Today's briefing" and "Earlier editions")
app.get("/gov/reports", needLogin, (req, res) => res.redirect("/gov#briefings"));
// the Scans page: every scan the server has run, to check its work (and that EarthMC accepts its key)
app.get("/scans", needLogin, (req, res) => {
  const show = ["ok", "failed", "all"].includes(req.query.show) ? req.query.show : "ok";
  res.setHeader("Cache-Control", "no-store");
  res.type("html").send(scansPage({ scans:collector.scans(), status:collector.status(), runsDir:RUNS, show }));
});
app.get("/api/scans", needLogin, (req, res) => res.json(collector.scans().slice(0, Math.max(1, +req.query.limit || 500))));

// the ministry chiefs' briefs (docs/CHIEFS.md): read-only facts, at most 3,000 bytes each. The CHIEF_READ_TOKEN header is
// the only way in: no password session, and with the token unset the route answers 503 rather than opening
const CHIEFS = require("./chiefs").create({ collector, signals:SIG, finance:require("./finance"), keyed:require("./keyed"), population:require("./population"),
  combat:COMBAT, warroom:WAR, runsDir:RUNS, archive:path.join(DATA, "archive.json.gz") });
app.get("/api/chief/:ministry", (req, res) => CHIEFS.handler(req, res).catch(e => res.status(500).json({ error:String(e.message || e).slice(0, 200) })));

app.use((req, res) => res.status(404).type("text").send("Not found."));

app.listen(PORT, () => {
  console.log(`Bleeding Heart server on :${PORT} · data in ${DATA} · scanning every ${EVERY_MIN} min`);
  collector.start({ port:PORT, everyMin:EVERY_MIN });
});
