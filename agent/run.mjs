/*
 * Clean Crate cloud runner (GitHub Actions, nightly). No device needs to be on.
 * For each crate track whose free download is verified (best.free && freeOk) and reachable without
 * Tadeusz's own logins: download it, check quality, convert WAV/AIFF to FLAC (lossless, half the size),
 * file it by genre into his Google Drive-synced Rekordbox Assets folder, trash the low-quality copy it
 * replaces, and mark the track got in the crate. Anything that needs his accounts (follow/repost gates,
 * Spotify connect, CAPTCHAs) is left for the laptop job, which also imports into Rekordbox.
 *
 * Env: CRATE_KEY (sync key), GATEWAY (web app URL ending in ?key=...). Optional: MAX_TRACKS (default 15), DRY_RUN=1.
 * Logs print counts only (this repo is public).
 */
import { chromium } from 'playwright';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

const SYNC = process.env.CRATE_URL || 'https://clean-crate-lookup.tadeusz-c41.workers.dev/sync?key=' + process.env.CRATE_KEY;
const GWRAW = process.env.GATEWAY || process.env.GATEWAY_URL || '';
const GW = GWRAW.split('?')[0], GWKEY = process.env.GATEWAY_KEY || (GWRAW.match(/[?&]key=([^&]+)/) || [])[1];
const MAX = +(process.env.MAX_TRACKS || 15);
const DRY = process.env.DRY_RUN === '1';
const HERE = path.dirname(new URL(import.meta.url).pathname);
const WORK = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-'));
const AUDIO = /\.(wav|aiff?|flac|mp3|m4a|zip)$/i;
// Gates and pages that need his own SoundCloud/Spotify/Instagram logins: left for the laptop job.
const NEEDS_ACCOUNT = /(soundcloud\.com|on\.soundcloud\.com|hypeddit\.com|toneden\.io|backstaged\.io|droploud\.net|fanlink\.to|feature\.fm|gate\.fm|smarturl\.it)/i;

const sleep = ms => new Promise(r => setTimeout(r, ms));
const now = () => Date.now();
const safeName = s => String(s).replace(/[\\/:*?"<>|]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 150);

async function gw(op, body) {
  const r = await fetch(GW, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ key: GWKEY, op, ...body }), redirect: 'follow' });
  const t = await r.text();
  let j; try { j = JSON.parse(t); } catch (e) { throw new Error('gateway: ' + t.slice(0, 120)); }
  if (j.error) throw new Error('gateway: ' + j.error);
  return j;
}

