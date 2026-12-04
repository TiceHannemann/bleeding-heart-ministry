// End-to-end test of the hosted server: hourly collector against a fake EarthMC API, server-side sign-in,
// archive sync into a visitor's browser, and the hourly reports page.
// Run from the project folder:  cd server && npm install && cd .. && node tests/server-test.js
const path = require('path'), fs = require('fs'), os = require('os');
const { chromium } = require(path.join(__dirname, '../server/node_modules/playwright'));
process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'bh-srv-'));
process.env.PORT = '8799'; process.env.INSECURE_COOKIE = '1'; process.env.FINANCE_DEEP = 'off'; const OPEN = process.argv.includes('--open'); // --open: no password, the site is open to everyone
if (!OPEN) process.env.MINISTRY_PASSWORD = 'test-pass';

const now = Date.now(), off = (k, j) => [2, 20 + (k % 25), 35 + (k % 9), 50][j];
const NAT = ['Bleeding_Heart', 'Rome', 'Carthage', 'Gaul', 'Persia', 'Sparta', 'Troy', 'Ithaca'];
const A = { Bleeding_Heart:['Rome', 'Gaul'], Rome:['Bleeding_Heart', 'Sparta'], Gaul:['Bleeding_Heart'], Carthage:['Persia', 'Troy'], Persia:['Carthage', 'Ithaca'], Sparta:['Rome'], Troy:['Carthage'], Ithaca:['Persia'] };
const E = { Bleeding_Heart:['Carthage'], Carthage:['Bleeding_Heart', 'Rome'], Rome:['Carthage', 'Persia'], Persia:['Rome'], Sparta:['Troy'], Troy:['Sparta'], Gaul:[], Ithaca:[] };
let apiCalls = 0, pageKeyed = 0;
// a fake live map: one Rome player stands at the spawn of the Kingdom's capital for a while, then logs off
let feedOn = true, feedHits = 0;
require('http').createServer((req, res) => { feedHits++; res.setHeader('Content-Type', 'application/json');
  res.end(JSON.stringify({ players:feedOn ? [{ name:'R1_1', x:-12000, z:-4500, world:'minecraft_overworld' }] : [] })); }).listen(8797);
process.env.PLAYERS_FEED = 'http://127.0.0.1:8797/players.json';

