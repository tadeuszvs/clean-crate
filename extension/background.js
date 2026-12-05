// Clean Crate extension: every minute, ask the Clean Crate Companion on this computer which website
// actions are out of step, do them in background tabs of this (signed-in) browser, report results.
importScripts('actions.js');
const API = 'http://127.0.0.1:47823';
const PER_RUN = 40;   // catch-up speed: keeps going until the list is done

// A new version gets a clean slate: things that failed under the old version are retried right away.
chrome.runtime.onInstalled.addListener(async () => { await chrome.storage.local.remove('tries'); await chrome.storage.local.remove('waitPl'); chrome.alarms.create('tick', { periodInMinutes: 0.5 }); run(); });
chrome.runtime.onStartup.addListener(() => chrome.alarms.create('tick', { periodInMinutes: 0.5 }));
chrome.alarms.onAlarm.addListener((a) => { if (a.name === 'tick') run(); });
chrome.runtime.onMessage.addListener((m, _s, reply) => { if (m === 'run') { run().then(() => reply(true)); return true; } });

const plan = {
  apple_add: { wait: 2500, func: ccAppleAdd, args: (t) => [t], window: true },
  sc_like: { wait: 3000, func: ccSoundCloud, args: (t) => [t, true] },
  sc_unlike: { wait: 3000, func: ccSoundCloud, args: (t) => [t, false] },
  cart_add: { wait: 3000, func: ccBeatportCart, args: (t) => [t] },
  cart_add_bandcamp: { wait: 3000, func: ccBandcampCart, args: (t) => [t] },
  playlist_add_apple: { wait: 2500, func: ccApplePlaylist, args: (t) => [t], window: true },
  playlist_add_sc: { wait: 3000, func: ccScPlaylist, args: (t) => [t], window: true }, // SoundCloud's playlist box only opens on screen
  playlist_remove_sc: { wait: 3000, func: ccScPlaylist, args: (t) => [Object.assign({}, t, { remove: true })], window: true },
  library_apple: { wait: 4000, func: ccReadAppleLibrary, args: () => [], window: true, timeout: 600e3, bgFirst: true, long: true },
  library_sc: { wait: 4000, func: ccReadScLikes, args: () => [], window: true, timeout: 600e3, bgFirst: true, long: true },
  library_playlist: { wait: 4000, func: ccReadApplePlaylist, args: () => [], window: true, timeout: 600e3, bgFirst: true, long: true },
  free_download: { timeout: 240e3 },
};
function planFor(t) { return plan[t.type === 'playlist_add' ? 'playlist_add_' + t.on : t.type === 'playlist_remove' ? 'playlist_remove_' + t.on : (t.type === 'cart_add' && t.store === 'Bandcamp') ? 'cart_add_bandcamp' : t.type]; }

// Background work happens in Clean Crate's own minimized window, never as a tab in the window he's using
// and never as a window that pops up (Dec 4: a SoundCloud tab showed up while he was working).
let workWin = null;
// One work window, created once and kept minimized (Dec 4): opening a new window for every batch made
// Windows show it. It shows a short note instead of a blank page if it's ever seen.
async function workWindow() {
  if (workWin === null) { const { workWinId } = await chrome.storage.local.get('workWinId'); if (workWinId) workWin = workWinId; }
  if (workWin !== null) {
    try { const w = await chrome.windows.get(workWin); if (w.state !== 'minimized') chrome.windows.update(workWin, { state: 'minimized' }).catch(() => {}); return workWin; }
    catch (e) { workWin = null; }
  }
  const win = await chrome.windows.create({ url: chrome.runtime.getURL('working.html'), focused: false, state: 'minimized' });
  workWin = win.id;
  await chrome.storage.local.set({ workWinId: workWin });
  if (win.state !== 'minimized') chrome.windows.update(workWin, { state: 'minimized' }).catch(() => {});
  return workWin;
}
async function openTab(url) {
  const windowId = await workWindow();
  const tab = await chrome.tabs.create({ windowId, url, active: false });
  if (!tab) throw new Error('could not open tab');
  return new Promise((resolve) => {
    const timer = setTimeout(() => { chrome.tabs.onUpdated.removeListener(l); resolve(tab.id); }, 30000);
    function l(id, info) { if (id === tab.id && info.status === 'complete') { clearTimeout(timer); chrome.tabs.onUpdated.removeListener(l); resolve(tab.id); } }
    chrome.tabs.onUpdated.addListener(l);
  });
}
async function closeWorkWindow() {
  // kept open (minimized) for next time; just make sure it's tucked away
  if (workWin === null) return;
  try { await chrome.windows.update(workWin, { state: 'minimized' }); } catch (e) { workWin = null; }
}

