// The EarthMC API key on every request. Since 19 November 2026 EarthMC refuses requests without a key on every
// endpoint, GET and POST alike. A key is made in game with `/api key create`, belongs to one player and is read
// from the EMC_KEY setting; it stays on the server and never reaches a browser, the archive or an error message.
// EarthMC reads it only from the header, `Authorization: Bearer <key>` (a "key" field in a POST body is no longer
// accepted). The keyless exception is https://api.earthmc.net/map/v1/town/, the little the web map shows.
const API = (process.env.EMC_API || "https://api.earthmc.net/v4").replace(/\/+$/, "");
const KEY = (process.env.EMC_KEY || "").trim();

const headers = (extra = {}) => ({ "User-Agent":"BleedingHeart-Ministry", ...(KEY ? { Authorization:"Bearer " + KEY } : {}), ...extra });

// one request to the API: GET without a body, POST with one
const emcFetch = (p, body, ms = 30e3) => fetch(API + p, { method:body ? "POST" : "GET", headers:headers({ "Content-Type":"application/json" }),
  body:body ? JSON.stringify(body) : undefined, signal:AbortSignal.timeout(ms) });

// The page the collector runs calls the API itself. Its requests are given the key header on their way out, so the
// page never holds it. Call this after any other routes: a fallback hands the request, key added, to the next
// handler, or to the network when there is none.
async function keyPage(ctx) {
  if (!KEY) return;
  await ctx.route(/^https:\/\/api\.earthmc\.net\//, r => {
    const q = r.request();
    if (q.method() === "OPTIONS") return r.fallback();
    return r.fallback({ headers:{ ...q.headers(), Authorization:"Bearer " + KEY } });
  });
}

if (!KEY) console.warn("EarthMC API key missing (EMC_KEY): EarthMC refuses every request without one, so no scan can succeed. Make one in game with /api key create.");

module.exports = { API, KEY, headers, emcFetch, keyPage };