// a fake of what an EarthMC API key unlocks: leaderboards, pursuits, the key owner's shops, skills and books, and the event stream
const KEY = 'test-key', seen = { auth:0, bodyKey:0, cool:0, boards:0 };
const pid = (k, j) => `00000000-0000-4000-8000-${String(k * 10 + j).padStart(12, '0')}`, tid = k => `00000000-0000-4000-9000-${String(k).padStart(12, '0')}`;
const townOf = k => k ? 'Town' + k : 'Bleeding_Heart';
const player = (k, j) => ({ name:`R${k}_${j}`, uuid:pid(k, j), town:{ name:townOf(k) }, nation:{ name:NAT[k % 8] } });
const ME = { name:'Me', uuid:'00000000-0000-4000-8000-999999999999', town:{ name:'Town3' }, nation:{ name:NAT[3] } };
require('http').createServer((req, res) => {
  const send = (code, body, type = 'application/json') => { res.writeHead(code, { 'Content-Type':type }); res.end(typeof body === 'string' ? body : JSON.stringify(body)); };
  if (req.url.startsWith('/events')) {
    if (req.headers.authorization !== 'Bearer ' + KEY) return send(401, 'Unauthorized', 'text/plain');
    seen.auth++;
    res.writeHead(200, { 'Content-Type':'text/event-stream' });
    const ev = (name, d) => res.write(`event: ${name}\ndata: ${JSON.stringify(d)}\n\n`), now = () => Math.floor(Date.now() / 1000);
    ev('open', { message:'Connected to the EarthMC API.' }); ev('listening', { valid:['NewDay'], invalid:[] });
    const keep = setInterval(() => res.write(': keepalive\n\n'), 5000);
    setTimeout(() => {
      ev('ShopSoldItem', { shop:{ item:'minecraft:diamond', price:40, amount:4, type:'selling', stock:8, location:{ x:-11900, y:64, z:-4400 } }, buyer:'R1_1', timestamp:now() });
      ev('ShopOutOfStock', { action:'out_of_stock', shop:{ item:'OAK_LOG', price:5, amount:64, type:'selling', stock:0, location:{ x:-11950, y:64, z:-4420 } }, timestamp:now() });
      ev('ResidentJoinedTown', { town:{ name:'Town3', uuid:tid(3) }, resident:{ name:'R5_2', uuid:pid(5, 2) }, timestamp:now() });
      // the newer events: a PvP kill anywhere (sent to everyone), a deposit in the key owner's town bank, a town put up for sale
      ev('PlayerDeathEvent', { player:{ name:'R2_3', uuid:pid(2, 3) }, killer:{ name:'R1_1', uuid:pid(1, 1) }, timestamp:now() });
      ev('TownTransactionEvent', { town:{ name:'Town3', uuid:tid(3) }, type:'DEPOSIT', amount:50, sender:'Me', receiver:'town-Town3', timestamp:now() });
      ev('NationTransactionEvent', { nation:{ name:NAT[3], uuid:'n3' }, type:'TRANSFER', amount:20, sender:'nation-' + NAT[3], receiver:'town-Town11', timestamp:now() });
      ev('TownSetForSale', { town:{ name:'Town7', uuid:tid(7) }, price:1234, timestamp:now() });
    }, 2000);
    const nd = setTimeout(() => ev('NewDay', { timestamp:now() }), 40000);
    req.on('close', () => { clearInterval(keep); clearTimeout(nd); });
    return;
  }
  let raw = ''; req.on('data', c => raw += c); req.on('end', () => {
    const b = raw ? JSON.parse(raw) : {}, q = b.query, u = req.url;
    // since 19 November 2026 EarthMC reads the key only from the header, on every request; a key in the body is a mistake
    if ('key' in b) seen.bodyKey++;
    if (req.headers.authorization !== 'Bearer ' + KEY) return send(401, 'API key required', 'text/plain');
    if (u === '/mcmmo-top') {
      if (++seen.boards === 3) { seen.cool++; return send(429, 'Too Many Requests. Try again in 2 second(s)', 'text/plain'); }
      const si = ['power', 'SWORDS', 'AXES', 'ARCHERY', 'CROSSBOWS', 'MACES', 'SPEARS', 'TRIDENTS', 'UNARMED', 'ACROBATICS', 'TAMING', 'MINING'].indexOf(q) + 1 || 13;
      const top = { skill:q, lastUpdated:Math.floor(Date.now() / 1000) };
      // Rome's R1 players lead the combat boards; the rest are spread over the other nations
      for (let r = 0; r < 25; r++) { const k = r < 3 ? 1 : ((si * 7 + r * 13 + seen.boards) % 199) + 1; top[r + 1] = { player:`R${k}_${r % 4}`, level:1000 - r * 30 - si }; }
      return send(200, [top]);
    }
    if (u === '/pursuits') return send(200, [{ PLAYER:{ name:'ores-mined', isActive:true, top:{ 1:{ player:pid(2, 1), score:5278 }, 2:{ player:pid(6, 0), score:4100 } } },
      TOWN:{ name:'residents-recruited', isActive:true, top:{ 1:{ town:tid(9), score:3 } } }, NATION:{ name:'koth-points', isActive:true, top:{} } }]);
    if (u === '/shop') return send(200, q[0] === ME.uuid ? [{ 0:{ item:'minecraft:diamond', price:40, amount:4, type:'selling', stock:8, location:{ x:-11900, y:64, z:-4400 } },
      1:{ item:'OAK_LOG', price:5, amount:64, type:'selling', stock:0, location:{ x:-11950, y:64, z:-4420 } } }] : []);
    if (u === '/mcmmo') return send(200, [{ name:'Me', SWORDS:950, AXES:400, MINING:300, ARCHERY:120 }]);
    if (u === '/players') return send(200, q.map(n => n === 'Me' || n === ME.uuid ? ME : /^R\d+_\d+$/.test(n) ? player(...n.slice(1).split('_').map(Number)) : n.startsWith('00000000-0000-4000-8000-') ? player(Math.floor(+n.slice(-12) / 10), +n.slice(-12) % 10) : null).filter(Boolean));
    if (u === '/towns') return send(200, q.map(n => n.startsWith('00000000') ? { name:townOf(+n.slice(-12)), uuid:n, nation:{ name:NAT[+n.slice(-12) % 8] } }
      : { name:n, stats:{ balance:487.5 }, bankhistory:n === 'Town3' ? [{ timestamp:Math.floor(Date.now() / 1000) - 7200, amount:25, balance:500, reason:'Deposit by Me' }, { timestamp:Math.floor(Date.now() / 1000) - 3600, amount:-12.5, balance:487.5, reason:'Town upkeep' }] : [] }));
    if (u === '/nations') return send(200, q.map(n => ({ name:n, stats:{ balance:1000 }, bankhistory:[] })));
    send(404, 'Not found', 'text/plain');
  });
}).listen(8796);
Object.assign(process.env, { EMC_API:'http://127.0.0.1:8796', EMC_KEY:KEY, EMC_PLAYER:'Me', KEYED_EVERY:'2', NEWDAY_DELAY_S:'5', CHAT_UPLOAD_TOKEN:'chat-token' });
// a small history, as tools/send-history.ps1 would send it
const HISTORY = { kind:'terra-nostra-history', v:1, asOf:'2026-10-01', title:'TERRA NOSTRA: A TEST HISTORY', basis:'A test archive.',
  summary:['Rome and Carthage have been rivals since the opening of the map.'],
  chapters:[{ title:'The Opening', from:'2026-04-17', to:'2026-04-30', paras:['Rome was founded first, and Carthage declared war on it within a week.'] }],
  themes:[{ title:'How Wars Are Fought', paras:['Mostly by overclaim.'] }],
  sources:[{ guild:'Rome Official', channels:['announcements'], kind:'own', nation:'Rome', messages:120, from:'2026-04-17', to:'2026-09-30', note:"Rome's own government." },
    { guild:'Test Press', channels:['news'], kind:'press', nation:null, messages:900, from:'2026-04-17', to:'2026-09-30', note:'A newspaper.' }],
  bias:['Rome speaks for itself; Carthage is seen only through the press.'], gaps:["Read Carthage's server."],
  timeline:[{ d:'2026-04-20', t:'Carthage declares war on Rome', n:['Carthage', 'Rome'], s:'press', c:'high' }] };
