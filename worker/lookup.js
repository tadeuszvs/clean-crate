/*
 * Clean Crate lookup helper (Cloudflare Worker).
 * GET /?q=Artist%20-%20Title  ->  JSON with what each store has, prices, free downloads, and track details.
 * Reads public store pages and public APIs, one search at a time, with results cached for 6 hours.
 * GET/PUT /sync?key=...  ->  stores one crate per sync key in Workers KV (binding: CRATE).
 * GET /suggest?q=...  ->  the most popular matching songs (from Deezer's public search), for the search dropdown.
 * Automation (needs the same sync key):  GET/PUT /auto (settings),  GET /dig (this week's dig),
 *   POST /dig/feedback (keep or skip),  POST /dig/run (build or continue the dig now).  GET /dig/status is public (ready or not).
 * Cron trigger (every hour): adds new SoundCloud likes and Apple Music playlist tracks to the crate,
 *   and builds the weekly dig from Saturday 6 pm Pacific so it is ready Sunday morning.
 */

const ALLOWED_ORIGINS = ['https://tadeuszvs.github.io', 'http://localhost:8000', 'http://127.0.0.1:8000'];
const UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Safari/605.1.15';
const MB_UA = 'CleanCrate/1.0 ( https://github.com/tadeuszvs/clean-crate )';
const TIMEOUT_MS = 9000;
const CACHE_SECONDS = 6 * 3600;

export default {
  async fetch(request, env, ctx) {
    const origin = request.headers.get('Origin') || '';
    const cors = {
      'Access-Control-Allow-Origin': ALLOWED_ORIGINS.includes(origin) ? origin : ALLOWED_ORIGINS[0],
      'Access-Control-Allow-Methods': 'GET, PUT, POST, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type, X-Clean-Crate-Base',
      'Access-Control-Expose-Headers': 'X-Clean-Crate-Saved',
      'Vary': 'Origin'
    };
    if (request.method === 'OPTIONS') return new Response(null, { headers: cors });
    const url = new URL(request.url);
    if (url.pathname === '/sync') return sync(request, url, env, cors);
    if (url.pathname === '/signal') return signal(url, env, cors, request);
    if (url.pathname === '/pair/new' || url.pathname === '/pair/claim') return pair(request, url, env, cors);
    if (url.pathname === '/suggest') return suggest(url, ctx, cors);
    if (url.pathname === '/crate/lookup' && request.method === 'POST') return crateLookupRoute(url, env, ctx, cors);
    if (url.pathname.startsWith('/auto') || url.pathname.startsWith('/dig')) return autoRoute(request, url, env, cors);
    const q = (url.searchParams.get('q') || '').trim().slice(0, 200);
    if (!q) return json({ error: 'Add ?q=Artist - Title' }, 400, cors);

    const r = await searchAll(q, ctx);
    return new Response(r.body, { headers: { ...cors, 'Content-Type': 'application/json', 'X-Cache': r.hit ? 'hit' : 'miss' } });
  },
  async scheduled(event, env, ctx) {
    ctx.waitUntil(runAllCrates(env));
  }
};

/* ---------------- store search (the page's lookups and the background ones) ---------------- */
async function searchAll(q, ctx) {
  const cacheKey = new Request('https://clean-crate-cache/v2?q=' + encodeURIComponent(q.toLowerCase()));
  const cache = caches.default;
  const hit = await cache.match(cacheKey);
  if (hit) return { body: await hit.text(), hit: true };
  const parsed = splitQuery(q);
  const [bandcamp, beatport, qobuz, itunes, musicbrainz, soundcloud] = await Promise.all([
    safe(() => searchBandcamp(parsed)),
    safe(() => searchBeatport(parsed)),
    safe(() => searchQobuz(parsed)),
    safe(() => searchItunes(parsed)),
    safe(() => searchMusicBrainz(parsed)),
    safe(() => searchSoundcloud(parsed))
  ]);
  const e = encodeURIComponent(parsed.text);
  const result = {
    query: q,
    parsed,
    checkedAt: new Date().toISOString(),
    sources: { bandcamp, beatport, qobuz, itunes, musicbrainz, soundcloud },
    links: {
      traxsource: 'https://www.traxsource.com/search/tracks?term=' + e,
      juno: 'https://www.junodownload.com/search/?q%5Ball%5D%5B%5D=' + e,
      soundcloud: 'https://soundcloud.com/search/sounds?q=' + e,
      discogs: 'https://www.discogs.com/search/?q=' + e + '&type=release',
      whosampled: 'https://www.whosampled.com/search/?q=' + e
    }
  };
  result.best = pickBest(result.sources);
  const body = JSON.stringify(result);
  const put = cache.put(cacheKey, new Response(body, { headers: { 'Content-Type': 'application/json', 'Cache-Control': 'max-age=' + CACHE_SECONDS } }));
  if (ctx && ctx.waitUntil) ctx.waitUntil(put); else await put;
  return { body, hit: false };
}

/* ---------------- background lookups (Dec 3, 2026) ----------------
   Songs added while no page is open (library check, streaming upgrades, likes) used to wait for someone to
   open Clean Crate. Now the helper prices them itself with the page's own rules (lookup-item.js): a couple per
   call, from the hourly run and whenever the companion asks. Only the looked-up song is written back. */
async function crateIdFor(key) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(key));
  return 'crate:' + [...new Uint8Array(digest)].map(b => b.toString(16).padStart(2, '0')).join('');
}
async function crateLookup(env, crateId, ctx, max) {
  const LI = globalThis.LookupItem;
  if (!LI || !env.CRATE) return { looked: 0, left: 0 };
  const crate = await kvJson(env, crateId, { items: [] });
  const queued = (crate.items || []).filter(i => i && !i.deleted && i.found === 'queued' && i.q)
    .sort((a, b) => (b.priority ? 1 : 0) - (a.priority ? 1 : 0) || (b.added || 0) - (a.added || 0));
  const todo = queued.slice(0, max);
  const done = [];
  const fetchHelper = q => searchAll(q, ctx).then(r => JSON.parse(r.body));
  const fetchJSON = u => fetch(u).then(r => r.json());
  for (const it of todo) {
    try { done.push(await LI.lookupItem(JSON.parse(JSON.stringify(it)), fetchHelper, fetchJSON)); }
    catch (e) { const x = JSON.parse(JSON.stringify(it)); x.found = 'error'; x.checkedAt = Date.now(); done.push(x); }
  }
  if (!done.length) return { looked: 0, left: queued.length };
  // write back only these songs, on the freshest copy we can read
  const fresh = await kvJson(env, crateId, { items: [] });
  const byId = new Map((fresh.items || []).map(i => [i.id, i]));
  const now = Date.now();
  for (const d of done) {
    const cur = byId.get(d.id);
    if (!cur || cur.deleted || cur.found !== 'queued') continue; // changed meanwhile: leave it
    d.updatedAt = now; d.lookedUpBy = 'helper';
    byId.set(d.id, d);
  }
  await kvPut(env, crateId, { items: [...byId.values()], savedAt: new Date().toISOString() });
  return { looked: done.length, left: queued.length - done.length };
}
async function crateLookupRoute(url, env, ctx, cors) {
  const key = url.searchParams.get('key') || '';
  if (!/^[A-Za-z0-9_-]{24,64}$/.test(key)) return json({ error: 'Bad sync key' }, 400, cors);
  const n = Math.max(1, Math.min(3, parseInt(url.searchParams.get('n'), 10) || 2));
  try { return json({ ok: true, ...(await crateLookup(env, await crateIdFor(key), ctx, n)) }, 200, { ...cors, 'Cache-Control': 'no-store' }); }
  catch (e) { return json({ error: String(e.message || e).slice(0, 200) }, 500, cors); }
}

/* ---------------- search suggestions ---------------- */

async function suggest(url, ctx, cors) {
  const q = (url.searchParams.get('q') || '').trim().slice(0, 120);
  if (q.length < 2) return json({ items: [] }, 200, cors);
  const cacheKey = new Request('https://clean-crate-cache/suggest/v2?q=' + encodeURIComponent(q.toLowerCase()));
  const hit = await caches.default.match(cacheKey);
  if (hit) return new Response(await hit.text(), { headers: { ...cors, 'Content-Type': 'application/json', 'X-Cache': 'hit' } });
  const [r, sc] = await Promise.all([
    get('https://api.deezer.com/search?limit=10&q=' + encodeURIComponent(q)),
    safe(() => soundcloudSearchList(q))
  ]);
  const j = r.ok ? await r.json() : {};
  const words = norm(q).split(' ').filter(Boolean);
  const scItems = (sc.items || []).filter(x => { const hay = ' ' + norm(x.rawTitle) + ' ' + norm(x.user) + ' '; return words.every(w => hay.includes(' ' + w + ' ')); })
    .slice(0, 3).map(x => ({ title: x.title, artist: x.artist, album: null, cover: null, duration: null, explicit: false, source: 'soundcloud', soundcloud: x.url, freeHint: x.freeHint }));
  const items = (j.data || []).filter(t => t && t.type === 'track').map(t => ({
    title: t.title,
    artist: t.artist && t.artist.name || '',
    album: t.album && t.album.title || null,
    cover: t.album && (t.album.cover_medium || t.album.cover) || null,
    duration: t.duration || null,
    explicit: !!t.explicit_lyrics,
    rank: t.rank || 0,
    deezer: t.link || null
  })).slice(0, 7).concat(scItems);
  const body = JSON.stringify({ items });
  ctx.waitUntil(caches.default.put(cacheKey, new Response(body, { headers: { 'Content-Type': 'application/json', 'Cache-Control': 'max-age=86400' } })));
  return new Response(body, { headers: { ...cors, 'Content-Type': 'application/json', 'X-Cache': 'miss' } });
}

/* ---------------- crate sync ---------------- */

const MAX_CRATE_BYTES = 8 * 1024 * 1024;

