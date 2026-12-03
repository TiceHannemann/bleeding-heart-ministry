// Run the Ministry server locally for looking at the pages (http://localhost:8790/gov). Uses the installed Edge.
// node dev/run-local.js   (after `npm install` in server/)
// Data goes to dev/local-data. Optional: put a real-data copy in dev/live-data first (it is copied once),
// and dev/kills.json ({kind:"kills", kills:[[at,killer,victim,id]]}) to see real fighting on Combat.
const path = require("path"), fs = require("fs");
const repo = path.join(__dirname, "..");
const src = path.join(__dirname, "live-data"), dst = path.join(__dirname, "local-data");
if (!fs.existsSync(dst)) fs.existsSync(src) ? fs.cpSync(src, dst, { recursive:true }) : fs.mkdirSync(dst, { recursive:true });
Object.assign(process.env, { DATA_DIR:dst, PORT:"8790", INSECURE_COOKIE:"1", SCAN_EVERY_MINUTES:"600", FINANCE_EVERY_HOURS:"24", CHAT_UPLOAD_TOKEN:"local-token", BROWSER_CHANNEL:"msedge" });
module.paths.unshift(path.join(repo, "server/node_modules"));
const pw = require(path.join(repo, "server/node_modules/playwright")), launch = pw.chromium.launch.bind(pw.chromium);
pw.chromium.launch = (o = {}) => launch({ channel:"msedge", ...o });
process.chdir(path.join(repo, "server"));
require(path.join(repo, "server/server.js"));
const kf = path.join(__dirname, "kills.json");
if (fs.existsSync(kf)) console.log("local kills:", require(path.join(repo, "server/combat.js")).add(JSON.parse(fs.readFileSync(kf, "utf8")).kills));
setTimeout(() => require(path.join(repo, "server/collector.js")).refresh(), 20000);