// Apple Music album links with ?i=<track> open the album; the song's own page has the song menu.
function pageFor(t) {
  const m = (t.type === 'apple_add' || t.on === 'apple') && /music\.apple\.com\/([a-z]{2})\/.*[?&]i=(\d+)/.exec(t.url);
  return m ? 'https://music.apple.com/' + m[1] + '/song/' + m[2] : t.url;
}

// Each action gets at most 60 seconds, whatever the website does.
function doAction(t) {
  const ref = { tabId: null };
  const limit = ((planFor(t) || {}).timeout || 60e3) + ((planFor(t) || {}).long ? 60e3 : 0);
  return Promise.race([doActionInner(t, ref), new Promise((r) => setTimeout(() => {
    if (ref.tabId !== null) chrome.tabs.remove(ref.tabId).catch(() => {});
    r({ ok: false, reason: 'timed out' });
  }, limit))]);
}

// Apple Music only draws its song buttons on screen, not in background tabs: open it in a small
// window at the bottom-right corner that doesn't take focus, and close it right after.
// Leftovers (Dec 4): if Chrome ever stops the extension partway, the tabs and windows it opened stay
// open. Each run starts by closing any of Clean Crate's own that are still around.
async function rememberWin(id) { const { ccWins = [] } = await chrome.storage.local.get('ccWins'); ccWins.push(id); await chrome.storage.local.set({ ccWins: ccWins.slice(-20) }); }
async function cleanLeftovers() {
  try {
    const { ccWins = [] } = await chrome.storage.local.get('ccWins');
    for (const id of ccWins) await chrome.windows.remove(id).catch(() => {});
    await chrome.storage.local.set({ ccWins: [] });
    const { workWinId } = await chrome.storage.local.get('workWinId');
    if (workWinId) {
      const note = chrome.runtime.getURL('working.html');
      const tabs = await chrome.tabs.query({ windowId: workWinId }).catch(() => []);
      for (const t of tabs) if ((t.url || t.pendingUrl || '') !== note) await chrome.tabs.remove(t.id).catch(() => {});
    }
  } catch (e) {}
}
function openWindow(url) {
  return new Promise((resolve, reject) => {
    chrome.windows.getLastFocused((last) => {
      const W = 1000, H = 720;
      const left = Math.max(0, (last && last.left || 0) + (last && last.width || 1280) - W - 8);
      const top = Math.max(0, (last && last.top || 0) + (last && last.height || 800) - H - 8);
      chrome.windows.create({ url, type: 'popup', focused: false, width: W, height: H, left, top }, (win) => {
        if (chrome.runtime.lastError || !win || !win.tabs || !win.tabs[0]) return reject(new Error('could not open window'));
        const tabId = win.tabs[0].id;
        rememberWin(win.id);
        const timer = setTimeout(() => { chrome.tabs.onUpdated.removeListener(l); resolve(tabId); }, 30000);
        function l(id, info) { if (id === tabId && info.status === 'complete') { clearTimeout(timer); chrome.tabs.onUpdated.removeListener(l); resolve(tabId); } }
        chrome.tabs.onUpdated.addListener(l);
      });
    });
  });
}