/* ---------- which folder ---------- */
const GENRE_FOLDERS = [
  [/speed ?garage|bassline|uk ?garage|\bukg\b|2 ?step|garage|\b140\b|grime|uk ?funky|niche/, 'UKG'],
  [/jungle/, 'Jungle417'],
  [/drum ?(and|&|n|'n') ?bass|\bdnb\b|liquid|neuro/, 'DnB'],
  [/reggaeton|perreo/, 'Reggaeton old-new'],
  [/latin|baile|dembow|cumbia|funk carioca/, 'Latin Beatz'],
  [/hip ?hop|\brap\b|trap|drill|plugg/, 'Rap'],
  [/house|techno|\btech\b|disco|electronic|dance/, 'House']
];
function bpmOf(file) {
  try { return parseFloat(execFileSync('python3', [path.join(HERE, 'bpm.py'), file], { encoding: 'utf8', timeout: 90000 }).split(' ')[0]); } catch (e) { return null; }
}
function folderFor(item, file) {
  const low = item.libraryGrade === 'low' && (item.libraryFile || item.file);
  if (low) {
    const rel = String(low).replace(/^BADQUALITY\//, '');
    const isFile = /\.(wav|aiff?|flac|mp3|m4a)$/i.test(rel);
    const dir = (isFile ? rel.split('/').slice(0, -1).join('/') : rel).replace(/ BADQUALITY$/, '').replace(/ BADQUALITY\//, '/');
    if (dir && !/soundcloud\s+rips/i.test(dir)) return dir;
  }
  const hay = [item.genre, ...(item.tags || []), item.q].join(' ').toLowerCase();
  for (const [re, f] of GENRE_FOLDERS) if (re.test(hay)) return f;
  const b = bpmOf(file);
  if (b && ((b >= 165 && b <= 180) || (b >= 112 && b <= 118))) return 'DnB';
  if (b && b >= 118 && b < 128) return 'House';
  return 'UKG';
}

/* ---------- download ---------- */
function directUrl(u) {
  try {
    const url = new URL(u);
    if (/dropbox\.com$/.test(url.hostname)) { url.searchParams.set('dl', '1'); return url.toString(); }
    const g = u.match(/drive\.google\.com\/(?:file\/d\/|open\?id=)([\w-]+)/);
    if (g) return 'https://drive.usercontent.google.com/download?export=download&confirm=t&id=' + g[1];
    if (AUDIO.test(url.pathname)) return u;
  } catch (e) {}
  return null;
}
async function fetchFile(u, dest) {
  const r = await fetch(u, { redirect: 'follow', headers: { 'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131 Safari/537.36' } });
  const type = r.headers.get('content-type') || '';
  if (!r.ok || /text\/html/.test(type)) return null;
  const cd = r.headers.get('content-disposition') || '';
  const nm = (cd.match(/filename\*?=(?:UTF-8'')?"?([^";]+)/i) || [])[1];
  const file = path.join(dest, safeName(decodeURIComponent(nm || path.basename(new URL(r.url).pathname)) || 'track'));
  fs.writeFileSync(file, Buffer.from(await r.arrayBuffer()));
  return file;
}
async function pageDownload(browser, u, dest) {
  const ctx = await browser.newContext({ acceptDownloads: true });
  const page = await ctx.newPage();
  page.on('popup', p => p.close().catch(() => {}));
  try {
    await page.goto(u, { waitUntil: 'domcontentloaded', timeout: 45000 });
    await sleep(2500);
    if (/bandcamp\.com/.test(page.url())) return await bandcamp(page, dest);
    // Generic label/artist page: a direct file link, or a button that starts a download.
    const link = await page.$$eval('a[href]', as => as.map(a => a.href).find(h => /\.(wav|aiff?|flac|mp3|zip)(\?|$)/i.test(h)));
    if (link) return await fetchFile(link, dest);
    const btn = page.getByRole('link', { name: /download/i }).or(page.getByRole('button', { name: /download/i })).first();
    if (await btn.count()) {
      const dl = page.waitForEvent('download', { timeout: 20000 }).catch(() => null);
      await btn.click({ timeout: 8000 }).catch(() => {});
      const d = await dl;
      if (d) { const f = path.join(dest, safeName(d.suggestedFilename())); await d.saveAs(f); return f; }
    }
    return null;
  } finally { await ctx.close(); }
}
async function bandcamp(page, dest) {
  // Free or name-your-price only. Email-only downloads go to the laptop job.
  const free = page.getByText(/^\s*(free download|buy digital track|buy now)\s*$/i).first();
  if (!(await free.count())) return null;
  await free.click({ timeout: 8000 }).catch(() => {});
  await sleep(1500);
  const price = page.locator('#userPrice');
  if (await price.count()) { await price.fill('0'); await sleep(500); }
  if (await page.locator('#fan_email_address, input[type=email]').first().isVisible().catch(() => false)) return null;
  const go = page.getByText(/download to your computer|download now/i).first();
  if (!(await go.count())) return null;
  await go.click({ timeout: 8000 }).catch(() => {});
  await page.waitForURL(/download/, { timeout: 20000 }).catch(() => {});
  const fmt = page.locator('.item-format, .format-type').first();
  if (await fmt.count()) {
    await fmt.click().catch(() => {});
    const flac = page.getByText(/^\s*(WAV|FLAC)\s*$/).first();
    if (await flac.count()) await flac.click().catch(() => {});
  }
  const a = page.locator('a.item-button, a[href*="/download/"]').first();
  await a.waitFor({ state: 'visible', timeout: 60000 }).catch(() => {});
  const dl = page.waitForEvent('download', { timeout: 60000 }).catch(() => null);
  await a.click().catch(() => {});
  const d = await dl;
  if (!d) return null;
  const f = path.join(dest, safeName(d.suggestedFilename()));
  await d.saveAs(f);
  return f;
}
function unzipAudio(file, dest) {
  if (!/\.zip$/i.test(file)) return [file];
  const dir = path.join(dest, 'unz-' + now());
  execFileSync('unzip', ['-o', '-q', file, '-d', dir]);
  const out = [];
  const walk = d => fs.readdirSync(d, { withFileTypes: true }).forEach(e => { const p = path.join(d, e.name); if (e.isDirectory()) walk(p); else if (/\.(wav|aiff?|flac|mp3|m4a)$/i.test(e.name) && !e.name.startsWith('._')) out.push(p); });
  walk(dir);
  return out;
}