global.__collectorRoutes = async ctx => {
  await ctx.route('https://map.earthmc.net/**', r => r.abort());
  await ctx.route('https://api.earthmc.net/**', async r => {
    apiCalls++;
    const req = r.request(), u = req.url();
    // the collector adds the key header to the page's requests, and nothing to their bodies
    if (req.headers().authorization === 'Bearer ' + KEY && (req.method() !== 'POST' || !('key' in JSON.parse(req.postData())))) pageKeyed++;
    if (req.method() === 'GET' && u.endsWith('/nations')) return r.fulfill({ json:NAT.map(name => ({ name })) });
    if (req.method() === 'GET') return r.fulfill({ json:Array.from({ length:200 }, (_, i) => ({ name:i ? 'Town' + i : 'Bleeding_Heart' })) });
    const q = JSON.parse(req.postData()).query;
    if (u.endsWith('/nations')) return r.fulfill({ json:q.map(name => ({ name, king:{ name:'R' + NAT.indexOf(name) + '_0' }, capital:{ name:'Town' + NAT.indexOf(name) }, allies:A[name].map(n => ({ name:n })), enemies:E[name].map(n => ({ name:n })), stats:{ balance:1000 } })) });
    if (u.endsWith('/towns')) return r.fulfill({ json:q.map(n => { const k = n === 'Bleeding_Heart' ? 0 : +n.slice(4); const counted = [0, 1, 2, 3].filter(j => off(k, j) < 42).length;
      return { name:n, mayor:{ name:`R${k}_0` }, nation:{ name:NAT[k % 8] }, residents:[0, 1, 2, 3].map(j => ({ name:`R${k}_${j}` })), stats:{ numTownBlocks:14 + (k % 30), maxTownBlocks:8 + 8 * counted + 10, balance:(k * 37) % 900, forSalePrice:k === 7 ? 1234 : null },
        status:{ isPublic:k % 5 == 1, isRuined:k % 23 == 0 && k > 0 }, timestamps:{ registered:now - 100 * 864e5 }, coordinates:{ spawn:{ x:(k % 8) * 3500 - 12000, z:((k * 53) % 9000) - 4500 } } }; }) });
    return r.fulfill({ json:q.map(n => { const [k, j] = n.slice(1).split('_').map(Number); return { name:n, timestamps:{ lastOnline:now - off(k, j) * 864e5 } }; }) });
  });
};

