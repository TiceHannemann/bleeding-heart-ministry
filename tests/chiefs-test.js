// Chief briefs (server/chiefs.js, docs/CHIEFS.md), without the network: a synthetic archive and stand-in modules,
// then the real route over HTTP. Asserts the 3,000-byte cap (also under a flood of long reports), the response shape,
// the rules on numbers and sources, and that an unset CHIEF_READ_TOKEN answers 503 rather than opening the door.
// Usage: node tests/chiefs-test.js        (prints "no errors" when everything holds)
const path = require('path'), fs = require('fs'), os = require('os'), zlib = require('zlib'), http = require('http');
const express = require(path.join(__dirname, '../server/node_modules/express'));
const chiefs = require('../server/chiefs.js');
const fails = [], check = (ok, what) => { if (!ok) fails.push(what); console.log((ok ? 'ok   ' : 'FAIL ') + what); };
const DAY = 864e5, H = 36e5, now = Date.now(), dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bh-chiefs-'));

// ---- a synthetic archive: the parts the briefs read, and a bulky last scan they must skip ----
const nations = ['Bleeding_Heart', 'Sumer', 'Persia', 'Rome', 'Carthage', 'Gaul'];
const pt = (t, o = {}) => [t, o.a30 ?? 40, 20, 60, o.towns ?? 8, 400, 9000, 1, 1, o.falling ?? 0, o.take ?? 0, o.dHQ ?? null, 0, 0];
const series = nations.map(n => ({ name:n, pts:[pt(now - 9 * DAY), pt(now - 25 * H, n === 'Persia' ? { dHQ:4000, falling:1 } : {}), pt(now - H, n === 'Persia' ? { dHQ:2500, falling:4, take:60 } : n === 'Rome' ? { falling:2 } : {})] }));
const ev = (hAgo, o) => ({ at:now - hAgo * H, ...o });
const events = [
  ev(200, { type:'town_ruin', ns:['Rome'], town:'Old' }), // older than the eight days kept
  ev(3, { type:'enemy_add', ns:['Persia', 'Bleeding_Heart'], who:'Bleeding_Heart' }),
  ev(5, { type:'ally_drop', ns:['Rome', 'Gaul'], who:'Gaul' }),
  ev(6, { type:'leader_change', ns:['Carthage'], from:'OldKing', to:'NewKing' }),
  ...[1, 2, 3, 4, 5, 6].map(h => ev(h, { type:'town_ruin', ns:['Carthage'], town:'C' + h })),
  ev(30, { type:'town_ruin', ns:['Rome'], town:'R1' }),
];
const frame = { at:now - H, t:{ Heartstone:{ na:'Bleeding_Heart' } }, n:{ Bleeding_Heart:{ al:['Sumer'], en:['Persia'] }, Persia:{ al:[], en:['Bleeding_Heart'] }, Sumer:{ al:['Bleeding_Heart'], en:[] } } };
// about 25 MB of last scan, with quotes, braces and brackets inside strings to trip a careless lexer
const lastScan = { at:now - H, details:Array.from({ length:12000 }, (_, i) => ({ name:'Town' + i, board:'a "quoted" {brace} [bracket], comma: "' + 'x'.repeat(1800), nation:{ name:nations[i % 6] } })), lastOnline:{}, premium:{}, npc:{} };
const archive = { kind:'bleeding-heart-archive', v:1, server:true, exported:now, stats:{ scans:500 }, frame, lastScan, ml:{}, signals:[], series, frameKeys:[], frames:[], events, visits:[], predictions:[] };
const file = path.join(dir, 'archive.json.gz');
fs.writeFileSync(file, zlib.gzipSync(JSON.stringify(archive)));
fs.mkdirSync(path.join(dir, 'runs', '20261203T1003Z'), { recursive:true });
fs.writeFileSync(path.join(dir, 'runs', '20261203T1003Z', 'manifest.json'), JSON.stringify({ home:'Bleeding_Heart', events24h:12 }));

