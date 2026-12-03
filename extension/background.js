// Clean Crate extension: every minute, ask the Clean Crate Companion on this computer which website
// actions are out of step, do them in background tabs of this (signed-in) browser, report results.
importScripts('actions.js');
const API = 'http://127.0.0.1:47823';
const PER_RUN = 8;

// A new version gets a clean slate: things that failed under the old version are retried right away.
chrome.runtime.onInstalled.addListener(async () => { await chrome.storage.local.remove('tries'); chrome.alarms.create('tick', { periodInMinutes: 1 }); run(); });
chrome.runtime.onStartup.addListener(() => chrome.alarms.create('tick', { periodInMinutes: 1 }));
chrome.alarms.onAlarm.addListener((a) => { if (a.name === 'tick') run(); });
chrome.runtime.onMessage.addListener((m, _s, reply) => { if (m === 'run') { run().then(() => reply(true)); return true; } });

const plan = {
  apple_add: { wait: 3500, func: ccAppleAdd, args: (t) => [t], window: true },
  sc_like: { wait: 3000, func: ccSoundCloud, args: (t) => [t, true] },
  sc_unlike: { wait: 3000, func: ccSoundCloud, args: (t) => [t, false] },
  cart_add: { wait: 3000, func: ccBeatportCart, args: (t) => [t] },
};

function openTab(url) {
  return new Promise((resolve, reject) => {
    chrome.tabs.create({ url, active: false }, (tab) => {
      if (chrome.runtime.lastError || !tab) return reject(new Error('could not open tab'));
      const timer = setTimeout(() => { chrome.tabs.onUpdated.removeListener(l); resolve(tab.id); }, 30000);
      function l(id, info) { if (id === tab.id && info.status === 'complete') { clearTimeout(timer); chrome.tabs.onUpdated.removeListener(l); resolve(tab.id); } }
      chrome.tabs.onUpdated.addListener(l);
    });
  });
}

// Apple Music album links with ?i=<track> open the album; the song's own page has the song menu.
function pageFor(t) {
  const m = t.type === 'apple_add' && /music\.apple\.com\/([a-z]{2})\/.*[?&]i=(\d+)/.exec(t.url);
  return m ? 'https://music.apple.com/' + m[1] + '/song/' + m[2] : t.url;
}

// Each action gets at most 60 seconds, whatever the website does.
function doAction(t) {
  const ref = { tabId: null };
  return Promise.race([doActionInner(t, ref), new Promise((r) => setTimeout(() => {
    if (ref.tabId !== null) chrome.tabs.remove(ref.tabId).catch(() => {});
    r({ ok: false, reason: 'timed out' });
  }, 60e3))]);
}

// Apple Music only draws its song buttons on screen, not in background tabs: open it in a small
// window at the bottom-right corner that doesn't take focus, and close it right after.
function openWindow(url) {
  return new Promise((resolve, reject) => {
    chrome.windows.getLastFocused((last) => {
      const W = 420, H = 520;
      const left = Math.max(0, (last && last.left || 0) + (last && last.width || 1280) - W - 8);
      const top = Math.max(0, (last && last.top || 0) + (last && last.height || 800) - H - 8);
      chrome.windows.create({ url, type: 'popup', focused: false, width: W, height: H, left, top }, (win) => {
        if (chrome.runtime.lastError || !win || !win.tabs || !win.tabs[0]) return reject(new Error('could not open window'));
        const tabId = win.tabs[0].id;
        const timer = setTimeout(() => { chrome.tabs.onUpdated.removeListener(l); resolve(tabId); }, 30000);
        function l(id, info) { if (id === tabId && info.status === 'complete') { clearTimeout(timer); chrome.tabs.onUpdated.removeListener(l); resolve(tabId); } }
        chrome.tabs.onUpdated.addListener(l);
      });
    });
  });
}

async function doActionInner(t, ref) {
  const p = plan[t.type];
  if (!p || !t.url) return { ok: false, reason: 'unsupported' };
  let tabId = null;
  try {
    tabId = await (p.window ? openWindow(pageFor(t)) : openTab(pageFor(t)));
    ref.tabId = tabId;
    await new Promise((r) => setTimeout(r, p.wait));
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
async function run() {
  if (running && Date.now() - running < 4 * 60e3) return;
  running = Date.now();
  const log = [];
  try {
    const r = await fetch(API + '/todo');
    if (!r.ok) throw new Error('companion ' + r.status);
    const data = await r.json();
    if (selfUpdate(data)) return;
    const { todo = [] } = data;
    const { tries = {} } = await chrome.storage.local.get('tries');
    const now = Date.now(), blocked = new Set();
    let n = 0;
    for (const t of todo) {
      if (n >= PER_RUN) break;
      const site = t.type === 'apple_add' ? 'apple' : t.type === 'cart_add' ? 'beatport' : 'soundcloud';
      if (blocked.has(site)) continue;
      const key = t.type + '|' + t.id, tr = tries[key] || { n: 0, at: 0 };
      if (tr.n >= 3 && now - tr.at < 6 * 3600e3) continue;     // keeps failing: wait 6 hours
      const res = await doAction(t);
      n++;
      if (res.ok || ['wrong_match', 'owned', 'not_found'].includes(res.reason)) delete tries[key];
      else tries[key] = { n: tr.n + 1, at: now };
      if (res.reason === 'signed_out') blocked.add(site);
      log.push({ at: now, v: chrome.runtime.getManifest().version, track: t.track, type: t.type, ok: !!res.ok, reason: res.reason || '' });
      await fetch(API + '/result', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ id: t.id, type: t.type, ...res }) }).catch(() => {});
    }
    fetch(API + '/result', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ id: '__ext', type: 'heartbeat', ok: true, reason: JSON.stringify(log.slice(0, 10)) }) }).catch(() => {});
    const { history = [] } = await chrome.storage.local.get('history');
    await chrome.storage.local.set({ tries, last: { at: now, done: n, left: Math.max(0, todo.length - n) }, history: log.concat(history).slice(0, 40) });
  } catch (e) {
    await chrome.storage.local.set({ last: { at: Date.now(), error: /fetch/i.test(String(e)) ? 'The Clean Crate Companion isn’t running on this computer.' : String(e) } });
  } finally {
    running = 0;
  }
}