// ---------------------------------------------------------------- free downloads
const GATE = /(hypeddit\.com|toneden\.io|backstaged\.io|droploud\.net|feature\.fm|gate\.fm|bigbassdl|unlock\.|pumpyoursound\.com\/f)/i;
// Smart links only point to stores and streaming services: not a free download at all.
const SMART = /(^|\/\/|\.)(ffm\.to|smarturl\.it|fanlink\.to|lnk\.to|linktr\.ee|show\.co|found\.ee|song\.link|odesli\.co|distrokid\.com|hypeurl\.co|orcd\.co|ditto\.fm|onerpm\.link)\//i;
function directUrl(u) {
  try {
    const url = new URL(u);
    if (/dropbox\.com$/.test(url.hostname)) { url.searchParams.set('dl', '1'); return url.toString(); }
    const g = u.match(/drive\.google\.com\/(?:file\/d\/|open\?id=)([\w-]+)/);
    if (g) return 'https://drive.usercontent.google.com/download?export=download&confirm=t&id=' + g[1];
    if (/\.(wav|aiff?|flac|mp3|m4a|zip)$/i.test(url.pathname)) return u;
  } catch (e) {}
  return null;
}
// Wait for a download that starts after `since` to finish; its file name, or null.
async function waitDownload(since, ms) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const items = await chrome.downloads.search({ startedAfter: new Date(since).toISOString() });
    const done = items.find((d) => d.state === 'complete');
    if (done) return done.filename;
    if (items.length && items.every((d) => d.state === 'interrupted')) return null;
    await new Promise((r) => setTimeout(r, 1000));
  }
  return null;
}
async function startDownload(url, since) {
  await chrome.downloads.download({ url, conflictAction: 'uniquify' });
  return waitDownload(since, 170e3);
}
async function inTab(tabId, func, args) {
  const [res] = await chrome.scripting.executeScript({ target: { tabId }, func, args: args || [] });
  return (res && res.result) || { ok: false, reason: 'no result' };
}
function waitUrl(tabId, re, ms) {
  return new Promise((resolve) => {
    const timer = setTimeout(() => { chrome.tabs.onUpdated.removeListener(l); resolve(false); }, ms);
    function l(id, info, tab) { if (id === tabId && info.status === 'complete' && re.test(tab.url || '')) { clearTimeout(timer); chrome.tabs.onUpdated.removeListener(l); resolve(true); } }
    chrome.tabs.onUpdated.addListener(l);
  });
}
async function freeDownload(t, ref) {
  const since = Date.now() - 1000;
  if (SMART.test(t.url)) return { ok: false, reason: 'not_free' };
  if (GATE.test(t.url)) return { ok: false, reason: 'gate' };
  const direct = directUrl(t.url);
  if (direct) { const f = await startDownload(direct, since); return f ? { ok: true, file: f } : { ok: false, reason: 'download failed' }; }
  let tabId = null;
  try {
    tabId = await openTab(t.url); ref.tabId = tabId;
    await new Promise((r) => setTimeout(r, 2500));
    const tab = await chrome.tabs.get(tabId);
    if (SMART.test(tab.url || '')) return { ok: false, reason: 'not_free' };
    if (GATE.test(tab.url || '')) return { ok: false, reason: 'gate' };
    if (/bandcamp\.com/.test(tab.url || '')) {
      const r1 = await inTab(tabId, ccBandcampFree, [t]);
      if (!r1.ok) return r1;
      const onPage = await waitUrl(tabId, /bandcamp\.com\/download/, 30e3);
      if (!onPage) return { ok: false, reason: 'no download page' };
      await new Promise((r) => setTimeout(r, 2000));
      const r2 = await inTab(tabId, ccBandcampDownloadPage, []);
      if (!r2.ok) return r2;
      const f = await startDownload(r2.href, since);
      return f ? { ok: true, file: f } : { ok: false, reason: 'download failed' };
    }
    if (/soundcloud\.com/.test(tab.url || '')) {
      const r1 = await inTab(tabId, ccScDownload, [t]);
      if (!r1.ok) return r1;
      const f = await waitDownload(since, 120e3);
      return f ? { ok: true, file: f } : { ok: false, reason: 'download did not start' };
    }
    const r = await inTab(tabId, ccFindFileLink, []);
    if (!r.ok) return { ok: false, reason: 'page' };
    const f = await startDownload(r.href, since);
    return f ? { ok: true, file: f } : { ok: false, reason: 'download failed' };
  } catch (e) {
    return { ok: false, reason: String(e && e.message || e).slice(0, 120) };
  } finally {
    if (tabId !== null) chrome.tabs.remove(tabId).catch(() => {});
  }
}