/* ---------- checks ---------- */
const norm = s => String(s || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]+/g, ' ').trim();
const VERSION = /\b(remix|edit|flip|bootleg|dub|vip|rework|refix|mashup|rmx)\b/;
function tagsOf(file) {
  try {
    const j = JSON.parse(execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'format_tags=title,artist', '-of', 'json', file], { encoding: 'utf8' }));
    const t = Object.fromEntries(Object.entries((j.format && j.format.tags) || {}).map(([k, v]) => [k.toLowerCase(), v]));
    return { title: t.title || '', artist: t.artist || '' };
  } catch (e) { return { title: '', artist: '' }; }
}
/* The file must be the song asked for: every title word present, and no remix/edit words the crate title doesn't have. */
function rightSong(item, file) {
  const want = norm(item.title || String(item.q).split(' - ').slice(1).join(' - ') || item.q);
  const t = tagsOf(file);
  const have = norm(t.title + ' ' + path.basename(file));
  const words = want.split(' ').filter(w => w.length > 1 && !['feat', 'ft', 'the', 'original', 'mix', 'extended'].includes(w));
  if (!words.every(w => (' ' + have + ' ').includes(' ' + w + ' '))) return false;
  const extra = (norm(t.title || path.basename(file)).match(VERSION) || [])[0];
  return !extra || VERSION.test(want);
}
function grade(file) {
  return JSON.parse(execFileSync('python3', [path.join(HERE, 'check_quality.py'), file], { encoding: 'utf8', timeout: 240000 }).trim().split('\n').pop());
}
function toFlac(file) {
  if (!/\.(wav|aiff?)$/i.test(file)) return file;
  const out = file.replace(/\.(wav|aiff?)$/i, '.flac');
  execFileSync('ffmpeg', ['-v', 'error', '-y', '-i', file, '-map_metadata', '0', '-c:a', 'flac', '-compression_level', '8', out]);
  return out;
}