async function sync(request, url, env, cors) {
  if (!env.CRATE) return json({ error: 'Sync storage is not set up' }, 503, cors);
  const key = url.searchParams.get('key') || '';
  if (!/^[A-Za-z0-9_-]{24,64}$/.test(key)) return json({ error: 'Bad sync key' }, 400, cors);
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(key));
  const id = 'crate:' + [...new Uint8Array(digest)].map(b => b.toString(16).padStart(2, '0')).join('');
  // Dec 4: the crate passed 2 MB and merging it on every save ran past the free plan's few milliseconds of
  // computing time, so saves failed. A small "meta" record holds when it was last saved; a save that says
  // which save it started from (X-Clean-Crate-Base) and still matches is stored as is, with no parsing.
  // Anything else gets 409 and the sender fetches, merges on its side and tries again.
  const metaId = 'meta:' + id.slice(6);
  if (request.method === 'GET') {
    const stored = await env.CRATE.get(id);
    let meta = await kvJson(env, metaId, null);
    if (!meta) { meta = { savedAt: new Date().toISOString(), readNowAt: 0 }; await env.CRATE.put(metaId, JSON.stringify(meta)); }
    return new Response(stored || '{"items":[]}', { headers: { ...cors, 'Content-Type': 'application/json', 'Cache-Control': 'no-store', 'X-Clean-Crate-Saved': meta.savedAt } });
  }
  if (request.method === 'PUT') {
    const body = await request.text();
    if (body.length > MAX_CRATE_BYTES) return json({ error: 'Crate is too large to sync' }, 413, cors);
    const base = request.headers.get('X-Clean-Crate-Base') || '';
    const meta = await kvJson(env, metaId, null);
    const rn = /"readNowAt":(\d+)/.exec(body), rs = /"readStopAt":(\d+)/.exec(body);
    if (base && meta && meta.savedAt === base) {
      if (!/^\s*\{\s*"items"\s*:\s*\[/.test(body)) return json({ error: 'Expected {items: [...]}' }, 400, cors);
      const savedAt = new Date().toISOString();
      await env.CRATE.put(id, body);
      await env.CRATE.put(metaId, JSON.stringify({ savedAt, readNowAt: rn ? +rn[1] : (meta.readNowAt || 0), readStopAt: rs ? +rs[1] : (meta.readStopAt || 0) }));
      return json({ ok: true, savedAt }, 200, { ...cors, 'X-Clean-Crate-Saved': savedAt });
    }
    if (base) return json({ error: 'changed since you fetched it', savedAt: meta ? meta.savedAt : '' }, 409, cors);
    // old clients (no base): the merge, as before
    let data;
    try { data = JSON.parse(body); } catch (e) { return json({ error: 'Not JSON' }, 400, cors); }
    if (!data || !Array.isArray(data.items)) return json({ error: 'Expected {items: [...]}' }, 400, cors);
    const prev = await kvJson(env, id, { items: [] }); const byId = new Map((Array.isArray(prev.items) ? prev.items : []).filter(i => i && i.id).map(i => [i.id, i])); for (const it of data.items) { if (!it || !it.id) continue; const cur = byId.get(it.id); if (!cur || (it.updatedAt || 0) >= (cur.updatedAt || 0)) byId.set(it.id, it); }
    const savedAt = new Date().toISOString();
    await env.CRATE.put(id, JSON.stringify({ items: [...byId.values()], savedAt }));
    const p = byId.get('__prefs');
    await env.CRATE.put(metaId, JSON.stringify({ savedAt, readNowAt: (p && p.prefs && p.prefs.readNowAt) || (rn ? +rn[1] : 0), readStopAt: (p && p.prefs && p.prefs.readStopAt) || (rs ? +rs[1] : 0) }));
    return json({ ok: true, savedAt }, 200, { ...cors, 'X-Clean-Crate-Saved': savedAt });
  }
  return json({ error: 'Use GET or PUT' }, 405, cors);
}

// A tiny "anything new?" check for the companion (Dec 4): just the time of his last "Read my libraries now"
// tap, so the companion can check every few seconds without downloading the whole crate.
async function signal(url, env, cors, request) {
  if (!env.CRATE) return json({ error: 'Sync storage is not set up' }, 503, cors);
  const key = url.searchParams.get('key') || '';
  if (!/^[A-Za-z0-9_-]{24,64}$/.test(key)) return json({ error: 'Bad sync key' }, 400, cors);
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(key));
  const id = 'crate:' + [...new Uint8Array(digest)].map(b => b.toString(16).padStart(2, '0')).join('');
  // Dec 5: the companion also posts a small "where the read stands" note here, so the app shows Reading… and
  // Done within seconds instead of waiting for a whole-crate save.
  const statId = 'rstat:' + id.slice(6);
  if (request && request.method === 'POST') {
    const body = await request.text();
    if (body.length > 4096) return json({ error: 'Too large' }, 413, cors);
    try { JSON.parse(body); } catch (e) { return json({ error: 'Not JSON' }, 400, cors); }
    await env.CRATE.put(statId, body);
    return json({ ok: true }, 200, { ...cors, 'Cache-Control': 'no-store' });
  }
  const [meta, status] = await Promise.all([kvJson(env, 'meta:' + id.slice(6), null), kvJson(env, statId, null)]); // tiny records, no crate parsing
  return json({ readNowAt: (meta && meta.readNowAt) || 0, readStopAt: (meta && meta.readStopAt) || 0, savedAt: (meta && meta.savedAt) || '', status }, 200, { ...cors, 'Cache-Control': 'no-store' });
}

/* ---------------- pairing a computer: a short code instead of a long private link ---------------- */
const PAIR_ABC = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
async function pair(request, url, env, cors) {
  if (!env.CRATE) return json({ error: 'Storage is not set up' }, 503, cors);
  const nc = { ...cors, 'Cache-Control': 'no-store' };
  if (url.pathname === '/pair/new' && request.method === 'POST') {
    const key = url.searchParams.get('key') || '';
    if (!/^[A-Za-z0-9_-]{24,64}$/.test(key)) return json({ error: 'Bad sync key' }, 400, cors);
    const b = new Uint8Array(6); crypto.getRandomValues(b);
    const code = [...b].map(x => PAIR_ABC[x % PAIR_ABC.length]).join('');
    await env.CRATE.put('pair:' + code, JSON.stringify({ key, at: Date.now() }), { expirationTtl: 900 });
    return json({ code: code.slice(0, 3) + '-' + code.slice(3), expiresIn: 900 }, 200, nc);
  }
  if (url.pathname === '/pair/claim') {
    const code = (url.searchParams.get('code') || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
    if (code.length !== 6) return json({ error: 'That code should be 6 letters and numbers' }, 400, nc);
    const v = await kvJson(env, 'pair:' + code, null);
    if (!v || Date.now() - v.at > 900e3) return json({ error: 'That code is wrong or has expired. Get a new one in the app.' }, 404, nc);
    await env.CRATE.delete('pair:' + code);
    return json({ key: v.key }, 200, nc);
  }
  return json({ error: 'Use POST /pair/new or GET /pair/claim' }, 405, nc);
}

/* ---------------- helpers ---------------- */

function json(obj, status, headers) {
  return new Response(JSON.stringify(obj), { status, headers: { ...headers, 'Content-Type': 'application/json' } });
}

async function safe(fn) {
  try { return await fn(); }
  catch (err) { return { status: 'error', note: String(err && err.message || err).slice(0, 160), items: [] }; }
}

async function get(url, opts) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
  try {
    const r = await fetch(url, { redirect: 'follow', ...opts, signal: ctrl.signal, headers: { 'User-Agent': UA, 'Accept-Language': 'en-US,en;q=0.9', ...(opts && opts.headers) } });
    return r;
  } finally { clearTimeout(t); }
}

function decodeEntities(s) {
  return String(s)
    .replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&#x27;/g, "'")
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&nbsp;/g, ' ')
    .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(+n))
    .replace(/&amp;/g, '&');
}

function norm(s) {
  return String(s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .replace(/&/g, ' and ').replace(/[^a-z0-9]+/g, ' ').trim();
}
const SAME_SONG = /^(clean|explicit|dirty|original|original mix|album version|single version|extended|extended mix|extended version|radio edit)$/;
const VERSION_WORDS = /\b(remix(ed)?|edit|mix|dub|vip|bootleg|rework|refix|flip|instrumental|acapella|a cappella|version|extended|radio|clean|explicit|live|remaster(ed)?|sped up|slowed|mashup|blend)\b/;

function splitQuery(q) {
  const m = q.split(/\s+[-–—]\s+|\s+by\s+/i);
  if (m.length >= 2) return { artist: m[0].trim(), title: m.slice(1).join(' - ').trim(), text: q.replace(/\s+[-–—]\s+/, ' ') };
  return { artist: '', title: q, text: q };
}

/* How well an item matches what was asked: 0 (no) to 10 (exact). */
function scoreMatch(parsed, itemTitle, itemArtist) {
  const it = norm(itemTitle), ia = norm(itemArtist);
  if (parsed.artist) {
    const qt = norm(parsed.title), qa = norm(parsed.artist);
    const titleHas = qt.split(' ').every(w => (' ' + it + ' ').includes(' ' + w + ' '));
    const artistHas = qa.split(' ').every(w => (' ' + ia + ' ' + it + ' ').includes(' ' + w + ' '));
    if (!titleHas || !artistHas) return 0;
    const extra = it.replace(qt, '').replace(qa, '').trim();
    if (!extra) return 10;
    if (SAME_SONG.test(extra)) return 9;
    return VERSION_WORDS.test(extra) ? 7 : 5;
  }
  const words = norm(parsed.title).split(' ').filter(Boolean);
  const hay = ' ' + it + ' ' + ia + ' ';
  const hits = words.filter(w => hay.includes(' ' + w + ' ')).length;
  if (hits < words.length) return 0;
  return 6;
}
function matchLabel(score) { return score >= 10 ? 'exact' : score >= 9 ? 'same song' : score >= 7 ? 'version' : 'possible'; }

function money(value, currency) {
  if (value == null || isNaN(value)) return null;
  const sym = { USD: '$', EUR: '€', GBP: '£', CAD: 'CA$', AUD: 'A$', JPY: '¥' }[currency] || '';
  return { value: +value, currency: currency || null, display: sym ? sym + (+value).toFixed(2) : (+value).toFixed(2) + ' ' + (currency || '') };
}

/* ---------------- Bandcamp ---------------- */

async function searchBandcamp(parsed) {
  const r = await get('https://bandcamp.com/api/bcsearch_public_api/1/autocomplete_elastic', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'Accept': 'application/json' },
    body: JSON.stringify({ search_text: parsed.text, search_filter: 't', full_page: false, fan_id: null })
  });
  if (!r.ok) return { status: r.status === 403 || r.status === 429 ? 'blocked' : 'error', note: 'HTTP ' + r.status, items: [] };
  const j = await r.json();
  const hits = ((j.auto && j.auto.results) || [])
    .filter(x => x.type === 't')
    .map(x => ({ x, score: scoreMatch(parsed, x.name, x.band_name) }))
    .filter(h => h.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, 3);
  if (!hits.length) return { status: 'none', items: [] };
  const items = await Promise.all(hits.map(async ({ x, score }) => {
    const base = { title: x.name, artist: x.band_name, album: x.album_name || null, url: x.item_url_path, match: matchLabel(score), score };
    try { return { ...base, ...(await bandcampTrack(x.item_url_path)) }; }
    catch (e) { return { ...base, price: null, free: false, note: 'Open the page for price' }; }
  }));
  return { status: 'ok', items };
}

async function bandcampTrack(url) {
  const r = await get(url);
  if (!r.ok) throw new Error('HTTP ' + r.status);
  const html = await r.text();
  const m = html.match(/data-tralbum="([^"]*)"/);
  const t = m ? JSON.parse(decodeEntities(m[1])) : {};
  const cur = t.current || {};
  const info = (t.trackinfo && t.trackinfo[0]) || {};
  const buyStart = html.indexOf('class="buyItem');
  const buy = buyStart >= 0 ? html.slice(buyStart, buyStart + 6000) : '';
  const priceM = buy.match(/<span class="base-text-color">\s*([^<]+?)\s*<\/span>\s*<span class="buyItemExtra[^"]*">\s*([A-Z]{3})/);
  const freeButton = /Free Download/i.test(buy) || !!t.freeDownloadPage || info.has_free_download === true;
  const nyp = /name your price/i.test(buy) || cur.minimum_price === 0;
  const qual = (html.match(/Download available in ([0-9]{2}-bit\/[0-9.]+kHz)/) || [])[1] || null;
  let price = null;
  if (priceM) price = money(parseFloat(priceM[1].replace(/[^0-9.]/g, '')), priceM[2]);
  else if (!freeButton && cur.minimum_price) price = money(cur.minimum_price, null);
  const sellsDigital = info.is_downloadable !== false && (freeButton || nyp || price || /Buy Digital/i.test(buy));
  return {
    price,
    free: freeButton || (nyp && !price),
    nameYourPrice: nyp && !freeButton,
    formats: sellsDigital ? 'WAV, AIFF, FLAC, MP3' : null,
    quality: qual ? qual.replace('-bit/', '-bit / ').replace('kHz', ' kHz') : null,
    available: !!sellsDigital
  };
}