// Long reads (Dec 4): Chrome shuts the extension's worker down if one step takes over 5 minutes, which
// silently killed slow library reads. So the read is started inside the page and checked every few
// seconds: every step is short, and the page does the long part.
async function longRead(tabId, p, t) {
  await chrome.scripting.executeScript({ target: { tabId }, files: ['actions.js'] });
  await chrome.scripting.executeScript({
    target: { tabId },
    func: (name, args) => {
      if (!window.__ccRead) {
        window.__ccRead = { state: 'running' };
        self[name](...args).then((r) => { window.__ccRead = { state: 'done', r }; }, (e) => { window.__ccRead = { state: 'done', r: { ok: false, reason: String((e && e.message) || e).slice(0, 120) } }; });
      }
      return true;
    },
    args: [p.func.name, p.args(t)],
  });
  const t0 = Date.now();
  let lastN = 0;
  while (Date.now() - t0 < p.timeout) {
    await new Promise((r) => setTimeout(r, 4000));
    const [x] = await chrome.scripting.executeScript({ target: { tabId }, func: () => (window.__ccRead ? { state: window.__ccRead.state, n: window.__ccProgress || 0, r: window.__ccRead.state === 'done' ? window.__ccRead.r : null } : null) });
    const v = x && x.result;
    if (!v) return { ok: false, reason: 'library read incomplete (the page reloaded)' };
    if ((await control()).stop) return { ok: false, reason: 'stopped by you' };
    if (v.state !== 'done' && v.n && v.n !== lastN) { lastN = v.n; progress(t.type, 'reading', String(v.n)); }
    if (v.state === 'done') return v.r || { ok: false, reason: 'no result' };
  }
  return { ok: false, reason: 'library read incomplete (took longer than 10 minutes)' };
}
async function doActionInner(t, ref) {
  if (t.type === 'free_download') return freeDownload(t, ref);
  const p = planFor(t);
  if (!p || !t.url) return { ok: false, reason: 'unsupported' };
  let tabId = null;
  try {
    tabId = await (p.window && !t.bg ? openWindow(pageFor(t)) : openTab(pageFor(t)));
    ref.tabId = tabId;
    await new Promise((r) => setTimeout(r, p.wait));
    if (p.long) return await longRead(tabId, p, t);
    const [res] = await chrome.scripting.executeScript({ target: { tabId }, func: p.func, args: p.args(t) });
    return (res && res.result) || { ok: false, reason: 'no result' };
  } catch (e) {
    return { ok: false, reason: String(e && e.message || e).slice(0, 120) };
  } finally {
    if (tabId !== null) chrome.tabs.remove(tabId).catch(() => {});
  }
}

// Self-update: the companion says which extension version is waiting in its folder; if it's newer
// than this one, reload from disk (unpacked extensions re-read their files on reload).
function newer(a, b) {
  const x = String(a || '').split('.').map(Number), y = String(b || '').split('.').map(Number);
  for (let i = 0; i < 3; i++) { if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) > (y[i] || 0); }
  return false;
}
function selfUpdate(data) {
  if (data && newer(data.extVersion, chrome.runtime.getManifest().version)) { chrome.runtime.reload(); return true; }
  return false;
}