/* ---------- upload ---------- */
async function upload(file, rel) {
  const mime = /\.flac$/i.test(file) ? 'audio/flac' : /\.mp3$/i.test(file) ? 'audio/mpeg' : 'application/octet-stream';
  const { uploadUrl } = await gw('session', { root: 'main', path: rel, mime });
  const buf = fs.readFileSync(file);
  const r = await fetch(uploadUrl, { method: 'PUT', headers: { 'content-type': mime, 'content-length': String(buf.length) }, body: buf });
  if (!r.ok) throw new Error('upload failed ' + r.status);
}
async function lowCopy(item) {
  const p = item.libraryGrade === 'low' && (item.libraryFile || item.file);
  if (!p) return null;
  const c = /^BADQUALITY\/| BADQUALITY(\/|$)/.test(p) ? { root: 'bad', path: p.replace(/^BADQUALITY\//, '') } : { root: 'main', path: p };
  if (/\.(wav|aiff?|flac|mp3|m4a)$/i.test(c.path)) return c;
  // Only the folder is known: find the file in it whose name has every word of the title.
  const want = norm(item.title || String(item.q).split(' - ').slice(1).join(' - ') || item.q).split(' ').filter(w => w.length > 1);
  const { files } = await gw('list', c);
  const hit = (files || []).filter(f => want.every(w => (' ' + norm(f) + ' ').includes(' ' + w + ' ')));
  return hit.length === 1 ? { root: c.root, path: c.path + '/' + hit[0] } : null;
}

/* ---------- main ---------- */
async function main() {
  const ping = await gw('ping', {});
  if (!ping.roots || !ping.roots.main) throw new Error('Rekordbox Assets is not in Google Drive yet');
  const crate = await (await fetch(SYNC)).json();
  const day = 864e5;
  const todo = crate.items.filter(i => !i.deleted && i.status !== 'got' && i.best && i.best.free && i.freeOk === true && !i.needsYou && !i.note
    && !(i.cloud && (i.cloud.result === 'filed' || now() - (i.cloud.at || 0) < 6 * day))).slice(0, MAX);
  const browser = await chromium.launch();
  const results = [], queue = [], log = [];
  for (const item of todo) {
    const res = { id: item.id, at: now() };
    try {
      const u = item.best.url;
      if (NEEDS_ACCOUNT.test(u) && !directUrl(u)) { res.result = 'needs laptop'; continue; }
      const dest = fs.mkdtempSync(path.join(WORK, 't-'));
      let got = directUrl(u) ? await fetchFile(directUrl(u), dest) : await pageDownload(browser, u, dest);
      if (!got) { res.result = 'needs laptop'; continue; }
      const files = unzipAudio(got, dest);
      const file = files.find(f => rightSong(item, f));
      if (!file) { res.result = 'wrong track'; continue; }
      const g = grade(file);
      if (g.error || g.grade === 'low') { res.result = 'low quality'; res.grade = g.grade || 'error'; continue; }
      const final = toFlac(file);
      const folder = folderFor(item, final);
      const name = safeName((item.artist ? item.artist + ' - ' : '') + (item.title || String(item.q).split(' - ').slice(1).join(' - ') || item.q)) + path.extname(final).toLowerCase();
      const rel = folder + '/' + name;
      if (!DRY) {
        const ex = await gw('exists', { root: 'main', path: rel });
        if (!ex.exists) await upload(final, rel);
      }
      const low = await lowCopy(item);
      let trashed = false;
      if (low && !DRY) { try { trashed = (await gw('trash', low)).trashed; } catch (e) {} }
      Object.assign(res, { result: 'filed', file: rel, grade: g.grade, replaced: low ? (low.root === 'bad' ? 'BADQUALITY/' : '') + low.path : null, trashed });
      queue.push(JSON.stringify({ at: new Date().toISOString(), import: rel, replaced: res.replaced, track: item.q }));
    } catch (e) {
      res.result = 'error'; res.error = String(e.message || e).slice(0, 160);
    } finally {
      results.push(res);
      log.push([new Date().toISOString().slice(0, 10), JSON.stringify(item.q), item.id, res.result, res.file || '', res.grade || ''].join(','));
    }
  }
  await browser.close();

  // Write back: GET fresh, change only the tracks handled here.
  if (!DRY && results.length) {
    const fresh = await (await fetch(SYNC)).json();
    const by = Object.fromEntries(results.map(r => [r.id, r]));
    fresh.items.forEach(i => {
      const r = by[i.id]; if (!r) return;
      i.cloud = { at: r.at, result: r.result, error: r.error };
      if (r.result === 'filed') { i.status = 'got'; i.libraryFile = r.file; i.libraryGrade = r.grade; }
      if (r.result === 'wrong track') { i.freeOk = false; i.note = 'Free file was a different version'; }
      i.updatedAt = now();
    });
    const put = await fetch(SYNC, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify(fresh) });
    if (!put.ok) throw new Error('crate save failed ' + put.status);
    if (queue.length) await gw('append', { root: 'main', path: '_Clean Crate/rekordbox-queue.jsonl', text: queue.join('\n') + '\n' });
    await gw('append', { root: 'main', path: '_Clean Crate/cloud-log.csv', text: log.join('\n') + '\n' });
  }
  const count = k => results.filter(r => r.result === k).length;
  console.log(JSON.stringify({ checked: results.length, filed: count('filed'), needsLaptop: count('needs laptop'), wrong: count('wrong track'), low: count('low quality'), errors: count('error') }));
}
main().catch(e => { console.error('Run failed:', e.message); process.exit(1); });