/* ---------------- Beatport ---------------- */

async function searchBeatport(parsed) {
  const r = await get('https://www.beatport.com/search/tracks?q=' + encodeURIComponent(parsed.text));
  if (!r.ok) return { status: r.status === 403 || r.status === 429 ? 'blocked' : 'error', note: 'HTTP ' + r.status, items: [] };
  const html = await r.text();
  const m = html.match(/<script id="__NEXT_DATA__" type="application\/json"[^>]*>([\s\S]*?)<\/script>/);
  if (!m) return { status: 'blocked', note: 'Page not readable', items: [] };
  const d = JSON.parse(m[1]);
  const queries = (d.props && d.props.pageProps && d.props.pageProps.dehydratedState && d.props.pageProps.dehydratedState.queries) || [];
  let tracks = [];
  for (const qu of queries) { const data = qu.state && qu.state.data && qu.state.data.data; if (Array.isArray(data)) { tracks = data; break; } }
  const items = tracks
    .map(t => {
      const artist = (t.artists || []).map(a => a.artist_name).join(', ');
      const full = t.track_name + (t.mix_name && t.mix_name !== 'Original Mix' ? ' (' + t.mix_name + ')' : '');
      return { t, artist, full, score: scoreMatch(parsed, full, artist) };
    })
    .filter(x => x.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, 3)
    .map(({ t, artist, full, score }) => ({
      title: full,
      artist,
      album: t.release && t.release.release_name || null,
      label: t.label && t.label.label_name || null,
      url: 'https://www.beatport.com/track/' + (norm(t.track_name).replace(/ /g, '-') || 'track') + '/' + t.track_id,
      price: t.price ? money(t.price.value, t.price.code) : null,
      free: false,
      formats: 'WAV, AIFF, FLAC, MP3',
      bpm: t.bpm || null,
      key: t.key_name || null,
      year: (t.publish_date || '').slice(0, 4) || null,
      available: t.sale_type !== 'stream',
      match: matchLabel(score),
      score
    }));
  return { status: items.length ? 'ok' : 'none', items };
}

/* ---------------- Qobuz ---------------- */

async function searchQobuz(parsed) {
  const r = await get('https://www.qobuz.com/us-en/search/tracks/' + encodeURIComponent(parsed.text));
  if (!r.ok) return { status: r.status === 403 || r.status === 429 ? 'blocked' : 'error', note: 'HTTP ' + r.status, items: [] };
  const html = await r.text();
  const re = /<a href="(\/[a-z]{2}-[a-z]{2}\/album\/[^"]+)" class="ListItem__title" title="([^"]*)"[\s\S]*?<p class="ListItem__artists">\s*([\s\S]*?)\s*<\/p>/g;
  const found = [];
  let m;
  while ((m = re.exec(html)) && found.length < 25) {
    const title = decodeEntities(m[2]).trim();
    const parts = decodeEntities(m[3].replace(/<[^>]+>/g, '')).split('•').map(s => s.trim());
    const score = scoreMatch(parsed, title, parts[0] || '');
    if (score > 0) found.push({ path: m[1], title, artist: parts[0] || '', album: parts[1] || null, score });
  }
  found.sort((a, b) => b.score - a.score);
  const top = found.slice(0, 2);
  if (!top.length) return { status: 'none', items: [] };
  const items = await Promise.all(top.map(async f => {
    const url = 'https://www.qobuz.com' + f.path;
    const base = { title: f.title, artist: f.artist, album: f.album, url, free: false, formats: 'FLAC (lossless)', match: matchLabel(f.score), score: f.score };
    try {
      const page = await (await get(url)).text();
      let price = null, albumPrice = null, quality = null;
      const tracks = [...page.matchAll(/data-track-v2="([^"]+)"/g)].map(x => { try { return JSON.parse(decodeEntities(x[1])); } catch (e) { return null; } }).filter(Boolean);
      const t = tracks.find(x => norm(x.item_name) === norm(f.title)) || tracks.find(x => norm(x.item_name).includes(norm(f.title)));
      if (t && t.price != null) price = money(t.price, 'USD');
      const ap = page.match(/"priceCurrency":"([A-Z]{3})","price":([0-9.]+)/);
      if (ap) albumPrice = money(parseFloat(ap[2]), ap[1]);
      const qm = page.match(/(\d{2})-Bit\s*\/?\s*([\d.]+)\s*kHz/i);
      quality = qm ? qm[1] + '-bit / ' + qm[2] + ' kHz' : 'CD quality or better';
      return { ...base, price, albumPrice, quality, available: true };
    } catch (e) { return { ...base, price: null, note: 'Open the page for price' }; }
  }));
  return { status: 'ok', items };
}

/* ---------------- Apple (reference price, lossy) ---------------- */

async function searchItunes(parsed) {
  const r = await get('https://itunes.apple.com/search?entity=song&limit=10&country=US&term=' + encodeURIComponent(parsed.text));
  if (!r.ok) return { status: 'error', note: 'HTTP ' + r.status, items: [] };
  const j = await r.json();
  const items = (j.results || [])
    .map(t => ({ t, score: scoreMatch(parsed, t.trackName, t.artistName) }))
    .filter(x => x.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, 2)
    .map(({ t, score }) => ({
      title: t.trackName, artist: t.artistName, album: t.collectionName || null,
      url: t.trackViewUrl, price: t.trackPrice > 0 ? money(t.trackPrice, t.currency) : null,
      free: false, formats: 'AAC 256 kbps (lossy)', lossy: true,
      year: (t.releaseDate || '').slice(0, 4) || null, lengthSec: t.trackTimeMillis ? Math.round(t.trackTimeMillis / 1000) : null,
      match: matchLabel(score), score
    }));
  return { status: items.length ? 'ok' : 'none', items };
}

/* ---------------- MusicBrainz (track facts) ---------------- */

async function searchMusicBrainz(parsed) {
  const esc = s => s.replace(/(["\\])/g, '\\$1');
  const query = parsed.artist
    ? 'recording:"' + esc(parsed.title) + '" AND artist:"' + esc(parsed.artist) + '"'
    : esc(parsed.title);
  const r = await get('https://musicbrainz.org/ws/2/recording?fmt=json&limit=8&query=' + encodeURIComponent(query), { headers: { 'User-Agent': MB_UA, 'Accept': 'application/json' } });
  if (!r.ok) return { status: 'error', note: 'HTTP ' + r.status, items: [] };
  const j = await r.json();
  const items = (j.recordings || [])
    .map(rec => {
      const artist = (rec['artist-credit'] || []).map(c => c.name + (c.joinphrase || '')).join('');
      return { rec, artist, score: scoreMatch(parsed, rec.title + (rec.disambiguation ? ' ' + rec.disambiguation : ''), artist) };
    })
    .filter(x => x.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, 3)
    .map(({ rec, artist, score }) => {
      const rel = (rec.releases || [])[0] || {};
      return {
        title: rec.title + (rec.disambiguation ? ' (' + rec.disambiguation + ')' : ''),
        artist,
        album: rel.title || null,
        year: (rec['first-release-date'] || rel.date || '').slice(0, 4) || null,
        lengthSec: rec.length ? Math.round(rec.length / 1000) : null,
        isrc: (rec.isrcs || [])[0] || null,
        url: 'https://musicbrainz.org/recording/' + rec.id,
        match: matchLabel(score), score
      };
    });
  return { status: items.length ? 'ok' : 'none', items };
}

/* ---------------- SoundCloud (public search page + the artist's own download link) ---------------- */

const FREE_TAG = /\s*[\(\[\{]?\s*(free\s*(download|dl)|out now|buy\s*=\s*free(\s*(download|dl))?|click buy[^\)\]]*)\s*[\)\]\}]?\s*/ig;
function scParse(rawTitle, userSlug, userName) {
  const freeHint = /free\s*(download|dl)|buy\s*=\s*free/i.test(rawTitle);
  const clean = decodeEntities(rawTitle).replace(FREE_TAG, ' ').replace(/\s+/g, ' ').trim();
  const m = clean.match(/^(.+?)\s*[-–—]\s+(.+)$/) || clean.match(/^(.+?)\s+[-–—]\s*(.+)$/) || clean.match(/^([^-–—]+?)-(.+)$/);
  const artist = m ? m[1].trim() : (userName || userSlug || '');
  const title = m ? m[2].trim() : clean;
  return { artist, title, freeHint };
}
async function soundcloudSearchList(text) {
  const r = await get('https://soundcloud.com/search/sounds?q=' + encodeURIComponent(text));
  if (!r.ok) return { status: r.status === 403 || r.status === 429 ? 'blocked' : 'error', note: 'HTTP ' + r.status, items: [] };
  const html = await r.text();
  const items = [];
  const re = /<li><h2><a href="(\/[^"\/]+\/[^"\/]+)">([^<]*)<\/a><\/h2><\/li>/g;
  let m;
  while ((m = re.exec(html)) && items.length < 10) {
    const rawTitle = decodeEntities(m[2]);
    const user = m[1].split('/')[1];
    const p = scParse(rawTitle, user);
    items.push({ url: 'https://soundcloud.com' + m[1], rawTitle, user, title: p.title, artist: p.artist, freeHint: p.freeHint });
  }
  return { status: 'ok', items };
}
async function soundcloudTrack(url) {
  const r = await get(url);
  if (!r.ok) throw new Error('HTTP ' + r.status);
  const html = await r.text();
  const m = html.match(/window\.__sc_hydration\s*=\s*(\[[\s\S]*?\]);\s*<\/script>/);
  if (!m) return {};
  const sound = (JSON.parse(m[1]).find(x => x.hydratable === 'sound') || {}).data || {};
  return {
    username: sound.user && sound.user.username || null,
    downloadable: !!sound.downloadable && sound.has_downloads_left !== false,
    purchaseUrl: sound.purchase_url || null,
    purchaseTitle: sound.purchase_title || null,
    artwork: sound.artwork_url ? sound.artwork_url.replace('-large.', '-t300x300.') : null,
    genre: sound.genre || null,
    lengthSec: sound.full_duration ? Math.round(sound.full_duration / 1000) : null,
    description: (sound.description || '').slice(0, 2000)
  };
}
function hostOf(u) { try { return new URL(u).hostname.replace(/^www\./, ''); } catch (e) { return ''; } }
async function searchSoundcloud(parsed) {
  const list = await soundcloudSearchList(parsed.text);
  if (list.status !== 'ok') return list;
  const hits = list.items
    .map(x => ({ x, score: Math.max(scoreMatch(parsed, x.title, x.artist), scoreMatch(parsed, x.artist + ' ' + x.title, x.user)) }))
    .filter(h => h.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, 3);
  if (!hits.length) return { status: 'none', items: [] };
  const items = await Promise.all(hits.map(async ({ x, score }) => {
    const base = { title: x.rawTitle, cleanTitle: x.title, artist: x.artist, url: x.url, match: matchLabel(score), score };
    let t = {};
    try { t = await soundcloudTrack(x.url); } catch (e) { return { ...base, free: x.freeHint, freeUrl: null, how: x.freeHint ? 'The title says free download. Open the track to find the link.' : null }; }
    const gate = t.purchaseUrl && (/free|download|\bdl\b/i.test(t.purchaseTitle || '') || x.freeHint || /hypeddit|toneden|fanlink|feature\.fm|dropbox|drive\.google|wetransfer|gate\.fm|smarturl/i.test(t.purchaseUrl));
    const descLink = !t.downloadable && !gate ? ((t.description || '').match(/https?:\/\/[^\s)]*(hypeddit|toneden|fanlink|dropbox|drive\.google|wetransfer|gate\.fm)[^\s)]*/i) || [])[0] : null;
    const freeUrl = t.downloadable ? x.url : gate ? t.purchaseUrl : descLink || null;
    const free = !!freeUrl;
    return {
      ...base,
      artist: x.artist || t.username,
      uploader: t.username || x.user,
      free,
      freeUrl,
      how: t.downloadable ? 'Download button on the SoundCloud page' : free ? 'Free download via ' + hostOf(freeUrl) : x.freeHint ? 'The title says free download. Check the track description.' : 'Stream only. No free download link found',
      cover: t.artwork || null,
      genre: t.genre || null,
      lengthSec: t.lengthSec || null,
      quality: 'Format set by the artist (often WAV or 320 MP3)'
    };
  }));
  return { status: 'ok', items };
}

