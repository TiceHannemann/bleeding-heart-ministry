// The Scans page (/scans): every scan the server has run, newest first, so its work can be checked: when each ran,
// whether it succeeded, how long it took, what it read, how the EarthMC API answered (with the key, since
// 19 November 2026 every request needs it) and the reports it wrote. Plain HTML from the server, no archive needed.
const fs = require("fs");
const path = require("path");

const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&":"&amp;", "<":"&lt;", ">":"&gt;", '"':"&quot;", "'":"&#39;" })[c]);
const num = n => Number(n).toLocaleString("en-GB");
const WORDS = ["none", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten"];
const words = n => n <= 10 ? WORDS[n] : num(n);
const iso = t => new Date(t).toISOString();
const utc = t => iso(t).slice(11, 16) + " UTC";
const dayOf = t => iso(t).slice(0, 10);
const dayName = t => new Date(t).toLocaleDateString("en-GB", { weekday:"long", day:"numeric", month:"long", year:"numeric", timeZone:"UTC" });
const took = s => s == null ? "—" : s < 90 ? `${s}s` : `${Math.floor(s / 60)}m ${String(s % 60).padStart(2, "0")}s`;
function ago(t, now) {
  const m = Math.round((now - t) / 6e4);
  return m < 1 ? "just now" : m < 60 ? `${m} min ago` : m < 48 * 60 ? `${Math.round(m / 60)} h ago` : `${Math.round(m / 1440)} days ago`;
}
const refused = a => Object.entries(a.codes || {}).map(([c, n]) => `${c === "failed" ? "no answer" : "HTTP " + c}${n > 1 ? " ×" + n : ""}`).join(", ");

function scansPage({ scans, status, runsDir, show = "ok", now = Date.now() }) {
  const ok = scans.filter(s => s.ok), bad = scans.filter(s => !s.ok);
  const list = show === "all" ? scans : show === "failed" ? bad : ok;
  const day = scans.filter(s => s.at > now - 864e5), dayOk = day.filter(s => s.ok).length;
  const dayApi = day.filter(s => s.api), dayReq = dayApi.reduce((t, s) => t + s.api.n, 0), dayBad = dayApi.reduce((t, s) => t + s.api.bad, 0);
  const codes = {}; for (const s of dayApi) for (const [c, n] of Object.entries(s.api.codes || {})) codes[c] = (codes[c] || 0) + n;
  const last = ok[0], latest = scans[0], keyed = status.keyed?.on;
  const hasRun = r => { try { return !!r && fs.existsSync(path.join(runsDir, r, "manifest.json")); } catch { return false; } };

  const tiles = [
    ["Last successful scan", last ? ago(last.at, now) : "None yet", last ? `${dayName(last.at)}, ${utc(last.at)}` : "The first scan starts within a minute of boot"],
    ["Last 24 hours", day.length ? `${dayOk} of ${day.length} succeeded` : "No scans", day.length ? (dayOk === day.length ? "Every scan completed" : `${words(day.length - dayOk)} failed`) : ""],
    ["API requests, 24 hours", dayApi.length ? num(dayReq) : "—", dayApi.length ? (dayBad ? `${words(dayBad)} refused: ${refused({ codes })}` : "None refused") : "Counted from this update on", dayBad ? "warn" : ""],
    ["API key", keyed ? "Set" : "Missing", keyed ? "Sent with every request" : "EarthMC refuses every request without one", keyed ? "" : "bad"],
  ].map(([l, v, sub, cls]) => `<div class="tile ${cls || ""}"><span>${l}</span><b>${esc(v)}</b><small>${esc(sub)}</small></div>`).join("");

  const alert = latest && !latest.ok ? `<p class="alert">The latest scan failed ${ago(latest.at, now)}: ${esc((latest.error || "no reason was given").replace(/([^.!?])$/, "$1."))}${status.nextRun ? ` The next attempt is at ${utc(status.nextRun)}.` : ""}</p>`
    : status.running ? `<p class="note">A scan is running now.</p>` : "";

  const tab = (k, label, n) => `<a href="?show=${k}" class="${show === k ? "on" : ""}">${label} <i>${num(n)}</i></a>`;
  let rows = "", prevDay = "";
  for (const s of list) {
    const d = dayOf(s.at);
    if (d !== prevDay) { prevDay = d; rows += `<tr class="day"><th colspan="7">${dayName(s.at)}</th></tr>`; }
    const api = s.api ? `${num(s.api.n)}${s.api.bad ? ` <em class="bad">· ${s.api.bad === s.api.n ? "all" : words(s.api.bad)} refused (${esc(refused(s.api))})</em>` : ""}` : `<span class="dim">—</span>`;
    const rep = s.ok && hasRun(s.run) ? `<a href="/reports/${esc(s.run)}/intsum.pdf" target="_blank" rel="noopener">Daily summary</a>${s.reports ? ` <span class="dim">· ${words(s.reports)} reports</span>` : ""}`
      : s.ok ? `<span class="dim" title="Hourly reports are kept for seven days, then one a day">${s.reports ? `${s.reports}, not kept` : "—"}</span>` : `<span class="dim">—</span>`;
    rows += `<tr class="${s.ok ? "" : "failed"}"><td><time datetime="${iso(s.at)}">${iso(s.at).slice(11, 16)}</time></td>
      <td>${s.ok ? "Succeeded" : `<em class="bad">Failed</em>`}${s.newDay ? ` <span class="dim">new day</span>` : ""}</td><td class="n">${took(s.seconds)}</td>
      <td class="n">${s.towns != null ? num(s.towns) : "—"}</td><td class="n hide-sm">${s.nations != null ? num(s.nations) : "—"}</td><td>${api}</td><td>${rep}</td></tr>`;
    if (!s.ok && s.error) rows += `<tr class="why"><td></td><td colspan="6">${esc(s.error)}</td></tr>`;
  }

  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Scans · Bleeding Heart</title>
<link rel="preconnect" href="https://fonts.googleapis.com">
<link href="https://fonts.googleapis.com/css2?family=Inter+Tight:wght@400;500;600;700&family=JetBrains+Mono:wght@400;500&display=swap" rel="stylesheet">
<style>
  :root { --bg:#0a0a0a; --card:#0f0f0f; --line:rgba(255,255,255,.08); --line2:rgba(255,255,255,.2); --fg:#f2f2f2; --mut:#8a8a8a; --dim:#5a5a5a; --red:#ff6b61; --intel:#7fe9ff;
    --display:"Inter Tight","Helvetica Neue",Helvetica,Arial,sans-serif; --mono:"JetBrains Mono",ui-monospace,Menlo,monospace; color-scheme:dark; }
  * { box-sizing:border-box; }
  body { margin:0; background:var(--bg); color:var(--fg); font:14px/1.5 var(--display); }
  main { max-width:1120px; margin:0 auto; padding:28px 16px 64px; }
  a { color:inherit; }
  .top { display:flex; justify-content:space-between; gap:16px; font:500 11px var(--mono); letter-spacing:.05em; color:var(--mut); }
  .top a { text-decoration:none; } .top a:hover { color:var(--fg); }
  h1 { font-size:clamp(32px, 6vw, 52px); font-weight:700; letter-spacing:-.03em; margin:28px 0 6px; line-height:1; }
  .lede { color:var(--mut); max-width:62ch; margin:0 0 28px; }
  .tiles { display:grid; grid-template-columns:repeat(4, minmax(0, 1fr)); border-top:1px solid var(--line2); }
  .tile { padding:14px 16px 16px 0; display:flex; flex-direction:column; gap:3px; min-width:0; }
  .tile + .tile { padding-left:16px; border-left:1px solid var(--line); }
  .tile span { color:var(--mut); font-size:12px; } .tile b { font-size:22px; font-weight:600; letter-spacing:-.01em; } .tile small { color:var(--dim); font-size:12px; }
  .tile.bad b, .tile.warn small { color:var(--red); }
  .alert { border-left:2px solid var(--red); padding:8px 12px; margin:20px 0 0; color:var(--fg); background:rgba(255,107,97,.06); }
  .note { color:var(--intel); margin:20px 0 0; }
  .tabs { display:flex; gap:20px; margin:36px 0 0; border-bottom:1px solid var(--line); }
  .tabs a { text-decoration:none; color:var(--mut); padding:0 0 10px; border-bottom:2px solid transparent; margin-bottom:-1px; }
  .tabs a.on { color:var(--fg); border-color:var(--fg); } .tabs a i { font:normal 11px var(--mono); color:var(--dim); margin-left:4px; }
  .wrap { overflow-x:auto; }
  table { width:100%; border-collapse:collapse; font-variant-numeric:tabular-nums; }
  th, td { text-align:left; padding:9px 14px 9px 0; border-bottom:1px solid var(--line); white-space:nowrap; vertical-align:baseline; }
  thead th { color:var(--mut); font-weight:500; font-size:12px; padding-top:14px; }
  td.n, th.n { text-align:right; padding-right:22px; }
  tr.day th { color:var(--fg); font-weight:600; padding-top:22px; border-bottom-color:var(--line2); }
  tr.failed td { border-bottom:0; } tr.why td { color:var(--mut); white-space:normal; padding-top:0; font-size:13px; }
  time { font-family:var(--mono); font-size:13px; }
  .bad { color:var(--red); font-style:normal; } .dim { color:var(--dim); }
  .empty { color:var(--mut); padding:28px 0; }
  .foot { color:var(--dim); font-size:12px; margin-top:20px; max-width:70ch; }
  @media (max-width:720px) { .tiles { grid-template-columns:1fr 1fr; } .tile:nth-child(3) { padding-left:0; border-left:0; } .tile:nth-child(n+3) { border-top:1px solid var(--line); } .hide-sm { display:none; } }
</style></head><body><main>
<div class="top"><a href="/gov">← The ministries</a><span>Ministry server</span></div>
<h1>Scans</h1>
<p class="lede">Every scan of Terra Nostra the server has run, newest first. A scan reads every town, nation and player from the EarthMC API, then writes the day's reports. One runs each hour, and another a few minutes after the new day.</p>
<div class="tiles">${tiles}</div>${alert}
<nav class="tabs">${tab("ok", "Successful", ok.length)}${tab("failed", "Failed", bad.length)}${tab("all", "All", scans.length)}</nav>
<div class="wrap">${list.length ? `<table><thead><tr><th>Started (UTC)</th><th>Result</th><th class="n">Took</th><th class="n">Towns</th><th class="n hide-sm">Nations</th><th>API requests</th><th>Reports</th></tr></thead><tbody>${rows}</tbody></table>`
  : `<p class="empty">${show === "failed" ? "No scan has failed." : "No scans recorded yet."}</p>`}</div>
<p class="foot">The server keeps the last ${num(2400)} scans, about a hundred days. API requests are those the scan itself made; a refused request is one EarthMC answered with an error, such as HTTP 401 for a missing or wrong key or 429 for too many requests. Scans from before this page was added show no request count.</p>
</main>
<script>
// times are in UTC, like the Briefing Room's; hovering one shows it in the reader's own time zone
document.querySelectorAll("time").forEach(t => { t.title = new Date(t.dateTime).toLocaleString(undefined, { weekday:"short", day:"numeric", month:"short", hour:"2-digit", minute:"2-digit" }) + " your time"; });
</script>
</body></html>`;
}

module.exports = { scansPage };