(async () => {
  require('../server/server.js');
  const collector = require('../server/collector.js');
  const t0 = Date.now();
  while (!collector.status().lastOk && !collector.status().lastError && Date.now() - t0 < 10 * 6e4) await new Promise(r => setTimeout(r, 2000));
  const st = collector.status();
  console.log('collector:', st.lastOk ? 'ok' : 'FAILED ' + st.lastError, '| api calls', apiCalls, '| with the key', pageKeyed);
  // positions are recorded between scans: let the player stand there, leave, then export with a second scan
  await new Promise(r => setTimeout(r, 35000)); feedOn = false; await new Promise(r => setTimeout(r, 60000));
  while (collector.status().running) await new Promise(r => setTimeout(r, 1000)); // the new-day scan may be under way
  await collector.runOnce();
  console.log('feed polls:', feedHits, '| second scan:', collector.status().lastError || 'ok');
  const ks = collector.status().keyed;
  console.log('key:', `${ks.boards} boards, live stream ${ks.live}, ${ks.events} events, errors ${JSON.stringify(ks.errs)}`, '| stream auth', seen.auth, '| keys in bodies (should be 0)', seen.bodyKey, '| cooldowns honoured', seen.cool);
  console.log('new-day scan ran:', !!collector.status().newDayScan, '| scans so far', collector.status().recent.length);
  // the history: refused without the token, accepted with it, then refreshed into the archive without a scan
  const send = (body, token) => fetch('http://127.0.0.1:8799/api/history-import', { method:'POST', headers:{ 'Content-Type':'application/json', ...(token ? { 'x-chat-token':token } : {}) }, body:JSON.stringify(body) });
  const v0 = collector.status().archiveVersion;
  console.log('history upload without token:', (await send(HISTORY)).status, '| not a history:', (await send({ kind:'x' }, 'chat-token')).status, '| with token:', JSON.stringify(await (await send(HISTORY, 'chat-token')).json()));
  for (let i = 0; i < 60 && collector.status().archiveVersion === v0; i++) await new Promise(r => setTimeout(r, 1000));
  console.log('archive refreshed with the history:', collector.status().archiveVersion !== v0);
  // the Ministry of Population: two player scans a day apart, between which three Carthaginians join Rome
  const DAY = 864e5, pop = require('../server/population');
  const recs = moved => Array.from({ length:200 }, (_, k) => [0, 1, 2, 3].map(j => { const mv = moved && j === 3 && k % 8 === 2 && k < 30;
    return { n:`R${k}_${j}`, reg:now - (10 + k % 20) * DAY, last:now - off(k, j) * DAY, joined:mv ? now - 3600e3 : now - (k % 10 + 1) * DAY, town:mv ? 'Town1' : townOf(k), nation:mv ? 'Rome' : NAT[k % 8], bal:k * 3 + j }; })).flat()
    .concat([{ n:'Newbie1', reg:now - 2 * 3600e3, last:now - 600e3, town:null, nation:null, bal:5 }, { n:'Drifter', reg:now - 40 * DAY, last:now - DAY, town:null, nation:null, bal:900 }]);
  pop.ingest(recs(false), now - DAY, null);
  console.log('population:', JSON.stringify(pop.ingest(recs(true), now, null)), '| townless active:', pop.snapshot().totals.townlessActive, '| Rome net:', pop.snapshot().nations.find(n => n.n === 'Rome').net);
  // kills: a war between Carthage and Rome over four days, and a hunter from Persia killing across five nations
  const kills = [];
  for (let i = 0; i < 30; i++) { const c = `R${[2, 10, 18][i % 3]}_${i % 4}`, r = `R${[1, 9, 17][i % 3]}_${(i + 1) % 4}`; kills.push(i % 2 ? [now - (i % 4) * DAY - i * 6e4, c, r, 'w' + i] : [now - (i % 4) * DAY - i * 6e4, r, c, 'w' + i]); }
  for (let i = 0; i < 14; i++) kills.push([now - i * 3600e3, 'R4_1', `R${[1, 2, 3, 5, 6, 7][i % 6] + 8 * (i % 5)}_${i % 3}`, 'h' + i]);
  const kpost = (body, token) => fetch('http://127.0.0.1:8799/api/kills-import', { method:'POST', headers:{ 'Content-Type':'application/json', ...(token ? { 'x-chat-token':token } : {}) }, body:JSON.stringify(body) });
  console.log('kills upload without token:', (await kpost({ kind:'kills', kills })).status, '| not kills:', (await kpost({ kind:'x' }, 'chat-token')).status, '| with token:', (await (await kpost({ kind:'kills', kills }, 'chat-token')).json()).message);
  // a bridge export uploaded for the briefings also gives up its kills
  const bridge = { guild:{ name:'EarthMC' }, channel:{ name:'terra-nostra' }, messages:[{ id:'k1', type:'Default', timestamp:new Date(now - 6e4).toISOString(), content:'', author:{ name:'Bridge', isBot:true }, embeds:[{ author:{ name:'â˜  R3\\_1 was killed by R4\\_1' } }] }] };
  console.log('kills from a chat upload:', (await (await fetch('http://127.0.0.1:8799/api/chat-import', { method:'POST', headers:{ 'Content-Type':'application/json', 'x-chat-token':'chat-token' }, body:JSON.stringify(bridge) })).json()).kills);
  const v1 = collector.status().archiveVersion; await collector.refresh();
  for (let i = 0; i < 60 && collector.status().archiveVersion === v1; i++) await new Promise(r => setTimeout(r, 1000));
  const cs = require('../server/combat').snapshot(pop.nationOf);
  const kst = require('../server/keyed')._state;
  console.log('live events: kills', kst.liveKills, '| live kill on record:', require('../server/combat')._state.kills.some(k => String(k[3]).startsWith('sse:')),
    '| bank:', kst.bankLive.map(t => `${t.book} ${t.type} ${t.amt}`).join(', '), '| for sale:', JSON.stringify(Object.keys(kst.forSale)));
  // the same kill from the chat bridge a minute later is not counted twice
  const before = require('../server/combat')._state.kills.length;
  const live = require('../server/combat')._state.kills.find(k => String(k[3]).startsWith('sse:'));
  require('../server/combat').add([[(live ? live[0] : Date.now()) + 6e4, 'R1_1', 'R2_3', 'bridge-dup']]);
  console.log('bridge copy of a live kill counted again:', require('../server/combat')._state.kills.length !== before);
  console.log('combat:', `${cs.inWindow} kills`, '| conflicts:', cs.conflicts.slice(0, 2).map(c => `${c.A}-${c.B} ${c.kind} ${c.ab}:${c.ba}`).join(', '), '| hunter:', cs.players.filter(p => p.role === 'hunter').map(p => p.p).join(','));
  // the War Room: changing the plan needs the key (or, with a password, a signed-in officer)
  const wpost = (body, key) => fetch('http://127.0.0.1:8799/api/warroom', { method:'POST', headers:{ 'Content-Type':'application/json', ...(key ? { 'x-war-key':key } : {}) }, body:JSON.stringify(body) });
  const mark = { op:'add', by:'Tester', item:{ kind:'route', name:'Road to Carthage', note:'Bring boats', pts:[[-12000, -4500], [-8000, -2000], [-5000, 1500]] } };
  console.log('war room change without key:', (await wpost(mark)).status, '| bad mark:', (await wpost({ op:'add', item:{ kind:'route', pts:[[0, 0]] } }, 'chat-token')).status, '| with key:', JSON.stringify(await (await wpost(mark, 'chat-token')).json()));
  const leaks = [JSON.stringify(collector.status()), require('zlib').gunzipSync(fs.readFileSync(path.join(process.env.DATA_DIR, 'archive.json.gz'))).toString(), fs.readFileSync(path.join(process.env.DATA_DIR, 'keyed', 'state.json'), 'utf8')];
  console.log('key leaked into status/archive/state:', leaks.map(t => t.includes(KEY)).join('/'));
  const runs = fs.readdirSync(path.join(process.env.DATA_DIR, 'runs'));
  const files = fs.readdirSync(path.join(process.env.DATA_DIR, 'runs', runs[0]));
  console.log('run files:', files.join(', '));
  // the chiefs' briefs: closed while CHIEF_READ_TOKEN is unset, then every ministry within 3,000 bytes, read from this server's real data
  const chief = (m, tok) => fetch('http://127.0.0.1:8799/api/chief/' + m, { headers:tok ? { 'x-chief-token':tok } : {} });
  const unset = (await chief('intel', 'x')).status; process.env.CHIEF_READ_TOKEN = 'chief-test-token';
  const briefs = await Promise.all(['intel', 'attack', 'finance', 'population'].map(async m => { const r = await chief(m, 'chief-test-token'), t = await r.text(); return `${m} ${r.status} ${Buffer.byteLength(t)}B "${JSON.parse(t).headline}"`; }));
  console.log('chief briefs: unset token', unset, '| wrong token', (await chief('intel', 'chief-test-tokeX')).status, '|', briefs.join(' | '));
  delete process.env.CHIEF_READ_TOKEN;

  const b = await chromium.launch(process.env.BROWSER_CHANNEL ? { channel:process.env.BROWSER_CHANNEL } : {}), p = await (await b.newContext()).newPage(), errs = [];
  p.on('pageerror', e => errs.push(e.message));
  await p.route('https://**', r => r.abort());
  const base = 'http://127.0.0.1:8799';
  console.log('archive without sign-in:', (await p.goto(base + '/api/archive')).status());
  if (OPEN) {
    console.log('import refused when open:', (await p.request.post(base + '/api/import', { data:'{"kind":"bleeding-heart-archive"}' })).status());
    console.log('scan-now cooldown:', (await p.request.post(base + '/api/scan-now')).status());
    await p.goto(base + '/gov'); console.log('gov opens directly:', new URL(p.url()).pathname);
  } else {
    await p.goto(base + '/gov'); console.log('gov redirects to:', new URL(p.url()).pathname);
    await p.fill('#pw', 'wrong'); await p.click('button'); console.log('wrong password:', /Incorrect/.test(await p.textContent('.e')));
    await p.fill('#pw', 'test-pass'); await p.click('button'); await p.waitForURL(/\/gov/);
  }
  // first load pulls the server's archive and reloads into it
  await p.waitForFunction(() => typeof towns !== 'undefined' && towns.length > 0, null, { timeout:60000 });
  console.log('visitor sees:', await p.evaluate(() => `${towns.length} towns, ${nations.length} nations, ${ARCHIVE.scans} scans, ML made ${mlState().made}`));
  console.log('recorded visits:', await p.evaluate(() => MOVES.visits.map(v => `${v.player} of ${v.pn} in ${v.town} (${v.purpose})`).join('; ') || 'none'));
  const shot = name => p.screenshot({ path:path.join(process.env.DATA_DIR, name + '.png') });
  console.log('ministry picker shown:', await p.evaluate(() => document.body.classList.contains('portal')), '| buttons:', (await p.locator('.p-dept').allInnerTexts()).join(', '));
  await shot('picker');
  await p.click('[data-ministry="intel"]'); await p.waitForTimeout(800);
  console.log('picked intel, password asked:', await p.evaluate(() => !document.getElementById('gate').hidden), '| in ministry:', await p.evaluate(() => !document.body.classList.contains('portal')));
  await p.waitForSelector('#boot.done', { state:'attached', timeout:15000 }).catch(() => {}); await p.waitForTimeout(1500);
  console.log('straight into the ministry:', await p.evaluate(() => !document.body.classList.contains('landing')), '| scan buttons visible:', await p.isVisible('#scanBig'), await p.isVisible('#scan'));
  console.log('nav shows only intel pages:', await p.evaluate(() => [...document.querySelectorAll('nav.pages a')].filter(a => a.offsetParent).map(a => a.textContent.trim()).join(', ')));
  await p.hover('nav.pages a[href="#moves"]'); await p.waitForTimeout(300); await shot('intel');
  // Rankings: the leaderboards and pursuits from the API key
  await p.evaluate(() => { location.hash = '#rankings'; }); await p.waitForTimeout(1200);
  console.log('rankings:', await p.evaluate(() => `${Object.keys(KEYED.boards).length} boards, top nation ${fighting()[0]?.n}, me ${KEYED.me?.name}`), '| stats:', (await p.textContent('#rkStats')).replace(/\s+/g, ' '));
  console.log('power board rows:', await p.locator('#rkBoard tr').count() - 1, '| you on it:', await p.locator('#rkBoard .rk-me').count(), '| pursuits:', (await p.textContent('#rkPursuits')).replace(/\s+/g, ' ').slice(0, 140));
  await p.click('[data-rkskill="SWORDS"]'); await p.waitForTimeout(300);
  console.log('swords board title:', await p.textContent('#rkBoardH'), '| first row:', (await p.locator('#rkBoard tr').nth(1).innerText()).replace(/\s+/g, ' '));
  await shot('rankings');
  // Combat: kills, conflicts and hunters
  console.log('combat lead:', (await p.textContent('#cbLead')).replace(/\s+/g, ' ').slice(0, 220));
  console.log('conflicts:', await p.locator('#cbConflicts tr').count() - 1, '| first:', (await p.locator('#cbConflicts tr').nth(1).innerText()).replace(/\s+/g, ' '), '| killers:', (await p.locator('#cbPlayers tr').nth(1).innerText()).replace(/\s+/g, ' '));
  console.log('assessment names fighters:', await p.evaluate(() => /combat leaderboards/.test(docText(nationAssessment(findNation('Rome'), null, false)))), '| summary section:', await p.evaluate(() => /Fighting: Kills/.test(docText(intsum(false)))));
  console.log('assessment combat:', await p.evaluate(() => (docText(nationAssessment(findNation('Carthage'), null, false)).match(/In combat [^.]*\.[^.]*\./) || ['none'])[0]));
  // what allies get: no hostility scores, no servers read, no Kingdom section, no implications; an Alliance section instead
  console.log('releasable:', await p.evaluate(() => { const e = docText(intsum(false)), r = docText(intsum(true)), a = docText(nationAssessment(findNation('Carthage'), null, true));
    return JSON.stringify({ eyesHasScore:/hostility score/.test(e), relHasScore:/hostility score/.test(r), relAlliance:/THE ALLIANCE|The Alliance/.test(r), relKingdom:/\nTHE KINGDOM\n|\n\d+\. The Kingdom\n/i.test(r), relImplications:/Implications for/.test(a), relPosture:/posture toward/.test(a), relLength:r.length, eyesLength:e.length }); }));
  console.log('population in reports:', await p.evaluate(() => /Population and Migration/.test(docText(intsum(false)))), '| releasable names recruits:', await p.evaluate(() => /open to recruitment/.test(docText(intsum(true)))));
  // the History document in the Briefing Room
  await p.evaluate(() => { location.hash = '#briefings'; }); await p.waitForTimeout(800);
  console.log('history button shown:', await p.isVisible('#brHistBtn'));
  await p.click('#brHistBtn'); await p.waitForTimeout(800);
  const ht = await p.evaluate(() => docText(brDoc));
  console.log('history doc:', await p.evaluate(() => brDoc.docTitle), '| chapters in:', /THE OPENING/i.test(ht), '| coverage line:', (ht.match(/Against the latest scan[^.]*\./) || ['none'])[0].slice(0, 160));
  console.log('history annexes:', (ht.match(/Annex [A-C] â€” [^\n]*/g) || []).join(' | '), '| releasable drops sources:', await p.evaluate(() => !/Annex B/.test(docText(historyDoc(true)))));
  console.log('assessment coverage line:', await p.evaluate(() => (docText(nationAssessment(findNation('Carthage'), null, false)).match(/The Ministry (does not read|reads) [^.]*\./) || ['none'])[0]));
  await shot('history');
  await p.evaluate(() => { location.hash = '#rankings'; }); await p.waitForTimeout(800);
  await p.click('#rkNations tr[data-rknat="Rome"]'); await p.waitForTimeout(1200);
  console.log('nation click opens dossier:', await p.evaluate(() => location.hash + ' ' + selNation), '| fighters tile:', (await p.locator('#dossierPanel .dtile').first().innerText()).replace(/\s+/g, ' '));
  await p.click('.m-switch a[data-m="finance"]'); await p.waitForTimeout(1200);
  console.log('switched to finance:', await p.evaluate(() => document.body.dataset.m + ' / ' + document.body.dataset.page), '| visible nav:', await p.evaluate(() => [...document.querySelectorAll('nav.pages a')].filter(a => a.offsetParent).map(a => a.textContent.trim()).join(', ')));
  await shot('finance');
  // Ledger: the key owner's shops, trades, books and notices
  await p.evaluate(() => { location.hash = '#ledger'; }); await p.waitForTimeout(1200);
  console.log('ledger icon shown:', await p.isVisible('nav.pages a[href="#ledger"]'), '| shops', await p.locator('#lgShops tr').count() - 1, '| trades:', (await p.textContent('#lgTrades')).replace(/\s+/g, ' ').slice(0, 120));
  console.log('ledger live bank:', (await p.textContent('#lgBank')).replace(/\s+/g, ' ').slice(0, 160));
  console.log('ledger books:', (await p.textContent('#lgBank')).replace(/\s+/g, ' ').slice(0, 120), '| notices:', (await p.textContent('#lgNotices')).replace(/\s+/g, ' ').slice(0, 80), '| stats:', (await p.textContent('#finStats')).replace(/\s+/g, ' '));
  await shot('ledger');
  // Property Market: a town put up for sale since the last scan shows, marked new, with when it was listed
  await p.evaluate(() => { location.hash = '#property'; }); await p.waitForTimeout(1000);
  console.log('towns for sale:', (await p.textContent('#propTowns')).replace(/\s+/g, ' ').slice(0, 140));
  // the Ministry of Population
  await p.click('.m-switch a[data-m="population"]'); await p.waitForTimeout(1200);
  console.log('population:', await p.evaluate(() => document.body.dataset.m + ' / ' + document.body.dataset.page), '| lead:', (await p.textContent('#ppLead')).replace(/\s+/g, ' ').slice(0, 200));
  console.log('townless:', (await p.textContent('#ppTownless')).replace(/\s+/g, ' ').slice(0, 120), '| new:', (await p.textContent('#ppNew')).replace(/\s+/g, ' ').slice(0, 100));
  await shot('recruits');
  await p.evaluate(() => { location.hash = '#migration'; }); await p.waitForTimeout(1000);
  console.log('migration lead:', (await p.textContent('#pmLead')).replace(/\s+/g, ' ').slice(0, 200), '| moves:', (await p.locator('#pmMoves tr').nth(1).innerText()).replace(/\s+/g, ' '));
  await shot('migration');
  // the War Room: the mark sent above is on the plan; a waypoint placed on the map is saved for everyone
  await p.click('.m-switch a[data-m="attack"]'); await p.waitForTimeout(800);
  await p.evaluate(() => { location.hash = '#warroom'; }); await p.waitForTimeout(2500);
  console.log('war room plan:', (await p.textContent('#wrList')).replace(/\s+/g, ' ').slice(0, 160));
  await p.evaluate(() => { WR.key = 'chat-token'; WR.me = 'Officer Test'; });
  await p.click('[data-wrtool="target"]'); const box = await p.locator('#map').boundingBox();
  await p.mouse.click(box.x + box.width * 0.4, box.y + box.height * 0.5); await p.waitForTimeout(300);
  await p.fill('#wrName', 'Raid Town2'); await p.fill('#wrNote', 'Tonight, 21:00'); await p.click('[data-wract="save"]'); await p.waitForTimeout(1500);
  console.log('war room after placing:', (await p.textContent('#wrList')).replace(/\s+/g, ' ').slice(0, 220), '| server has:', (await (await p.request.get(base + '/api/warroom')).json()).items.map(x => `${x.kind}:${x.name} by ${x.by}`).join(', '));
  // the raid board and plans, moved from the old claude.ai War Room: one claim at a time, and no silent overwrite of a plan
  const wr = async (op, item, coll, by = 'Officer Test') => { const r = await p.request.post(base + '/api/warroom', { data:{ op, item, coll, by } }); return { s:r.status(), j:await r.json() }; };
  await p.click('[data-raidsug="0"]').catch(() => {}); await p.waitForTimeout(1500);
  let ws = await (await p.request.get(base + '/api/warroom')).json();
  console.log('raid suggested and added:', ws.raids.map(r => `${r.kind}:${r.town}:${r.status}`).join(', ') || 'none');
  const add = await wr('add', { kind:'scout', town:'Town3', note:'watch the gate' }, 'raids');
  ws = await (await p.request.get(base + '/api/warroom')).json(); const rid = ws.raids.find(r => r.town === 'Town3')?.id;
  console.log('raid by hand:', add.s, '| same town twice:', (await wr('add', { kind:'scout', town:'town3' }, 'raids')).j.error,
    '| claim:', (await wr('claim', { id:rid }, 'raids')).s, '| second claim:', (await wr('claim', { id:rid }, 'raids', 'Other')).j.error,
    '| done:', (await wr('done', { id:rid, loot:'two chests' }, 'raids')).s);
  await wr('add', { kind:'alliance', title:'Northern Pact', nations:['Rome', 'Gaul', 'Nowhere'] }, 'plans');
  ws = await (await p.request.get(base + '/api/warroom')).json(); const pl = ws.plans[0];
  console.log('plan saved:', (await wr('update', { id:pl.id, ver:pl.upd, body:'Terms agreed.' }, 'plans')).s, '| stale save refused:', (await wr('update', { id:pl.id, ver:pl.upd, body:'Old text' }, 'plans', 'Other')).j.error);
  await p.waitForTimeout(5000);
  console.log('board on page:', (await p.textContent('#wrRaids')).replace(/\s+/g, ' ').slice(0, 260));
  console.log('plans on page:', (await p.textContent('#wrPlans')).replace(/\s+/g, ' ').slice(0, 200));
  await shot('warroom');
  await p.click('.m-switch a[data-m="attack"]'); await p.waitForTimeout(1200); await shot('attack');
  console.log('purge countdown:', await p.textContent('#sysPurge'), '| new day known:', await p.evaluate(() => !!KEYED?.newDayAt));
  await p.click('.sysbar .crest'); await p.waitForTimeout(500);
  console.log('crest returns to picker:', await p.evaluate(() => document.body.classList.contains('portal')));
  await p.click('[data-ministry="intel"]'); await p.waitForTimeout(800);
  console.log('screenshots in:', process.env.DATA_DIR);
  console.log('checkboxes left:', await p.locator('#watchOn, #mvOn').count(), '| auto-scan says:', await p.textContent('#watchState'));
  await p.evaluate(() => { location.hash = '#moves'; }); await p.waitForTimeout(16000);
  console.log('visitor live feed:', await p.evaluate(() => MOVES.lastOk > 0 ? `ok, ${MOVES.online} online` : 'none: ' + MOVES.err));
  console.log('hourly link in nav:', await p.locator('nav.pages [data-hourly]').count());
  await p.evaluate(() => { location.hash = '#briefings'; }); await p.waitForTimeout(1500);
  console.log("today's briefing:", (await p.locator('#brToday button').allInnerTexts()).map(t => t.replace(/\s+/g, ' ')).join(' | '));
  console.log('earlier editions:', (await p.locator('#brEditions a').allTextContents()).map(t => t.replace(/\s+/g, ' ')).join(' | '));
  await p.locator('#brToday [data-today="nation"]').first().click(); await p.waitForTimeout(400);
  console.log('threat brief opens:', await p.evaluate(() => `${BR.kind} Â· ${BR.nation} Â· ${brDoc?.docTitle}`));
  await p.goto(base + '/gov/reports'); await p.waitForTimeout(500);
  console.log('old reports address goes to:', p.url());
  // the Scans page: every scan, with its API requests and whether EarthMC refused any
  const sj = await (await p.request.get(base + '/api/scans')).json();
  console.log('scan log:', sj.length, 'scans |', sj.filter(s => s.ok).length, 'ok | newest:', JSON.stringify({ ok:sj[0].ok, towns:sj[0].towns, api:sj[0].api, key:sj[0].key, run:!!sj[0].run, reports:sj[0].reports }));
  await p.goto(base + '/scans'); await p.waitForTimeout(300);
  console.log('scans page:', await p.locator('.tile').allInnerTexts().then(t => t.map(x => x.replace(/\s+/g, ' ')).join(' | ')),
    '| rows', await p.locator('tbody tr:not(.day):not(.why)').count(), '| summary link', await p.locator('tbody a[href$="intsum.pdf"]').count(),
    '| failed tab', await (await p.request.get(base + '/scans?show=failed')).text().then(t => /No scan has failed/.test(t)));
  await p.screenshot({ path:path.join(process.env.DATA_DIR, 'scans.png'), fullPage:true });
  const pdf = await p.request.get(base + '/reports/latest/intsum.pdf');
  console.log('intsum pdf:', pdf.status(), (await pdf.body()).slice(0, 8).toString());
  console.log('home page is the ministries:', await (await p.request.get(base + '/')).text().then(t => t.includes('MINISTRY_HOME') || /\/login/.test(t)));
  console.log(errs.join('\n') || 'no errors');
  await b.close(); await collector.closeBrowser(); process.exit(0);
})();