/* ---------------- best option ---------------- */

function pickBest(sources) {
  const cands = [];
  for (const store of ['bandcamp', 'beatport', 'qobuz']) {
    const s = sources[store];
    if (!s || !s.items) continue;
    for (const it of s.items) {
      // Only the song that was asked for: no flips, edits, remixes or bootlegs unless the search names them.
      if (it.match === 'possible' || it.match === 'version' || it.available === false) continue;
      if (it.free) cands.push({ store, item: it, cost: 0 });
      else if (it.price && (!it.price.currency || it.price.currency === 'USD')) cands.push({ store, item: it, cost: it.price.value });
    }
  }
  if (!cands.length) {
    const sc = (sources.soundcloud && sources.soundcloud.items || []).filter(it => it.free && it.score >= 9)[0];
    return sc ? { store: 'soundcloud', title: sc.cleanTitle || sc.title, artist: sc.artist, url: sc.freeUrl, free: true, price: null, quality: sc.quality, match: sc.match, via: sc.how } : null;
  }
  const tier = c => (c.item.score >= 9 ? 0 : 1);
  cands.sort((a, b) => tier(a) - tier(b) || a.cost - b.cost);
  const b = cands[0];
  return { store: b.store, title: b.item.title, artist: b.item.artist, url: b.item.url, free: b.cost === 0, price: b.item.price, quality: b.item.quality || null, match: b.item.match };
}

/* =====================================================================
 * Automation: likes into the crate, and the weekly dig
 * KV keys (all in CRATE):
 *   auto:config  {crateId, soundcloud, scUserId, apple:[urls], seeds:[names], digSize}
 *   auto:status  {likesAt, likesAdded, appleAt, appleAdded, lastRun, lastError}
 *   auto:seen    {ids: {...}}            likes and playlist tracks already added
 *   auto:taste   {artists:{}, tags:{}, history:[{week, shown, kept}]}
 *   auto:users   {name: scUserId}        resolved seed artists
 *   auto:scid    {id, at}                SoundCloud web client id
 *   dig:state    {week, steps:[], done, cand:{}, attempts}
 *   dig:current  {week, builtAt, tracks:[], verdicts:{}}
 *   dig:seen     {ids:{}}                every track ever shown, so nothing repeats
 * ===================================================================== */

const SC_API = 'https://api-v2.soundcloud.com';
const GOOD_STYLE = /garage|ukg|2[\s-]?step|speed ?garage|bassline|4x4|uk ?funky|\bbreaks\b|bass ?house|uk ?bass|grime/;
const BAD_STYLE = /drum ?(and|&|n|'n') ?bass|\bdnb\b|jungle|techno|trance|hardstyle|dubstep|hip ?hop|\brap\b|\btrap\b|phonk|amapiano|afro ?house|podcast|lo-?fi|ambient|r&b|rnb|country|metal|rock/;
const DEFAULT_SEEDS = ['Oppidan', 'MPH', 'efan'];
/* "Your sound" (Dec 3, 2026): each user tells Clean Crate their genres, top 3 artists right now, usual BPM
   and their own artist name(s). That leads the dig; then tracks in their DJ playlists, then dig keeps/skips,
   and last what they stream (so lofi for reading never reaches the dig). Saved in the crate's settings
   record (__prefs.prefs.sound). Without one, the original UK garage defaults apply. */
const GENRES = {
  'UK Garage': { re: /garage|ukg|uk ?funky|4x4/, bc: 'uk-garage', bp: 'uk-garage-bassline/86' },
  'Speed Garage': { re: /speed ?garage/, bc: 'speed-garage' },
  'Bassline': { re: /bassline|niche/, bc: 'bassline', bp: 'uk-garage-bassline/86' },
  '2-Step': { re: /2[\s-]?step/, bc: '2-step' },
  'UK Funky': { re: /uk ?funky/, bc: 'uk-funky' },
  'Bass House': { re: /bass ?house/, bc: 'bass-house', bp: 'bass-house/91' },
  'House': { re: /(?<!bass |tech |afro |deep )house/, bc: 'house', bp: 'house/5' },
  'Tech House': { re: /tech ?house/, bc: 'tech-house', bp: 'tech-house/11' },
  'Afro House': { re: /afro ?house/, bc: 'afro-house', bp: 'afro-house/89' },
  'Amapiano': { re: /amapiano/, bc: 'amapiano' },
  'Techno': { re: /techno/, bc: 'techno', bp: 'techno-peak-time-driving/6' },
  'Drum & Bass': { re: /drum ?(and|&|n|'n') ?bass|\bdnb\b|\bd&b\b|liquid|jump ?up/, bc: 'drum-and-bass', bp: 'drum-bass/1' },
  'Jungle': { re: /jungle/, bc: 'jungle' },
  'Dubstep': { re: /dubstep|riddim/, bc: 'dubstep', bp: 'dubstep/18' },
  '140 / Grime': { re: /\b140\b|grime|uk ?bass/, bc: 'grime', bp: '140-deep-dubstep-grime/95' },
  'Breaks': { re: /\bbreaks?\b|breakbeat/, bc: 'breakbeat', bp: 'breaks-breakbeat-uk-bass/9' },
  'Jersey Club': { re: /jersey ?club/, bc: 'jersey-club' },
  'Baile Funk': { re: /baile|funk carioca|brazilian funk/, bc: 'baile-funk' },
  'Reggaeton': { re: /reggaeton|dembow|perreo/, bc: 'reggaeton' },
  'Hip-Hop': { re: /hip ?hop|\brap\b|\btrap\b/, bc: 'hip-hop-rap' },
  'R&B': { re: /r&b|\brnb\b|neo ?soul/, bc: 'r-b-soul' }
};
const NEVER_STYLE = /lo-?fi|ambient|study|sleep|meditation|podcast|chill ?hop|relax|piano cover|asmr/;
const LEGACY_SOUND = { genres: ['UK Garage', 'Speed Garage', 'Bassline', '2-Step'], artists: [], bpmMin: 128, bpmMax: 142, me: [] };
function soundOf(crate) {
  const pr = ((crate && crate.items) || []).find(i => i.id === '__prefs');
  const s = pr && pr.prefs && pr.prefs.sound;
  if (!s || !(s.genres || []).length) return LEGACY_SOUND;
  return { genres: s.genres.filter(g => GENRES[g]), artists: (s.artists || []).filter(Boolean).slice(0, 3), bpmMin: +s.bpmMin || 0, bpmMax: +s.bpmMax || 0, me: (s.me || []).filter(Boolean) };
}
function soundRes(sound) {
  const good = sound.genres.map(g => GENRES[g].re.source).join('|') || 'garage';
  const bad = Object.keys(GENRES).filter(g => sound.genres.indexOf(g) < 0).map(g => GENRES[g].re.source).join('|');
  return { good: new RegExp(good), bad: bad ? new RegExp(bad) : null };
}
function bpmIn(b, sound) {
  if (b == null || !sound.bpmMin || !sound.bpmMax) return true;
  const lo = sound.bpmMin - 2, hi = sound.bpmMax + 2;
  return (b >= lo && b <= hi) || (b * 2 >= lo && b * 2 <= hi) || (b / 2 >= lo && b / 2 <= hi);
}
function isMe(name, sound) { const n = norm(name); return !!n && sound.me.some(m => norm(m) === n || n.split(' ').indexOf(norm(m)) >= 0 && norm(m).length > 3); }

async function sha(key) {
  const d = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(key));
  return [...new Uint8Array(d)].map(b => b.toString(16).padStart(2, '0')).join('');
}
async function kvJson(env, k, fallback) { try { const v = await env.CRATE.get(k, { type: 'json' }); return v == null ? fallback : v; } catch (e) { return fallback; } }
async function kvPut(env, k, v) {
  await env.CRATE.put(k, JSON.stringify(v));
  if (/^crate:/.test(k)) await touchMeta(env, k, v); // the crate changed here: saves based on the old copy must merge
}
async function touchMeta(env, crateKey, doc) {
  const p = (doc && Array.isArray(doc.items) ? doc.items : []).find(i => i && i.id === '__prefs');
  await env.CRATE.put('meta:' + crateKey.slice(6), JSON.stringify({ savedAt: new Date().toISOString(), readNowAt: (p && p.prefs && p.prefs.readNowAt) || 0, readStopAt: (p && p.prefs && p.prefs.readStopAt) || 0 }));
}