// ---- stand-in modules ----
const sig = (hAgo, o) => ({ type:'war_or_hostility', nations:['Sumer', 'Persia'], summary:'Sumer formally denounced Persia and closed its embassy.', confidence:'high', status:'announced_officially', importance:4,
  at:now - hAgo * H, last:now - hAgo * H, servers:1, sources:[{ guild:'The Nostra Times News', channel:'nostra-times', id:'1567159686325870656' }], ...o });
let SIGNALS = [sig(4), sig(8, { type:'alliance', nations:['Gaul', 'Carthage'], summary:'Gaul and Carthage signed an alliance.', importance:3, confidence:'moderate', status:'reported' })];
let lastOk = now - 30 * 6e4, financeThrows = false;
const fin = { series:{ nations:{ Rome:[[now - 25 * H, 50000], [now - H, 20000]], Gaul:[[now - 25 * H, 8000], [now - H, 8100]] }, global:Array.from({ length:8 }, (_, i) => [now - (7 - i) * 22 * H, 1e6, 0, 0, 0, 10, i === 7 ? 400 : 100 + i]) } };
const D = {
  collector:{ status:() => ({ lastOk, archiveVersion:'1', running:false }) },
  signals:{ events:() => SIGNALS },
  finance:{ get _state() { if (financeThrows) throw new Error('state unreadable at /data/finance/state.json'); return fin; }, status:() => ({ deepAt:now - 3 * H, deepErr:null }) },
  keyed:{ snapshot:() => ({ bank:{ town:{ name:'Heartstone', bal:2000, entries:[{ at:now - 30 * H, bal:9000 }, { at:now - 2 * H, bal:2000 }] } } }) },
  population:{ nationOf:() => null, status:() => ({ at:now - 2 * H }), snapshot:() => ({ at:now - 2 * H, daily:Array.from({ length:30 }, (_, i) => [Math.floor(now / DAY) * DAY - (29 - i) * DAY, i === 29 ? 90 : 20]),
    moves:[...Array.from({ length:6 }, (_, i) => ['P' + i, 'Rome', 'Gaul', null, null, now - 3 * H]), ...Array.from({ length:4 }, (_, i) => ['Q' + i, 'Carthage', 'Sumer', null, null, now - 3 * H])] }) },
  combat:{ snapshot:() => ({ live:true, last:now - H, daily:[...Array.from({ length:29 }, () => [0, 3]), [0, 40]], conflicts:[{ A:'Persia', B:'Sumer', kind:'war', last:now - 2 * H }, { A:'Rome', B:'Gaul', kind:'skirmish', last:now - 2 * H }] }) },
  warroom:{ read:() => ({ raids:[{ status:'claimed', town:'X', claimedBy:'Officer', at:now - 3 * DAY, upd:now - 3 * DAY }, { status:'open', town:'Y' }] }) },
  runsDir:path.join(dir, 'runs'), archive:file, warm:false,
};
const C = chiefs.create(D);
const bytes = b => Buffer.byteLength(JSON.stringify(b));
const shapeOk = (b, m) => JSON.stringify(Object.keys(b)) === JSON.stringify(['ministry', 'at', 'window_hours', 'stale', 'headline', 'changed', 'extremes', 'unknowns']) && b.ministry === m && b.window_hours === 24
  && typeof b.headline === 'string' && b.headline && Array.isArray(b.changed) && b.changed.length <= 5 && b.extremes.length <= 3 && b.unknowns.length <= 3
  && b.changed.every(c => c.what && c.so_what && ['low', 'moderate', 'high'].includes(c.confidence)) && b.extremes.every(x => x.metric && typeof x.value === 'number' && x.why_extreme);
const noFigures = b => ![b.headline, ...b.changed.flatMap(c => [c.what, c.so_what])].some(s => /\d/.test(s));
const noSources = b => !/Nostra Times|nostra-times|1567159686|OldKing|NewKing|Officer/.test(JSON.stringify(b));

