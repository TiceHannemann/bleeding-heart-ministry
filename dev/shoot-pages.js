// Full-page screenshots of every ministry page from the local server, for the layout audit.
// node dev/shoot-pages.js <outdir> [base] [pages,comma,separated] [width]
const path = require("path"), fs = require("fs");
const repo = path.join(__dirname, "..");
const { chromium } = require(path.join(repo, "server/node_modules/playwright"));
const out = process.argv[2], base = process.argv[3] || "http://localhost:8790";
const pages = (process.argv[4] || "ruins,overclaim,warroom,dossier,moves,briefings,forecasts,rankings,recruits,migration,markets,property,flows,ledger").split(",");
const W = +(process.argv[5] || 1280);
(async () => {
  fs.mkdirSync(out, { recursive:true });
  const b = await chromium.launch({ channel:"msedge" }), ctx = await b.newContext({ viewport:{ width:W, height:800 } }), p = await ctx.newPage(), errs = [];
  p.on("pageerror", e => errs.push(e.message));
  await p.goto(base + "/gov#ruins"); await p.waitForTimeout(2000);
  await p.click('button[data-ministry="attack"]').catch(() => {}); await p.waitForTimeout(12000);
  for (const pg of pages) {
    await p.evaluate(h => { location.hash = h; }, "#" + pg); await p.waitForTimeout(3500);
    const h = await p.evaluate(() => document.documentElement.scrollHeight);
    await p.screenshot({ path:path.join(out, `${pg}.png`), fullPage:true });
    const sizes = await p.evaluate(() => [...document.querySelectorAll("main section, main .panel, #mapWrap, .stats, #cards")].filter(e => e.offsetParent).map(e => `${e.id || e.className.split(" ")[0]}:${Math.round(e.getBoundingClientRect().height)}`).join(" "));
    console.log(pg, "height", h, "|", sizes.slice(0, 400));
  }
  console.log(errs.join("\n") || "no page errors"); await b.close();
})();