/* ---------- Pacific time and week keys ---------- */
function pacific(now) {
  const f = new Intl.DateTimeFormat('en-US', { timeZone: 'America/Los_Angeles', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', weekday: 'short', hour12: false });
  const p = {}; f.formatToParts(now).forEach(x => { p[x.type] = x.value; });
  return { y: +p.year, m: +p.month, d: +p.day, hour: +p.hour % 24, dow: ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(p.weekday) };
}
/* The Sunday this dig is for: today if it is Sunday, otherwise the next Sunday. */
function digWeek(now) {
  const p = pacific(now);
  const add = p.dow === 0 ? 0 : 7 - p.dow;
  const dt = new Date(Date.UTC(p.y, p.m - 1, p.d + add));
  return dt.toISOString().slice(0, 10);
}
function inBuildWindow(now) { const p = pacific(now); return (p.dow === 6 && p.hour >= 18) || p.dow === 0; }

/* ---------- one automation space per crate ----------
 * The first crate set up (Tadeusz's) keeps the original keys (auto:config, dig:current, …). Every other
 * crate gets its own copy of those keys under u:<crate hash>:, so each user has their own likes, sources
 * and weekly dig. Shared caches (SoundCloud client id, resolved artist ids) stay shared. */
const SHARED_KEYS = new Set(['auto:scid', 'auto:users', 'auto:crates', 'auto:cursor']);
function userEnv(env, crateId) {
  const ns = 'u:' + crateId.replace(/^crate:/, '').slice(0, 24) + ':';
  const mapKey = (k) => (/^(auto|dig):/.test(k) && !SHARED_KEYS.has(k)) ? ns + k : k;
  return { ...env, CRATE: { get: (k, o) => env.CRATE.get(mapKey(k), o), put: (k, v, o) => env.CRATE.put(mapKey(k), v, o), delete: (k) => env.CRATE.delete(mapKey(k)) } };
}
async function envFor(env, crateId) {
  const legacy = await kvJson(env, 'auto:config', null);
  return (!legacy || !legacy.crateId || legacy.crateId === crateId) ? env : userEnv(env, crateId);
}

/* ---------- routes ---------- */
async function autoRoute(request, url, env, cors) {
  if (!env.CRATE) return json({ error: 'Storage is not set up' }, 503, cors);
  if (url.pathname === '/dig/status') {
    const cur = await kvJson(env, 'dig:current', null);
    const week = digWeek(new Date());
    const st = await kvJson(env, 'dig:state', null);
    return json({
      week,
      ready: !!(cur && cur.week === week && cur.tracks && cur.tracks.length),
      count: cur && cur.week === week ? cur.tracks.length : 0,
      reviewed: cur && cur.week === week ? Object.keys(cur.verdicts || {}).length : 0,
      builtAt: cur && cur.builtAt || null,
      building: !!(st && st.week === week && !st.done),
      carried: cur ? (cur.tracks || []).filter(t => t.carried).length : 0,
      version: 'dig-v5 (carry-over, Beatport fix, Bandcamp)'
    }, 200, { ...cors, 'Cache-Control': 'no-store' });
  }
  const key = url.searchParams.get('key') || '';
  if (!/^[A-Za-z0-9_-]{24,64}$/.test(key)) return json({ error: 'Bad sync key' }, 400, cors);
  const crateId = 'crate:' + await sha(key);
  env = await envFor(env, crateId);
  const cfg = await kvJson(env, 'auto:config', null);
  const nc = { ...cors, 'Cache-Control': 'no-store' };

  if (url.pathname === '/auto') {
    if (request.method === 'GET') {
      const status = await kvJson(env, 'auto:status', {});
      const taste = await kvJson(env, 'auto:taste', { history: [] });
      return json({ config: cfg ? { ...cfg, crateId: undefined } : null, status, history: (taste.history || []).slice(-8) }, 200, nc);
    }
    if (request.method === 'PUT') {
      let body; try { body = await request.json(); } catch (e) { return json({ error: 'Not JSON' }, 400, cors); }
      const next = { ...(cfg || {}), crateId };
      if (typeof body.soundcloud === 'string') {
        const u = body.soundcloud.trim();
        if (u !== (next.soundcloud || '')) { next.soundcloud = u; next.scUserId = null; }
      }
      if (Array.isArray(body.apple)) next.apple = body.apple.map(String).map(s => s.trim()).filter(s => /^https:\/\/music\.apple\.com\//.test(s)).slice(0, 10);
      if (typeof body.scLikes === 'boolean') next.scLikes = body.scLikes;
      if (Array.isArray(body.scPlaylists)) next.scPlaylists = body.scPlaylists.map(String).map(s => s.trim()).filter(s => /^https:\/\/(m\.|on\.)?soundcloud\.com\/[^\/\s]+\/sets\//.test(s)).slice(0, 10);
      if (Array.isArray(body.seeds)) next.seeds = body.seeds.map(String).map(s => s.trim()).filter(Boolean).slice(0, 12);
      if (body.digSize) next.digSize = Math.max(10, Math.min(40, +body.digSize || 25));
      await kvPut(env, 'auto:config', next);
      const list = await kvJson(env, 'auto:crates', []);
      if (!list.includes(crateId)) { list.push(crateId); await kvPut(env, 'auto:crates', list); }
      return json({ ok: true, config: { ...next, crateId: undefined } }, 200, nc);
    }
    return json({ error: 'Use GET or PUT' }, 405, cors);
  }
  if (!cfg) return json({ error: 'Save your settings first' }, 409, nc);

  if (url.pathname === '/dig' && request.method === 'GET') {
    const cur = await kvJson(env, 'dig:current', null);
    const st = await kvJson(env, 'dig:state', null);
    return json({ dig: cur, building: st && !st.done ? { week: st.week, left: st.steps.length, found: Object.keys(st.cand || {}).length } : null }, 200, nc);
  }
  if (url.pathname === '/auto/genres' && request.method === 'POST') {
    const out = await fillGenres(env, cfg);
    return json({ ok: true, ...out }, 200, nc);
  }
  if (url.pathname === '/auto/backfill' && request.method === 'POST') {
    const out = await backfill(env, cfg);
    return json({ ok: true, ...out }, 200, nc);
  }
  if (url.pathname === '/dig/run' && request.method === 'POST') {
    const out = await runAuto(env, { budget: 40, force: true });
    const st = await kvJson(env, 'dig:state', null);
    return json({ ok: true, out, done: !!(st && st.done), left: st ? st.steps.length : 0 }, 200, nc);
  }
  if (url.pathname === '/dig/feedback' && request.method === 'POST') {
    let body; try { body = await request.json(); } catch (e) { return json({ error: 'Not JSON' }, 400, cors); }
    const cur = await kvJson(env, 'dig:current', null);
    if (!cur) return json({ error: 'No dig yet' }, 404, nc);
    const t = (cur.tracks || []).find(x => x.id === body.id);
    if (!t) return json({ error: 'Not in this dig' }, 404, nc);
    const prev = (cur.verdicts || {})[t.id] || null;
    const verdict = body.verdict === 'keep' || body.verdict === 'skip' ? body.verdict : null;
    cur.verdicts = cur.verdicts || {};
    if (verdict) cur.verdicts[t.id] = verdict; else delete cur.verdicts[t.id];
    const taste = await kvJson(env, 'auto:taste', { artists: {}, tags: {}, history: [] });
    learn(taste, t, prev, -1);
    learn(taste, t, verdict, 1);
    const kept = Object.values(cur.verdicts).filter(v => v === 'keep').length;
    taste.history = (taste.history || []).filter(h => h.week !== cur.week).concat([{ week: cur.week, shown: cur.tracks.length, kept, reviewed: Object.keys(cur.verdicts).length }]).slice(-26);
    await Promise.all([kvPut(env, 'dig:current', cur), kvPut(env, 'auto:taste', taste)]);
    return json({ ok: true, kept }, 200, nc);
  }
  return json({ error: 'Unknown' }, 404, cors);
}

/* Keep raises the artist, uploader and tags; skip lowers them. sign -1 undoes an earlier verdict. */
function learn(taste, t, verdict, sign) {
  if (!verdict) return;
  taste.artists = taste.artists || {}; taste.tags = taste.tags || {};
  const a = verdict === 'keep' ? 2 : -1, g = verdict === 'keep' ? 0.5 : -0.25;
  const names = new Set([norm(t.artist), norm(t.uploader)].filter(Boolean));
  names.forEach(n => { taste.artists[n] = round2((taste.artists[n] || 0) + sign * a); });
  (t.tags || []).concat(t.genre ? [norm(t.genre)] : []).slice(0, 8).forEach(tag => { taste.tags[tag] = round2((taste.tags[tag] || 0) + sign * g); });
}
function round2(x) { return Math.round(x * 100) / 100; }

/* ---------- SoundCloud web API ---------- */
async function scClientId(env, fresh) {
  if (!fresh) { const c = await kvJson(env, 'auto:scid', null); if (c && Date.now() - c.at < 12 * 3600e3) return c.id; }
  const r = await get('https://soundcloud.com/discover');
  const html = await r.text();
  let m = html.match(/"hydratable":"apiClient","data":\{"id":"([A-Za-z0-9]{32})"/);
  if (!m) {
    const srcs = [...html.matchAll(/<script crossorigin src="(https:\/\/a-v2\.sndcdn\.com\/assets\/[^"]+\.js)"/g)].map(x => x[1]).reverse().slice(0, 3);
    for (const s of srcs) { const js = await (await get(s)).text(); m = js.match(/[{,]client_id:"([A-Za-z0-9]{32})"/); if (m) break; }
  }
  if (!m) throw new Error('SoundCloud client id not found');
  await kvPut(env, 'auto:scid', { id: m[1], at: Date.now() });
  return m[1];
}
async function sc(env, ctx, path, params) {
  for (let attempt = 0; attempt < 2; attempt++) {
    const id = await scClientId(env, attempt > 0);
    const q = new URLSearchParams({ ...(params || {}), client_id: id });
    ctx.used++;
    const r = await get(SC_API + path + (path.includes('?') ? '&' : '?') + q.toString(), { headers: { 'Accept': 'application/json' } });
    if (r.status === 401 || r.status === 403) continue;
    if (!r.ok) throw new Error('SoundCloud ' + r.status + ' on ' + path);
    return r.json();
  }
  throw new Error('SoundCloud refused the request');
}
function tagList(s) { const out = []; String(s || '').replace(/"([^"]+)"|(\S+)/g, (_, a, b) => { out.push(norm(a || b)); return ''; }); return out.filter(Boolean).slice(0, 12); }
function bpmFrom(text) { const m = String(text || '').match(/\b(\d{2,3})\s*bpm\b/i); if (!m) return null; let b = +m[1]; if (b < 95) b *= 2; return b >= 100 && b <= 190 ? b : null; }
function scTrack(t) {
  if (!t || t.kind !== 'track' || !t.id) return null;
  const user = t.user || {};
  const p = scParse(t.title || '', user.permalink, user.username);
  return {
    id: 'sc:' + t.id, src: 'sc', scid: t.id,
    title: p.title, artist: p.artist, uploader: user.username || '',
    url: t.permalink_url, art: t.artwork_url ? t.artwork_url.replace('-large.', '-t300x300.') : (user.avatar_url || null),
    dur: Math.round((t.full_duration || t.duration || 0) / 1000), genre: t.genre || '', tags: tagList(t.tag_list),
    created: (t.release_date || t.display_date || t.created_at || '').slice(0, 10), likes: t.likes_count || 0, plays: t.playback_count || 0,
    free: !!t.downloadable || /free/i.test(t.purchase_title || '') || p.freeHint, label: t.label_name || null,
    bpm: bpmFrom((t.title || '') + ' ' + (t.tag_list || '') + ' ' + (t.description || '').slice(0, 400)), via: []
  };
}
function styleOk(c, sound) {
  const hay = (c.genre + ' ' + (c.tags || []).join(' ') + ' ' + c.title + ' ' + (c.label || '')).toLowerCase();
  const R = soundRes(sound || LEGACY_SOUND);
  const good = R.good.test(hay), bad = (R.bad ? R.bad.test(hay) : false) || NEVER_STYLE.test(hay);
  return { good, bad, never: NEVER_STYLE.test(hay), unknown: !c.genre && !(c.tags || []).length };
}
function bpmOk(b) { return b == null || (b >= 128 && b <= 142); }
function songKey(c) { return norm(c.artist) + '|' + norm(String(c.title).replace(/\s*[\(\[][^\)\]]*(original|extended|mix|edit)[^\)\]]*[\)\]]/ig, '')); }

/* ---------- crate writes ---------- */
async function addToCrate(env, crateId, items) {
  if (!items.length) return 0;
  const stored = await kvJson(env, crateId, { items: [] });
  const list = Array.isArray(stored.items) ? stored.items : [];
  const ids = new Set(list.map(i => i.id));
  const keys = new Set(list.filter(i => !i.deleted).map(i => norm(i.q)));
  let added = 0;
  for (const it of items) {
    if (ids.has(it.id) || keys.has(norm(it.q))) continue;
    list.push(it); ids.add(it.id); keys.add(norm(it.q)); added++;
  }
  if (added) await kvPut(env, crateId, { items: list, savedAt: new Date().toISOString() });
  return added;
}
function crateItem(id, artist, title, from, extra) {
  const now = Date.now();
  return { id, q: artist ? artist + ' - ' + title : title, artist: artist || null, title, status: 'get', found: 'queued', from, added: now, updatedAt: now, ...(extra || {}) };
}

/* ---------- likes sync ---------- */
async function syncLikes(env, cfg, ctx, status) {
  if (!cfg.soundcloud || cfg.scLikes === false) return;
  if (!cfg.scUserId) {
    const u = await sc(env, ctx, '/resolve', { url: cfg.soundcloud.replace(/[?#].*$/, '').replace(/\/(likes|tracks|reposts)\/?$/, '') });
    if (!u || u.kind !== 'user') throw new Error('That SoundCloud link is not a profile');
    cfg.scUserId = u.id; cfg.scUser = u.username;
    await kvPut(env, 'auto:config', cfg);
  }
  const j = await sc(env, ctx, '/users/' + cfg.scUserId + '/likes', { limit: 40, linked_partitioning: 1 });
  const seen = await kvJson(env, 'auto:seen', { ids: {} });
  const first = !Object.keys(seen.ids).length;
  const taste = await kvJson(env, 'auto:taste', { artists: {}, tags: {}, history: [] });
  const fresh = [];
  for (const row of (j.collection || [])) {
    const t = scTrack(row.track);
    if (!t || seen.ids[t.id]) continue;
    seen.ids[t.id] = 1;
    [norm(t.artist), norm(t.uploader)].filter(Boolean).forEach(n => { taste.artists = taste.artists || {}; taste.artists[n] = round2((taste.artists[n] || 0) + 1); });
    fresh.push(t);
  }
  // Remember recent likes for "related tracks" in the dig.
  status.recentLikes = (j.collection || []).map(r => r.track && r.track.id).filter(Boolean).slice(0, 12);
  // On the very first run, only the 15 newest likes go to the crate, so an old likes list does not flood it.
  const toAdd = (first ? fresh.slice(0, 15) : fresh).map(t => crateItem('sc' + t.scid, t.artist, t.title, 'soundcloud like', { soundcloud: t.url, cover: t.art, genre: t.genre || null, tags: (t.tags || []).slice(0, 6) }));
  const added = await addToCrate(env, cfg.crateId, toAdd);
  await Promise.all([kvPut(env, 'auto:seen', seen), kvPut(env, 'auto:taste', taste)]);
  status.likesAt = new Date().toISOString(); status.likesAdded = (status.likesAdded || 0) + added; status.likesLast = added;
}

/* ---------- SoundCloud playlists he picked ---------- */
async function syncScPlaylists(env, cfg, ctx, status) {
  const lists = cfg.scPlaylists || [];
  if (!lists.length) return;
  if (status.scPlAt && Date.now() - Date.parse(status.scPlAt) < 3 * 3600e3) return;
  const seen = await kvJson(env, 'auto:seen', { ids: {} });
  const items = [];
  for (const u of lists) {
    const pl = await sc(env, ctx, '/resolve', { url: u.replace(/[?#].*$/, '') });
    if (!pl || pl.kind !== 'playlist') continue;
    const firstTime = !seen.ids['scpl:' + pl.id];
    seen.ids['scpl:' + pl.id] = 1;
    let tracks = (pl.tracks || []).filter(t => t && t.id);
    const stubs = tracks.filter(t => !t.title).map(t => t.id);
    for (let k = 0; k < stubs.length && ctx.used < ctx.budget - 5; k += 50) {
      const full = await sc(env, ctx, '/tracks', { ids: stubs.slice(k, k + 50).join(',') });
      const byId = new Map((full || []).map(t => [t.id, t]));
      tracks = tracks.map(t => byId.get(t.id) || t);
    }
    const fresh = [];
    for (const raw of tracks) {
      const t = scTrack(raw);
      if (!t || seen.ids[t.id]) continue;
      seen.ids[t.id] = 1;
      fresh.push(crateItem('sc' + t.scid, t.artist, t.title, 'soundcloud playlist', { soundcloud: t.url, cover: t.art, genre: t.genre || null, tags: (t.tags || []).slice(0, 6), playlist: pl.title || null }));
    }
    items.push(...(firstTime && fresh.length > 40 ? fresh.slice(0, 40) : fresh));
  }
  const added = await addToCrate(env, cfg.crateId, items);
  await kvPut(env, 'auto:seen', seen);
  status.scPlAt = new Date().toISOString(); status.scPlAdded = (status.scPlAdded || 0) + added; status.scPlLast = added;
}

/* ---------- Apple Music shared playlists ---------- */
function appleTracks(html) {
  const m = html.match(/<script type="application\/json" id="serialized-server-data">([\s\S]*?)<\/script>/);
  const out = [], seen = {};
  const push = (title, artist) => { const k = norm(artist) + '|' + norm(title); if (title && artist && !seen[k]) { seen[k] = 1; out.push({ title, artist }); } };
  if (m) {
    const walk = (o, depth) => {
      if (!o || typeof o !== 'object' || depth > 14) return;
      if (Array.isArray(o)) { o.forEach(x => walk(x, depth + 1)); return; }
      if (typeof o.title === 'string' && typeof o.artistName === 'string' && (o.itemKind ? /track|song/i.test(o.itemKind) : true) && (o.duration || o.contentDescriptor || o.trackNumber || o.itemKind)) push(o.title, o.artistName);
      for (const k in o) walk(o[k], depth + 1);
    };
    try { walk(JSON.parse(m[1]), 0); } catch (e) {}
  }
  return out;
}
async function syncApple(env, cfg, ctx, status) {
  if (!cfg.apple || !cfg.apple.length) return;
  if (status.appleAt && Date.now() - Date.parse(status.appleAt) < 6 * 3600e3) return;
  const seen = await kvJson(env, 'auto:seen', { ids: {} });
  const items = [];
  for (const u of cfg.apple) {
    ctx.used++;
    const r = await get(u);
    if (!r.ok) continue;
    const tracks = appleTracks(await r.text());
    const firstTime = !seen.ids['plist:' + u];
    seen.ids['plist:' + u] = 1;
    for (const t of tracks) {
      const id = 'am' + (await sha(norm(t.artist) + '|' + norm(t.title))).slice(0, 16);
      if (seen.ids[id]) continue;
      seen.ids[id] = 1;
      items.push(crateItem(id, t.artist, t.title, 'apple music playlist'));
    }
    if (firstTime && items.length > 40) items.splice(0, items.length - 40);
  }
  const added = await addToCrate(env, cfg.crateId, items);
  await kvPut(env, 'auto:seen', seen);
  status.appleAt = new Date().toISOString(); status.appleAdded = (status.appleAdded || 0) + added; status.appleLast = added;
}

/* ---------- Beatport UK Garage / Bassline chart (has BPM and a preview clip) ---------- */
function findTrackArrays(o, out, depth) {
  if (!o || typeof o !== 'object' || depth > 12) return;
  if (Array.isArray(o)) { if (o.length && o[0] && (o[0].track_name !== undefined || o[0].name !== undefined) && o[0].bpm !== undefined) out.push(o); else o.forEach(x => findTrackArrays(x, out, depth + 1)); return; }
  for (const k in o) findTrackArrays(o[k], out, depth + 1);
}
async function beatportChart(ctx, list, path, genreName) {
  path = path || 'uk-garage-bassline/86'; genreName = genreName || 'UK Garage / Bassline';
  ctx.used++;
  const newest = list === 'new';
  const r = await get('https://www.beatport.com/genre/' + path + '/' + (newest ? 'tracks?per_page=100&order_by=-publish_date' : 'top-100'));
  if (!r.ok) return [];
  const html = await r.text();
  const m = html.match(/<script id="__NEXT_DATA__" type="application\/json"[^>]*>([\s\S]*?)<\/script>/);
  if (!m) return [];
  const arrays = []; findTrackArrays(JSON.parse(m[1]), arrays, 0);
  const tracks = arrays.sort((a, b) => b.length - a.length)[0] || [];
  return tracks.slice(0, 100).map(t => {
    const tid = t.track_id || t.id, tname = t.track_name || t.name || '';
    let bpm = t.bpm || null; if (bpm && bpm < 95) bpm *= 2;
    const artist = (t.artists || []).map(a => a.artist_name || a.name).filter(Boolean).join(', ');
    const title = tname + (t.mix_name && !/original mix/i.test(t.mix_name) ? ' (' + t.mix_name + ')' : '');
    const rel = t.release || {};
    const img = rel.release_image_uri || (rel.image && (rel.image.dynamic_uri || rel.image.uri)) || (t.image && (t.image.dynamic_uri || t.image.uri)) || null;
    const label = (t.label && t.label.label_name) || (rel.label && rel.label.name) || null;
    return {
      id: 'bp:' + tid, src: 'bp', title, artist, uploader: label || '',
      url: 'https://www.beatport.com/track/' + (t.slug || norm(tname).replace(/ /g, '-') || 'track') + '/' + tid,
      art: img ? String(img).replace(/\{w\}x\{h\}|\d+x\d+/, '250x250') : null, preview: t.sample_url || null,
      dur: t.length_ms ? Math.round(t.length_ms / 1000) : null, genre: genreName, tags: [genreName.toLowerCase()],
      created: String(t.publish_date || t.new_release_date || '').slice(0, 10), likes: 0, plays: 0, free: false,
      label, bpm, key: t.key_name || (t.key && t.key.name) || null,
      price: t.price && t.price.value ? '$' + Number(t.price.value).toFixed(2) : null, via: [newest ? 'new on Beatport' : 'Beatport ' + genreName + ' chart']
    };
  }).filter(t => t.title && t.artist);
}

/* ---------- Bandcamp discover (new and best-selling releases by tag; featured track of each) ---------- */
async function bandcampDiscover(ctx, tag, slice) {
  ctx.used++;
  const r = await get('https://bandcamp.com/api/discover/1/discover_web', { method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ category_id: 0, tag_norm_names: [tag], geoname_id: 0, slice, cursor: '*', size: 60, include_result_types: ['a', 's'], time_facet_id: null }) });
  if (!r.ok) return [];
  const j = await r.json();
  const label = (slice === 'top' ? 'best-selling ' : 'new ') + tag.replace(/-/g, ' ') + ' on Bandcamp';
  return (j.results || []).map(x => {
    const pd = x.playerData || {};
    if (!pd.id || !pd.title) return null;
    const amt = x.price && x.price.amount ? x.price.amount / 100 : null;
    return {
      id: 'bc:' + pd.id, src: 'bc', bcid: pd.id, title: pd.title, artist: pd.artistName || x.bandName || '', uploader: x.bandName || '',
      url: String(pd.url || x.itemUrl || '').split('?')[0], release: String(x.itemUrl || '').split('?')[0],
      art: pd.artId || (x.primaryImage && x.primaryImage.imageId) ? 'https://f4.bcbits.com/img/a' + (pd.artId || x.primaryImage.imageId) + '_9.jpg' : null,
      dur: pd.duration ? Math.round(pd.duration) : null, genre: tag.replace(/-/g, ' '), tags: [tag.replace(/-/g, ' ')],
      created: String(x.releaseDate || '').slice(0, 10), likes: 0, plays: 0, free: !!x.isFreeDownload, label: x.bandName || null, bpm: null,
      price: amt && x.price.currency === 'USD' ? '$' + amt.toFixed(2) : null, via: [label]
    };
  }).filter(Boolean);
}

/* ---------- the weekly dig ---------- */
function addCand(st, c, via) {
  if (!c) return;
  const sound = st.sound || LEGACY_SOUND;
  const style = styleOk(c, sound);
  if (style.never) return;
  if (style.bad && !style.good) return;
  if (!style.good && !style.unknown) return;
  if (c.dur && (c.dur < 100 || c.dur > 480)) return;
  if (!bpmIn(c.bpm, sound)) return;
  if (isMe(c.artist, sound) || isMe(c.uploader, sound)) return;
  const k = songKey(c);
  const cur = st.cand[k];
  if (cur) { if (via && cur.via.indexOf(via) < 0) cur.via.push(via); if (!cur.preview && c.preview) cur.preview = c.preview; if (!cur.bpm && c.bpm) cur.bpm = c.bpm; if (c.free) cur.free = true; return; }
  if (via) c.via = (c.via || []).concat([via]);
  c.style = style.good ? 'match' : 'unknown';
  st.cand[k] = c;
}
async function resolveUser(env, ctx, name) {
  const users = await kvJson(env, 'auto:users', {});
  if (users[name.toLowerCase()]) return users[name.toLowerCase()];
  const j = await sc(env, ctx, '/search/users', { q: name, limit: 8 });
  const list = (j.collection || []).filter(u => u && u.id);
  const exact = list.filter(u => norm(u.username) === norm(name)).sort((a, b) => (b.followers_count || 0) - (a.followers_count || 0));
  const u = exact[0] || list.sort((a, b) => (b.followers_count || 0) - (a.followers_count || 0))[0];
  if (!u) return null;
  users[name.toLowerCase()] = { id: u.id, username: u.username, url: u.permalink_url };
  await kvPut(env, 'auto:users', users);
  return users[name.toLowerCase()];
}
async function runStep(env, ctx, st, step) {
  if (step.k === 'beatport') { (await beatportChart(ctx, step.list, step.path, step.genre)).forEach(c => addCand(st, c, null)); return; }
  if (step.k === 'bandcamp') { (await bandcampDiscover(ctx, step.tag, step.slice)).forEach(c => addCand(st, c, null)); return; }
  if (step.k === 'related') {
    const j = await sc(env, ctx, '/tracks/' + step.id + '/related', { limit: 20 });
    (j.collection || []).forEach(t => addCand(st, scTrack(t), 'similar to your likes'));
    return;
  }
  if (step.k === 'seed') {
    const u = await resolveUser(env, ctx, step.name);
    if (!u) return;
    const label = u.username || step.name;
    const likes = await sc(env, ctx, '/users/' + u.id + '/likes', { limit: 50 });
    (likes.collection || []).forEach(r => addCand(st, scTrack(r.track), 'liked by ' + label));
    const own = await sc(env, ctx, '/users/' + u.id + '/tracks', { limit: 15 });
    (own.collection || []).forEach(t => addCand(st, scTrack(t), 'new from ' + label));
    const rep = await sc(env, ctx, '/stream/users/' + u.id + '/reposts', { limit: 20 }).catch(() => ({ collection: [] }));
    (rep.collection || []).forEach(r => addCand(st, scTrack(r.track), 'reposted by ' + label));
  }
}
/* What he plays (Dec 3, 2026): the companion puts his library index in the crate as "__library", with the
   artists he has played most (from his Rekordbox collection export). Those artists seed the dig too, picks
   by them score higher, and songs already in his DJ folder never show up. */
async function crateBits(env, cfg) {
  if (!cfg || !cfg.crateId) return { lib: null, sound: LEGACY_SOUND };
  const crate = await kvJson(env, cfg.crateId, { items: [] });
  return { lib: (crate.items || []).find(i => i.id === '__library') || null, sound: soundOf(crate) };
}
function playedArtists(lib) {
  return ((lib && lib.played && lib.played.artists) || []).filter(a => a && a.a && a.n > 0);
}
function playlistArtists(lib) {
  return ((lib && lib.playlistArtists) || []).filter(a => a && a.a && a.n > 0);
}
function planSteps(cfg, taste, status, bits) {
  bits = bits || { lib: null, sound: LEGACY_SOUND };
  const sound = bits.sound, lib = bits.lib;
  const seeds = [], have = new Set();
  const push = n => { if (n && !have.has(norm(n)) && !isMe(n, sound)) { seeds.push(n); have.add(norm(n)); } };
  sound.artists.forEach(push);                                   // 1. what he told us
  (sound === LEGACY_SOUND && cfg.seeds && cfg.seeds.length ? cfg.seeds : sound === LEGACY_SOUND ? DEFAULT_SEEDS : cfg.seeds || []).forEach(push);
  playlistArtists(lib).slice(0, 5).forEach(a => push(a.a));      // 2. his DJ playlists
  Object.entries(taste.artists || {}).filter(([n, w]) => w >= 2).sort((a, b) => b[1] - a[1]).slice(0, 4).forEach(([n]) => push(n)); // 3. dig keeps
  playedArtists(lib).slice(0, 2).forEach(a => push(a.a));
  const steps = seeds.slice(0, 14).map(name => ({ k: 'seed', name }));
  (status.recentLikes || []).slice(0, 4).forEach(id => steps.push({ k: 'related', id }));   // 4. streaming likes, weakest
  const gs = sound.genres.length ? sound.genres : LEGACY_SOUND.genres;
  const bpPaths = [...new Set(gs.map(g => GENRES[g].bp).filter(Boolean))].slice(0, 2);
  bpPaths.forEach(path => { const g = gs.find(x => GENRES[x].bp === path); steps.push({ k: 'beatport', path, genre: g }, { k: 'beatport', list: 'new', path, genre: g }); });
  const tags = [...new Set(gs.map(g => GENRES[g].bc).filter(Boolean))].slice(0, 4);
  tags.forEach((tag, i) => { steps.push({ k: 'bandcamp', tag, slice: 'new' }); if (i === 0) steps.push({ k: 'bandcamp', tag, slice: 'top' }); });
  return steps;
}
function scoreCand(c, taste, likedIds, played, extra) {
  let s = 0;
  extra = extra || {};
  const ca = norm(c.artist), cu = norm(c.uploader);
  const hit = set => set && (set.has(ca) || set.has(cu) || [...set].some(n => n.length > 3 && (ca.split(' ').join(' ').indexOf(n) >= 0)));
  if (hit(extra.top)) s += 6;                                     // his top 3 right now
  if (extra.pl) { const n = Math.max(extra.pl.get(ca) || 0, extra.pl.get(cu) || 0); if (n) s += Math.min(4, 1 + Math.log2(n)); }
  if (played && (played.has(ca) || played.has(cu))) s += 1.5;
  const STORE = /Beatport|Bandcamp/;
  const vias = c.via.filter(v => !STORE.test(v));
  s += 2.2 * Math.min(vias.length, 4);
  if (c.via.some(v => STORE.test(v))) s += 2.2;
  if (vias.some(v => /^similar/.test(v))) s += 1.5;
  if (c.style === 'match') s += 2; else s -= 1;
  if (c.bpm && extra.sound && extra.sound.bpmMin && bpmIn(c.bpm, extra.sound)) s += 1.5; else if (c.bpm && !extra.sound && c.bpm >= 130 && c.bpm <= 140) s += 1.5;
  const aw = Math.max((taste.artists || {})[norm(c.artist)] || 0, (taste.artists || {})[norm(c.uploader)] || 0);
  s += Math.max(-4, Math.min(3, aw));
  (c.tags || []).slice(0, 8).forEach(t => { s += Math.max(-1, Math.min(1.5, ((taste.tags || {})[t] || 0) * 0.5)); });
  const age = c.created ? (Date.now() - Date.parse(c.created)) / 864e5 : 9999;
  s += age < 60 ? 2.5 : age < 180 ? 1.5 : age < 400 ? 0.5 : -1;
  s += Math.min(2, Math.log10((c.likes || 0) + 1) * 0.5);
  if (c.free) s += 0.75;
  return Math.round(s * 100) / 100;
}
async function finishDig(env, cfg, st) {
  const taste = await kvJson(env, 'auto:taste', { artists: {}, tags: {}, history: [] });
  const seenDig = await kvJson(env, 'dig:seen', { ids: {} });
  const likes = await kvJson(env, 'auto:seen', { ids: {} });
  const crate = await kvJson(env, cfg.crateId, { items: [] });
  const crateKeys = new Set((crate.items || []).map(i => norm(i.q)));
  const lib = (crate.items || []).find(i => i.id === '__library');
  ((lib && lib.tracks) || []).forEach(t => { if (t.t) { crateKeys.add(norm((t.a ? t.a + ' - ' : '') + t.t)); if (t.a && t.t.length >= 10 && /\s/.test(t.t)) crateKeys.add(norm(t.t)); } });
  const sound = soundOf(crate);
  const playedList = playedArtists(lib), played = new Set(playedList.map(a => norm(a.a)));
  const pl = new Map(playlistArtists(lib).map(a => [norm(a.a), a.n]));
  const top = new Set(sound.artists.map(norm));
  const extra = { top, pl, sound };
  const size = cfg.digSize || 25;
  const last = (taste.history || []).slice(-1)[0];
  // Fewer than 3 keepers last week: play it safer. More than 6: take more chances.
  const explore = !last ? 5 : last.kept < 3 ? 2 : last.kept > 6 ? 8 : 5;
  const pool = Object.values(st.cand)
    .filter(c => !seenDig.ids[c.id] && !likes.ids[c.id] && !crateKeys.has(norm(c.artist + ' - ' + c.title)) && !crateKeys.has(norm(c.title)))
    .filter(c => c.style === 'match' || c.via.length >= 2)
    .filter(c => !isMe(c.artist, sound) && !isMe(c.uploader, sound) && bpmIn(c.bpm, sound) && !styleOk(c, sound).never)
    .map(c => ({ ...c, score: scoreCand(c, taste, null, played, extra), via: (top.has(norm(c.artist)) ? ['one of your top artists'] : pl.has(norm(c.artist)) ? ['in your DJ playlists'] : played.has(norm(c.artist)) || played.has(norm(c.uploader)) ? ['you play ' + (c.artist || c.uploader) + ' a lot'] : []).concat(c.via) }))
    .sort((a, b) => b.score - a.score);
  const picks = [], perArtist = {};
  // Dig wider than SoundCloud: about a third of the picks come from Beatport and Bandcamp when they have matches.
  const storeSlots = Math.round(size / 3);
  const storeOrder = [];
  const bpL = pool.filter(c => c.src === 'bp'), bcL = pool.filter(c => c.src === 'bc');
  for (let i = 0; i < Math.max(bpL.length, bcL.length); i++) { if (bpL[i]) storeOrder.push(bpL[i]); if (bcL[i]) storeOrder.push(bcL[i]); }
  for (const c of storeOrder) {
    if (picks.length >= storeSlots) break;
    const a = norm(c.artist); if ((perArtist[a] || 0) >= 2) continue;
    perArtist[a] = (perArtist[a] || 0) + 1; picks.push({ ...c, pick: 'top' });
  }
  for (const c of pool) {
    if (picks.length >= size - explore) break;
    if (picks.some(p => p.id === c.id)) continue;
    const a = norm(c.artist); if ((perArtist[a] || 0) >= 2) continue;
    perArtist[a] = (perArtist[a] || 0) + 1; picks.push({ ...c, pick: 'top' });
  }
  const rest = pool.filter(c => !picks.some(p => p.id === c.id) && (perArtist[norm(c.artist)] || 0) < 2 && c.score > 0);
  for (let i = 0; i < explore && rest.length; i++) { const n = Math.floor(Math.random() * Math.min(rest.length, 60)); picks.push({ ...rest.splice(n, 1)[0], pick: 'wildcard' }); }
  picks.forEach(p => { seenDig.ids[p.id] = st.week; });
  const ids = Object.keys(seenDig.ids); if (ids.length > 6000) ids.slice(0, ids.length - 6000).forEach(k => delete seenDig.ids[k]);
  // Tracks from earlier digs he hasn't kept or skipped stay in the list (newest picks first), up to 50.
  const prev = await kvJson(env, 'dig:current', null);
  const pickIds = new Set(picks.map(p => p.id));
  const carry = prev ? (prev.tracks || []).filter(t => !(prev.verdicts || {})[t.id] && !pickIds.has(t.id) && !crateKeys.has(norm(t.artist + ' - ' + t.title))).slice(0, 50)
    .map(t => ({ ...t, carried: true, firstWeek: t.firstWeek || prev.week })) : [];
  picks.forEach(p => { p.firstWeek = st.week; });
  const dig = { week: st.week, builtAt: new Date().toISOString(), tracks: picks.concat(carry), verdicts: {}, pool: pool.length, carried: carry.length };
  taste.history = (taste.history || []).filter(h => h.week !== st.week).concat([{ week: st.week, shown: picks.length, kept: 0, reviewed: 0 }]).slice(-26);
  st.done = true; st.cand = {};
  await Promise.all([kvPut(env, 'dig:current', dig), kvPut(env, 'dig:seen', seenDig), kvPut(env, 'auto:taste', taste), kvPut(env, 'dig:state', st)]);
  return picks.length;
}
async function runDig(env, cfg, ctx, status, force) {
  const now = new Date(), week = digWeek(now);
  let st = await kvJson(env, 'dig:state', null);
  const cur = await kvJson(env, 'dig:current', null);
  if (!st || st.week !== week) {
    if (cur && cur.week === week && !force) return 'ready';
    if (!force && !inBuildWindow(now)) return 'waiting';
    const taste = await kvJson(env, 'auto:taste', { artists: {}, tags: {}, history: [] });
    { const bits = await crateBits(env, cfg); st = { week, steps: planSteps(cfg, taste, status, bits), sound: bits.sound, done: false, cand: {}, attempts: 0, startedAt: now.toISOString() }; }
  } else if (st.done) {
    if (!force) return 'ready';
    const taste = await kvJson(env, 'auto:taste', { artists: {}, tags: {}, history: [] });
    { const bits = await crateBits(env, cfg); st = { week, steps: planSteps(cfg, taste, status, bits), sound: bits.sound, done: false, cand: {}, attempts: 0, startedAt: now.toISOString() }; }
  }
  // Save before heavy work, so a step that keeps failing is skipped after two tries.
  st.attempts = (st.attempts || 0) + 1;
  if (st.attempts > 2 && st.steps.length) { st.steps.shift(); st.attempts = 1; }
  await kvPut(env, 'dig:state', st);
  while (st.steps.length && ctx.used < ctx.budget - 4) {
    const step = st.steps[0];
    try { await runStep(env, ctx, st, step); } catch (e) { status.lastError = String(e.message || e).slice(0, 200); }
    st.steps.shift(); st.attempts = 0;
    const keys = Object.keys(st.cand); if (keys.length > 900) keys.slice(0, keys.length - 900).forEach(k => delete st.cand[k]);
  }
  if (!st.steps.length) return 'built ' + await finishDig(env, cfg, st);
  await kvPut(env, 'dig:state', st);
  return 'building, ' + st.steps.length + ' steps left';
}
// Each hourly run: the original crate, then other crates one at a time in turn (the free plan allows
// only so many requests per run).
async function runAllCrates(env) {
  const out = { main: await runAuto(env, { budget: 30 }) };
  const crates = [...new Set([(await kvJson(env, 'auto:config', {})).crateId].concat(await kvJson(env, 'auto:crates', [])).filter(Boolean))];
  out.lookups = [];
  for (const id of crates.slice(0, 3)) { try { out.lookups.push(await crateLookup(env, id, null, 1)); } catch (e) {} }
  const legacy = await kvJson(env, 'auto:config', null);
  const others = (await kvJson(env, 'auto:crates', [])).filter(c => !legacy || c !== legacy.crateId);
  if (others.length) {
    const cur = await kvJson(env, 'auto:cursor', { i: 0 });
    const id = others[cur.i % others.length];
    await kvPut(env, 'auto:cursor', { i: (cur.i + 1) % others.length });
    out.other = await runAuto(userEnv(env, id), { budget: 15 });
  }
  return out;
}
async function runAuto(env, opts) {
  if (!env.CRATE) return { error: 'no storage' };
  const cfg = await kvJson(env, 'auto:config', null);
  if (!cfg) return { skipped: 'no settings yet' };
  const ctx = { used: 0, budget: opts.budget || 40 };
  const status = await kvJson(env, 'auto:status', {});
  const out = {};
  try { await syncLikes(env, cfg, ctx, status); out.likes = status.likesLast || 0; } catch (e) { status.lastError = 'Likes: ' + String(e.message || e).slice(0, 200); }
  try { await syncApple(env, cfg, ctx, status); } catch (e) { status.lastError = 'Apple: ' + String(e.message || e).slice(0, 200); }
  try { await syncScPlaylists(env, cfg, ctx, status); } catch (e) { status.lastError = 'SoundCloud playlists: ' + String(e.message || e).slice(0, 200); }
  try { out.dig = await runDig(env, cfg, ctx, status, !!opts.force); } catch (e) { status.lastError = 'Dig: ' + String(e.message || e).slice(0, 200); }
  status.lastRun = new Date().toISOString(); out.requests = ctx.used;
  await kvPut(env, 'auto:status', status);
  return out;
}

/* ---------- one-time backfill: every SoundCloud like and every playlist track, not just the newest ---------- */
async function backfill(env, cfg) {
  const ctx = { used: 0, budget: 45 };
  const seen = await kvJson(env, 'auto:seen', { ids: {} });
  const items = [];
  let likesSeen = 0, pages = 0, more = false;
  if (cfg.soundcloud && cfg.scLikes !== false) {
    if (!cfg.scUserId) {
      const u = await sc(env, ctx, '/resolve', { url: cfg.soundcloud.replace(/[?#].*$/, '') });
      if (u && u.kind === 'user') { cfg.scUserId = u.id; cfg.scUser = u.username; await kvPut(env, 'auto:config', cfg); }
    }
    let path = '/users/' + cfg.scUserId + '/likes', params = { limit: 200, linked_partitioning: 1 };
    while (path && ctx.used < 30) {
      const j = await sc(env, ctx, path, params);
      pages++;
      for (const row of (j.collection || [])) {
        const t = scTrack(row.track);
        if (!t) continue;
        likesSeen++; seen.ids[t.id] = 1;
        items.push(crateItem('sc' + t.scid, t.artist, t.title, 'soundcloud like', { soundcloud: t.url, cover: t.art, genre: t.genre || null, tags: (t.tags || []).slice(0, 6) }));
      }
      if (j.next_href) { const u = new URL(j.next_href); path = u.pathname + '?' + [...u.searchParams].filter(([k]) => k !== 'client_id').map(([k, v]) => k + '=' + encodeURIComponent(v)).join('&'); params = {}; } else path = null;
    }
    more = !!path;
  }
  let appleSeen = 0;
  for (const u of (cfg.apple || [])) {
    ctx.used++;
    const r = await get(u);
    if (!r.ok) continue;
    for (const t of appleTracks(await r.text())) {
      appleSeen++;
      const id = 'am' + (await sha(norm(t.artist) + '|' + norm(t.title))).slice(0, 16);
      seen.ids[id] = 1;
      items.push(crateItem(id, t.artist, t.title, 'apple music playlist'));
    }
  }
  const added = await addToCrate(env, cfg.crateId, items);
  await kvPut(env, 'auto:seen', seen);
  return { likesSeen, likePages: pages, moreLikes: more, appleSeen, added };
}

/* ---------- genres for crate tracks that came from SoundCloud (50 tracks per request) ---------- */
async function fillGenres(env, cfg) {
  const ctx = { used: 0, budget: 40 };
  const stored = await kvJson(env, cfg.crateId, { items: [] });
  const todo = (stored.items || []).filter(i => !i.deleted && /^sc\d+$/.test(i.id) && i.genre == null);
  let filled = 0;
  for (let k = 0; k < todo.length && ctx.used < 30; k += 50) {
    const batch = todo.slice(k, k + 50);
    const list = await sc(env, ctx, '/tracks', { ids: batch.map(i => i.id.slice(2)).join(',') });
    const byId = {}; (Array.isArray(list) ? list : (list.collection || [])).forEach(t => { if (t && t.id) byId[t.id] = t; });
    batch.forEach(i => {
      const t = byId[i.id.slice(2)];
      i.genre = t ? (t.genre || '') : '';
      if (t) i.tags = tagList(t.tag_list).slice(0, 6);
      i.updatedAt = Date.now(); filled++;
    });
  }
  if (filled) await kvPut(env, cfg.crateId, { items: stored.items, savedAt: new Date().toISOString() });
  return { filled, left: Math.max(0, todo.length - filled) };
}