(async () => {
  // the streaming reader keeps what it is asked for and skips the rest, chunk boundaries and awkward strings included
  const got = await chiefs.readArchive(file, { stats:'whole', frame:'whole', events:() => {} });
  check(got.stats?.scans === 500 && got.frame?.n?.Persia && !('lastScan' in got), 'the archive reader returns the parts asked for and skips the rest');
  let n = 0; await chiefs.readArchive(file, { lastScan:'whole' }).then(x => { n = x.lastScan?.details?.length; });
  check(n === 12000, 'it reads a 25 MB part across chunk boundaries, quotes and brackets in strings included');

  const B = {};
  for (const m of chiefs.MINISTRIES) {
    const t0 = Date.now(); B[m] = await C.brief(m); const ms = Date.now() - t0;
    check(bytes(B[m]) <= chiefs.CAP, `${m}: ${bytes(B[m])} bytes, within the 3,000-byte cap`);
    check(shapeOk(B[m], m), `${m}: the response has exactly the specified shape`);
    check(noFigures(B[m]), `${m}: no figures outside "extremes"`);
    check(noSources(B[m]), `${m}: no sources, message ids or named players`);
    console.log(`     ${m} (${ms} ms): ${B[m].headline}`);
  }
  check(/Persia/.test(B.intel.changed[0]?.what || '') && /Kingdom/.test(B.intel.changed[0]?.so_what || ''), 'intel leads with what touches the Kingdom (an enemy declared)');
  check(B.intel.changed.some(c => /Sumer formally denounced/.test(c.what)) && !B.intel.changed.some(c => /OldKing|NewKing/.test(c.what)), 'intel carries reports and the server\'s own records, without naming players');
  check(B.attack.changed.some(c => /Persia.*closer/.test(c.what)) && B.attack.changed.some(c => /Carthage fell to ruin/.test(c.what)), 'attack reports an enemy closing in and towns fallen today');
  check(B.attack.extremes.some(x => x.metric === 'towns_ruined_24h') && B.attack.extremes.some(x => x.metric === 'kills_today'), 'attack flags a wave of ruins and of kills as extremes, with why');
  check(/Kingdom's town treasury/.test(B.finance.changed[0]?.what || '') && B.finance.changed.some(c => /Rome's wealth/.test(c.what)) && !B.finance.changed.some(c => /Gaul/.test(c.what)), 'finance reports the Kingdom\'s own books first and only swings that are the story');
  check(B.population.changed.some(c => /Rome lost/.test(c.what)) && B.population.changed.some(c => /Carthage lost/.test(c.what)), 'population reports towns lost and members leaving');
  check(B.population.extremes.some(x => x.metric === 'new_players_today'), 'population flags a surge of newcomers');

  // a flood of long reports, with multi-byte names, must not break the cap
  SIGNALS = Array.from({ length:200 }, (_, i) => sig(1 + (i % 20), { importance:5, nations:['Ñağıłóśćż' + i, 'Persia'], summary:'Ñağıłóśćż ' + i + ' denounced Persia, ' + 'ünd so weiter, '.repeat(40) }));
  const flood = await C.brief('intel');
  check(bytes(flood) <= chiefs.CAP && flood.changed.length >= 1, `under a flood of 200 long reports the brief stays within the cap (${bytes(flood)} bytes, ${flood.changed.length} entries kept)`);
  SIGNALS = [];
  // nothing happened: an empty day is reported as empty, not invented
  const quiet = await chiefs.create({ ...D, archive:path.join(dir, 'none.json.gz') }).brief('intel');
  check(quiet.changed.length === 0 && /No change/.test(quiet.headline) && quiet.unknowns.some(u => /could not be read/.test(u)), 'a quiet day with no archive returns empty arrays and says what is unknown');
  // a stale scan, and a module that throws
  lastOk = now - 3 * H; const stale = await C.brief('attack'); lastOk = now - 30 * 6e4;
  check(stale.stale === true && /two hours/.test(stale.unknowns[0] || ''), 'a scan older than two hours sets "stale" and says so first among the unknowns');
  financeThrows = true; const broken = await C.brief('finance'); financeThrows = false;
  check(broken.changed.length === 0 && broken.extremes.length === 0 && broken.unknowns.some(u => /could not be read/.test(u)) && !/\/data/.test(JSON.stringify(broken)), 'a module that throws gives empty fields and the reason, without file paths');

  // ---- a Kingdom without a nation: Ivory_Bay, a free town (docs/CHIEFS.md, "Home when the Kingdom is a free town") ----
  const town = (name, hb, o = {}) => ({ name, nation:o.nation ? { name:o.nation } : null, mayor:{ name:name + '_m' }, residents:(o.people || [name + '_m']).map(n => ({ name:n, uuid:'u' })),
    coordinates:{ homeBlock:hb, spawn:{ x:hb[0] * 16, z:hb[1] * 16 } }, stats:{ numTownBlocks:o.b ?? 20, maxTownBlocks:o.max ?? 40, numResidents:(o.people || [1]).length }, status:{ isRuined:!!o.ru, isOverClaimed:!!o.oc }, quarters:['x'.repeat(500)] });
  const ivory = ['Ivory_m', 'Ivory_a', 'Ivory_b'];
  const details = [town('Ivory_Bay', [100, 100], { people:ivory, b:36, max:36 }), town('Nearby', [110, 104], { people:['N1'] }), town('Grabby', [90, 95], { oc:true, b:50, max:30 }),
    town('Regional', [160, 140], { people:['R1'] }), town('Faraway', [2000, -900], { nation:'Persia', people:['F1'] }), ...Array.from({ length:3000 }, (_, i) => town('Filler' + i, [4000 + i, 4000], { nation:'Rome' }))];
  const lastOnline = { Ivory_m:now - 2 * H, Ivory_a:now - 30 * H, Ivory_b:now - 10 * DAY, N1:now - 40.5 * DAY, R1:now - 41 * DAY, F1:now - 41.9 * DAY };
  const fr = (at, r) => ({ at, t:{ Ivory_Bay:{ na:'', x:1600, z:1600, b:36, r }, Nearby:{ na:'', x:1760, z:1664, b:20, r:1 }, Faraway:{ na:'Persia', x:32000, z:-14400, b:20, r:1 } }, n:{} });
  const tEvents = [ev(2, { type:'town_new', ns:[], town:'Freshling', x:1700, z:1550 }), ev(3, { type:'town_ruin', ns:['Persia'], town:'FarRuin', x:32000, z:-14400 }), ev(4, { type:'land', ns:[], town:'Regional', x:2560, z:2240, d:12 })];
  const tArchive = { kind:'bleeding-heart-archive', v:1, exported:now, stats:{ scans:9 }, frame:fr(now - H, 3), lastScan:{ at:now - H, details, lastOnline, premium:{}, npc:{}, nationDetails:{} },
    series:[], frameKeys:['a', 'b'], frames:[fr(now - 3 * DAY, 4), fr(now - 25 * H, 4), fr(now - H, 3)], events:tEvents };
  const tFile = path.join(dir, 'town.json.gz'); fs.writeFileSync(tFile, zlib.gzipSync(JSON.stringify(tArchive)));
  const nested = await chiefs.readArchive(tFile, { lastScan:{ lastOnline:'whole', details:() => {} } });
  check(nested.lastScan?.lastOnline?.Ivory_b === lastOnline.Ivory_b && !('details' in nested.lastScan), 'the reader picks single fields out of the last scan without keeping the rest');
  process.env.HOME_TOWN = 'Ivory_Bay'; delete process.env.HOME_NATION; // the manifest still names a nation; town mode must ignore it
  const TC = chiefs.create({ ...D, archive:tFile, combat:{ snapshot:() => null }, warroom:{ read:() => ({ raids:[] }) } });
  const ta = await TC.brief('attack'), whats = ta.changed.map(c => c.what);
  console.log('     town attack:', JSON.stringify(ta.changed.map(c => c.what)), JSON.stringify(ta.unknowns));
  check(/^Ivory_Bay lost one resident/.test(ta.headline), `the town's own exposure leads when it moves: "${ta.headline}"`);
  check(whats.some(w => /One of Ivory_Bay's three residents has not logged in for over a week/.test(w)), 'a resident gone quiet is reported, without naming them');
  const iNear = whats.findIndex(w => /^Nearby, within a few hundred blocks/.test(w)), iGrab = whats.findIndex(w => /^Grabby, within/.test(w)), iNew = whats.findIndex(w => /^Freshling was founded within/.test(w));
  check(iNear > 0 && iGrab > 0 && iNew > 0, 'near neighbours falling, overclaimed or newly founded are reported');
  check(!whats.some(w => /FarRuin|Faraway|Persia/.test(w)) || whats.findIndex(w => /FarRuin|Persia/.test(w)) > Math.max(iNear, iGrab, iNew), 'distant news ranks below everything near');
  check(ta.unknowns.filter(u => /holds no nation/.test(u)).length === 1 && !JSON.stringify(ta.changed).match(/\bally|allies|enem/i), 'the no-nation fact is stated once in unknowns, and nothing speaks of allies or enemies');
  check(bytes(ta) <= chiefs.CAP && noFigures(ta) && shapeOk(ta, 'attack'), `the free-town brief keeps the cap, the shape and the rule on figures (${bytes(ta)} bytes)`);
  check(ta.changed.some(c => /no claim blocks to spare/.test(c.so_what)), 'a town with no claim blocks to spare is told it cannot take the surplus next door');
  const ti = await TC.brief('intel');
  check(ti.unknowns.filter(u => /holds no nation/.test(u)).length === 1, 'the intel brief states the no-nation fact once too');
  process.env.HOME_NATION = 'Bleeding_Heart';
  check(!(await TC.brief('attack')).unknowns.some(u => /holds no nation/.test(u)), 'with HOME_NATION set, HOME_TOWN is ignored');
  delete process.env.HOME_NATION; delete process.env.HOME_TOWN;

  // the route over HTTP: 503 when the token is unset (whatever is sent), 403 without the right token, 404 for no such ministry
  const app = express(); app.get('/api/chief/:ministry', (req, res) => C.handler(req, res)); const srv = app.listen(8794);
  const get = (m, tok) => new Promise(r => http.get({ port:8794, path:'/api/chief/' + m, headers:tok == null ? {} : { 'x-chief-token':tok } }, res => { let b = ''; res.on('data', d => b += d); res.on('end', () => r({ code:res.statusCode, body:b, type:res.headers['content-type'] })); }));
  delete process.env.CHIEF_READ_TOKEN;
  const u1 = await get('intel'), u2 = await get('intel', ''), u3 = await get('intel', 'anything');
  check(u1.code === 503 && u2.code === 503 && u3.code === 503 && /not configured/.test(u1.body), 'with CHIEF_READ_TOKEN unset the route answers 503, not an open door, whatever header is sent');
  process.env.CHIEF_READ_TOKEN = 'a-long-test-token-0123456789';
  const r0 = await get('intel'), r1 = await get('intel', 'a-long-test-token-0123456789x'), r2 = await get('intel', 'b-long-test-token-0123456789'), r3 = await get('intel', 'ä-long-test-token-012345678');
  check([r0, r1, r2, r3].every(r => r.code === 403 && /x-chief-token/.test(r.body)), 'a missing, longer, same-length or multi-byte wrong token gets 403');
  const ok = await Promise.all(chiefs.MINISTRIES.map(m => get(m, 'a-long-test-token-0123456789')));
  check(ok.every(r => r.code === 200 && /json/.test(r.type) && Buffer.byteLength(r.body) <= chiefs.CAP && JSON.parse(r.body).headline), `the right token gets 200 and valid JSON for all four ministries (${ok.map(r => Buffer.byteLength(r.body)).join(', ')} bytes)`);
  check((await get('navy', 'a-long-test-token-0123456789')).code === 404, 'an unknown ministry is 404');
  srv.close();
  console.log(fails.length ? `${fails.length} failed` : 'no errors');
  process.exit(fails.length ? 1 : 0);
})();