// Never get stuck: a run that's been going for more than 4 minutes is treated as dead.
let running = 0;
function idleState() { return new Promise((r) => { try { chrome.idle.queryState(180, r); } catch (e) { r('idle'); } }); }
// tell the companion (and so the app) where a library read stands, so he always knows (Dec 4)
async function control() { try { return await fetch(API + '/control').then((r) => r.json()); } catch (e) { return {}; } }
function progress(type, state, detail) {
  try { fetch(API + '/progress', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ type, state, detail }) }).catch(() => {}); } catch (e) {}
}
// what the extension is doing and why it skipped things, written by the companion to
// _Clean Crate/extension-diag.txt so problems can be seen instead of guessed (Dec 4)
function diag(msg) { progress('diag', 'note', '[' + chrome.runtime.getManifest().version + '] ' + msg); }
async function run() {
  if (running && Date.now() - running < 40 * 60e3) { diag('run skipped: previous run still going since ' + new Date(running).toLocaleTimeString()); return; }
  running = Date.now();
  await cleanLeftovers();
  const log = [];
  try {
    const r = await fetch(API + '/todo');
    if (!r.ok) throw new Error('companion ' + r.status);
    const data = await r.json();
    if (selfUpdate(data)) return;
    const todo = Array.isArray(data.todo) ? data.todo : []; // the companion sends null when there's nothing to do
    diag('run start: ' + todo.length + ' to do (' + todo.slice(0, 6).map((t) => t.type).join(', ') + ')');
    // keep the computer from sleeping while there's work waiting (reads wait for him to step away; a
    // sleeping laptop would never do them). The screen can still turn off. Released when the list is empty.
    try { if (todo.length) chrome.power.requestKeepAwake('system'); else chrome.power.releaseKeepAwake(); } catch (e) {}
    const { tries = {}, made = {}, waitPl = {}, bgFail2: bgFail = {} } = await chrome.storage.local.get(['tries', 'made', 'waitPl', 'bgFail2']);
    const now = Date.now(), blocked = new Set();
    let n = 0, deferWin = false;
    for (const t of todo) {
      if (n >= PER_RUN) break;
      const site = (t.type === 'apple_add' || t.on === 'apple') ? 'apple' : t.type === 'cart_add' ? (t.store || 'store').toLowerCase() : t.type === 'free_download' ? 'free:' + t.id : 'soundcloud';
      if (blocked.has(site)) { diag('skip ' + t.type + ': ' + site + ' signed out this run'); continue; }
      const key = t.type + '|' + t.id, tr = tries[key] || { n: 0, at: 0 };
      if (tr.n >= 3 && now - tr.at < 6 * 3600e3) { diag('skip ' + t.type + ': failed ' + tr.n + ' times, waiting'); if (/^library_/.test(t.type)) progress(t.type, 'paused', ''); continue; }     // keeps failing: wait 6 hours
      if (t.type === 'playlist_add') {
        const pk = t.on + '|' + t.playlist;
        if (made[pk]) t.exists = true;                                   // never create the same playlist twice
        if (waitPl[pk] && now - waitPl[pk] < 10 * 60e3) continue;        // Apple hasn't listed it yet: wait
      }
      // Apple Music needs a visible window. Only open one while he's away from the computer (no keyboard or
      // mouse for 3 minutes) so it never jumps in front of what he's working on (Dec 3).
      // Library reads try Clean Crate's minimized window first (nothing appears in front of him). If Chrome
      // stalls the read there, the next try uses a visible window, only while he's away (Dec 4).
      // a library read he asked for goes first: stop this batch and start over with the read (Dec 4)
      if (!/^library_/.test(t.type) && n > 0) {
        const c = await control();
        if (c.readPending) { diag('pausing other work: a library read was requested'); deferWin = false; break; }
      }
      if (/^library_/.test(t.type)) { const c = await control(); if (c.stop) { diag('skip ' + t.type + ': stopped by you'); continue; } }
      const pl = planFor(t) || {};
      if (pl.bgFirst && !(bgFail[t.type] && now - bgFail[t.type] < 24 * 3600e3)) t.bg = true;
      if (pl.window && !t.bg && (await idleState()) === 'active') { deferWin = true; diag('wait ' + t.type + ': needs a window, you are active'); continue; }
      diag('start ' + t.type + (t.bg ? ' (background)' : '') + ': ' + (t.track || '').slice(0, 60));
      if (/^library_/.test(t.type)) progress(t.type, 'reading', t.playlist || '');
      let res = await doAction(t);
      // a long playlist that stopped at Apple's first 100 in the background: if he's away, read it again in a
      // window right away (drawn pages load the rest); if he's using the computer, keep what was read (Dec 5)
      if (t.type === 'library_playlist' && t.bg && res.ok && res.partial && (await idleState()) !== 'active') {
        diag('retry ' + (t.playlist || '') + ' in a window: the background read got ' + res.songs.length + ' of ' + res.total);
        const r2 = await doAction({ ...t, bg: false });
        if (r2.ok && r2.songs && r2.songs.length > res.songs.length) res = r2;
      }
      if (res.partial) diag('partial ' + (t.playlist || '') + ': ' + (res.songs || []).length + ' of ' + res.total + ' songs');
      diag('done ' + t.type + ': ' + (res.ok ? 'ok' : 'failed: ' + res.reason) + (res.songs ? ' (' + res.songs.length + ' songs)' : ''));
      if (t.bg && /incomplete|did not load|no songs/.test(res.reason || '')) { bgFail[t.type] = now; res.reason += ' (in the background; next try in a visible window while you’re away)'; }
      if (t.bg && res.ok) delete bgFail[t.type];
      if (t.type === 'playlist_add') {
        const pk = t.on + '|' + t.playlist;
        if (res.created) made[pk] = now;
        if (res.reason === 'not_ready') waitPl[pk] = now; else delete waitPl[pk];
      }
      n++;
      if (t.bg && !res.ok) { /* a stalled background read doesn't count as a strike */ } else if (res.ok || (t.type !== 'playlist_add' && ['wrong_match', 'owned', 'not_found', 'free', 'gate', 'needs_email', 'not_free', 'no_download'].includes(res.reason)) || res.reason === 'not_ready') delete tries[key];
      else tries[key] = { n: tr.n + 1, at: now };
      if (res.reason === 'signed_out') blocked.add(site);
      log.push({ at: now, v: chrome.runtime.getManifest().version, track: t.track, type: t.type, ok: !!res.ok, reason: res.reason || '' });
      await fetch(API + '/result', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ id: t.id, type: t.type, on: t.on, playlist: t.playlist, track: t.track, ...res }) }).catch(() => {});
    }
    if (deferWin && todo.some((t) => /^library_/.test(t.type))) progress('library', 'waiting', '');
    fetch(API + '/result', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ id: '__ext', type: 'heartbeat', ok: true, reason: JSON.stringify(log.slice(0, 10)) }) }).catch(() => {});
    const { history = [] } = await chrome.storage.local.get('history');
    await chrome.storage.local.set({ tries, made, waitPl, bgFail2: bgFail, last: { at: now, done: n, left: Math.max(0, todo.length - n) }, history: log.concat(history).slice(0, 40) });
  } catch (e) {
    diag('run error: ' + String(e).slice(0, 200));
    await chrome.storage.local.set({ last: { at: Date.now(), error: /fetch/i.test(String(e)) ? 'The Clean Crate Companion isn’t running on this computer.' : String(e) } });
  } finally {
    running = 0;
    await closeWorkWindow();
  }
  // More waiting? Start the next batch right away instead of waiting for the next minute.
  const { last } = await chrome.storage.local.get('last');
  if (last && last.left > 0 && last.done > 0) setTimeout(run, 1000);
  else waitForWork();
}
// Reads start in seconds (Dec 4): between runs, keep one quiet request open to the companion; it answers
// the moment he taps "Read my libraries now", and the run starts right away.
let waiting = false;
async function waitForWork() {
  if (waiting) return;
  waiting = true;
  try {
    for (let k = 0; k < 8; k++) { // about 3 minutes, then the regular check takes over
      const r = await fetch(API + '/wait').then((x) => x.json()).catch(() => null);
      if (!r) break;
      if (r.work) { waiting = false; run(); return; }
    }
  } finally { waiting = false; }
}
try { chrome.idle.setDetectionInterval(180); chrome.idle.onStateChanged.addListener((s) => { if (s !== 'active') run(); }); } catch (e) {}
