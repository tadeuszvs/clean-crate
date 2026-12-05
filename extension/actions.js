// Website actions. Each function runs inside the store's page (chrome.scripting) and must be
// self-contained. It returns {ok:true} or {ok:false, reason}; reasons the companion understands:
// wrong_match, signed_out, owned, not_found. Anything else is retried later.

async function ccAppleAdd(t) {
  // only ever act on one song's own page: an album page's "…" menu adds the whole album
  if (!/\/song\//.test(location.pathname)) return { ok: false, reason: 'not a song page' };
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const norm = (s) => (s || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]+/g, ' ').trim();
  const has = (hay, ws) => ws.every((w) => (' ' + hay + ' ').includes(' ' + w + ' '));
  const signIn = () => [...document.querySelectorAll('button, a')].some((b) => /^\s*sign in\s*$/i.test(b.textContent || ''));
  // The song's own "…" button lives in the song header (works even when the tab isn't drawn on screen).
  const moreBtn = () => document.querySelector('.song-header-page .song__action-buttons button.contextual-menu__trigger, .song-header-page button[aria-label="more" i]') ||
    [...document.querySelectorAll('button[aria-label="more"], button[aria-label="More"]')]
      .map((b) => ({ b, r: b.getBoundingClientRect() })).filter((x) => x.r.width > 0 && x.r.top < 260)
      .sort((a, c) => c.r.right - a.r.right).map((x) => x.b)[0];
  for (let k = 0; k < 20 && !moreBtn(); k++) await sleep(500);
  if (!moreBtn()) return { ok: false, reason: signIn() ? 'signed_out' : 'page did not load (' + document.visibilityState + ', ' + location.pathname.slice(0, 40) + ', header ' + !!document.querySelector('.song-header-page') + ', triggers ' + document.querySelectorAll('button.contextual-menu__trigger').length + ', text ' + document.body.innerText.length + ')' };
  const parts = t.track.split(' - ');
  const title = parts.length > 1 ? parts.slice(1).join(' - ') : t.track;
  // core title only: drop (…) / […] parts and "prod. / feat. / ft." tails, which store pages write differently
  const core = title.replace(/[\(\[][^\)\]]*[\)\]]/g, ' ').replace(/\b(prod|produced|feat|ft|with)\b.*$/i, ' ');
  const ver = (norm(title).match(/\b(vip|remix|edit|dub|bootleg|flip|extended|rework|refix|remaster(ed)?|acapella|instrumental)\b/g) || []).filter((w) => !norm(core).split(' ').includes(w));
  const tw = norm(core || title).split(' ').filter((w) => w.length > 1 && !['feat', 'ft', 'original', 'mix', 'prod'].includes(w)).slice(0, 3).concat(ver);
  const aw = norm((parts[0] || '').split(/,|&| x | feat\.? | ft\.? /i)[0]).split(' ').filter((w) => w.length > 1);
  const page = norm(document.title + ' ' + (document.querySelector('h1') || {}).textContent);
  if ((tw.length && !has(page, tw)) || (aw.length && !has(page, aw))) return { ok: false, reason: 'wrong_match' };
  const menu = async () => {
    moreBtn().click();
    await sleep(900);
    return [...document.querySelectorAll('.contextual-menu-item__option-text')];
  };
  let opts = await menu();
  const find = (re) => opts.find((o) => re.test(o.textContent || ''));
  if (find(/delete from library|remove from library/i)) { document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })); return { ok: true }; }
  const add = find(/^\s*add to library\s*$/i);
  if (!add) { document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })); return { ok: false, reason: signIn() ? 'signed_out' : 'no Add to Library item' }; }
  (add.closest('button, li, [role="menuitem"]') || add).click();
  await sleep(1800);
  opts = await menu();
  const ok = !!find(/delete from library|remove from library/i);
  document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
  return ok ? { ok: true } : { ok: false, reason: 'add did not stick' };
}

async function ccSoundCloud(t, want) {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const norm = (s) => (s || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]+/g, ' ').trim();
  // SoundCloud's new track page draws the track inside a same-origin iframe (soundcloud.com/n/...) with
  // buttons labelled "Like"/"Unlike". The player bar at the bottom has its own like button for whatever
  // is playing: never use that one. Comment likes sit next to "Reply": never use those either.
  const docs = () => [document, ...[...document.querySelectorAll('iframe')].map((f) => { try { return f.contentDocument; } catch (e) { return null; } }).filter(Boolean)];
  const mainButton = () => {
    for (const d of docs()) {
      if (d !== document) {
        const b = [...d.querySelectorAll('button[aria-label="Like"], button[aria-label="Unlike"]')].find((x) => {
          if (!x.getBoundingClientRect().width) return false;
          let p = x; for (let k = 0; k < 5 && p; k++) p = p.parentElement;
          return !/\bReply\b/.test((p && p.innerText) || '');
        });
        if (b) return { b, liked: () => b.getAttribute('aria-label') === 'Unlike', text: d.body.innerText };
      }
    }
    const scope = document.querySelector('.listenEngagement__footer') || document.querySelector('.listenEngagement .soundActions');
    const b = scope && scope.querySelector('button.sc-button-like');
    if (b) return { b, liked: () => b.classList.contains('sc-button-selected'), text: ((document.querySelector('.soundTitle__title') || {}).textContent || document.title) };
    return null;
  };
  let m = null;
  for (let k = 0; k < 24 && !(m = mainButton()); k++) await sleep(500);
  if (!m) {
    const txt = docs().map((d) => d.body ? d.body.innerText.slice(0, 3000) : '').join(' ');
    if (/sign in|create account/i.test(txt) && !/your library|messages/i.test(txt)) return { ok: false, reason: 'signed_out' };
    return { ok: false, reason: /not found|can.t find that track/i.test(txt) ? 'not_found' : 'no like button' };
  }
  const parts = t.track.split(' - ');
  const title = parts.length > 1 ? parts.slice(1).join(' - ') : t.track;
  const tw = norm(title).split(' ').filter((w) => w.length > 1 && !['feat', 'ft', 'original', 'mix'].includes(w));
  const heading = norm(document.title + ' ' + m.text.slice(0, 400));
  if (tw.length && !tw.every((w) => (' ' + heading + ' ').includes(' ' + w + ' '))) return { ok: false, reason: 'wrong_match' };
  if (m.liked() !== want) { m.b.click(); await sleep(2000); }
  return m.liked() === want ? { ok: true } : { ok: false, reason: 'click did not stick' };
}

async function ccBeatportCart(t) {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const norm = (s) => (s || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]+/g, ' ').trim();
  const cartCount = () => { const b = document.querySelector('[aria-label^="Open Main Cart"]'); const m = b && /(\d+)\s+item/.exec(b.getAttribute('aria-label')); return m ? +m[1] : null; };
  const parts = t.track.split(' - ');
  const title = parts.length > 1 ? parts.slice(1).join(' - ') : t.track;
  const tw = norm(title).split(' ').filter((w) => w.length > 1 && !['feat', 'ft', 'original', 'mix'].includes(w));
  const buttons = () => [...document.querySelectorAll('button[aria-label^="Add track \'"]')];
  for (let k = 0; k < 20 && !buttons().length; k++) await sleep(500);
  if (!buttons().length) {
    if ([...document.querySelectorAll('button, a')].some((b) => /^\s*download\s*$/i.test(b.textContent || ''))) return { ok: false, reason: 'owned' };
    return { ok: false, reason: 'not_found' };
  }
  const btn = buttons().find((b) => tw.every((w) => (' ' + norm(b.getAttribute('aria-label')) + ' ').includes(' ' + w + ' ')));
  if (!btn) return { ok: false, reason: 'wrong_match' };
  const before = cartCount();
  const price = (/Price:\s*([^\s]+)/.exec(btn.getAttribute('aria-label')) || [])[1] || '';
  btn.click();
  for (let k = 0; k < 10; k++) { await sleep(500); if (before !== null && cartCount() > before) return { ok: true, price }; }
  if (/log in|sign in/i.test((document.querySelector('[role="dialog"]') || {}).textContent || '')) return { ok: false, reason: 'signed_out' };
  return before === null ? { ok: true, price } : { ok: false, reason: 'cart did not change' };
}

// Add the song to one of the app's own genre playlists on Apple Music (creates it, private, if it
// doesn't exist yet). t.playlist = "Clean Crate · UKG", t.private, t.exists (created earlier).
async function ccApplePlaylist(t) {
  // only ever act on one song's own page: an album page's "…" menu adds the whole album
  if (!/\/song\//.test(location.pathname)) return { ok: false, reason: 'not a song page' };
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const norm = (s) => (s || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]+/g, ' ').trim();
  const moreBtn = () => document.querySelector('.song-header-page .song__action-buttons button.contextual-menu__trigger, .song-header-page button.contextual-menu__trigger') ||
    [...document.querySelectorAll('button[aria-label="more"], button[aria-label="More"]')]
      .map((b) => ({ b, r: b.getBoundingClientRect() })).filter((x) => x.r.width > 0 && x.r.top < 260)
      .sort((a, c) => c.r.right - a.r.right).map((x) => x.b)[0];
  for (let k = 0; k < 24 && !moreBtn(); k++) await sleep(500);
  if (!moreBtn()) return { ok: false, reason: [...document.querySelectorAll('button, a')].some((b) => /^\s*sign in\s*$/i.test(b.textContent || '')) ? 'signed_out' : 'page did not load (' + innerWidth + 'x' + innerHeight + ', triggers ' + document.querySelectorAll('button.contextual-menu__trigger').length + ')' };
  const parts = t.track.split(' - ');
  const title = parts.length > 1 ? parts.slice(1).join(' - ') : t.track;
  const core = title.replace(/[\(\[][^\)\]]*[\)\]]/g, ' ').replace(/\b(prod|produced|feat|ft|with)\b.*$/i, ' ');
  const ver = (norm(title).match(/\b(vip|remix|edit|dub|bootleg|flip|extended|rework|refix|remaster(ed)?|acapella|instrumental)\b/g) || []).filter((w) => !norm(core).split(' ').includes(w));
  const tw = norm(core || title).split(' ').filter((w) => w.length > 1 && !['feat', 'ft', 'original', 'mix', 'prod'].includes(w)).slice(0, 3).concat(ver);
  const page = norm(document.title);
  if (tw.length && !tw.every((w) => (' ' + page + ' ').includes(' ' + w + ' '))) return { ok: false, reason: 'wrong_match' };
  moreBtn().click();
  await sleep(900);
  const opts = [...document.querySelectorAll('.contextual-menu-item__option-text')];
  const item = opts.find((o) => (o.textContent || '').trim() === t.playlist);
  if (item) {
    (item.closest('button, li, [role="menuitem"]') || item).click();
    await sleep(1800);
    return { ok: true };
  }
  if (t.exists) { document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })); return { ok: false, reason: 'not_ready' }; }
  const np = opts.find((o) => /^\s*new playlist\s*$/i.test(o.textContent || ''));
  if (!np) return { ok: false, reason: 'no New Playlist item' };
  (np.closest('button, li, [role="menuitem"]') || np).click();
  let input = null;
  for (let k = 0; k < 10 && !(input = document.querySelector('input.playlist-title')); k++) await sleep(300);
  if (!input) return { ok: false, reason: 'no playlist form' };
  const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
  input.focus(); set.call(input, t.playlist); input.dispatchEvent(new Event('input', { bubbles: true }));
  const pub = document.querySelector('input.public-checkbox');
  if (pub && pub.checked === !!t.private) pub.click();          // private → "Show on My Profile" off
  await sleep(400);
  const create = [...document.querySelectorAll('button[type="submit"]')].find((b) => /create/i.test(b.textContent || ''));
  if (!create || create.disabled) return { ok: false, reason: 'create disabled' };
  create.click();
  await sleep(2500);
  return document.querySelector('input.playlist-title') ? { ok: false, reason: 'create did not finish' } : { ok: true, created: true };
}

// Same on SoundCloud: the track page's "Add to playlist" box (classic modal in the top page).
async function ccScPlaylist(t) {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const norm = (s) => (s || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]+/g, ' ').trim();
  const docs = () => [document, ...[...document.querySelectorAll('iframe')].map((f) => { try { return f.contentDocument; } catch (e) { return null; } }).filter(Boolean)];
  const addBtn = () => {
    for (const d of docs()) {
      const b = [...d.querySelectorAll('button[aria-label="Add to playlist"], button.sc-button-addtoset')].find((x) => x.getBoundingClientRect().width || d !== document);
      if (b) return b;
    }
    return null;
  };
  for (let k = 0; k < 24 && !addBtn(); k++) await sleep(500);
  if (!addBtn()) return { ok: false, reason: 'no Add to playlist button' };
  const parts = t.track.split(' - ');
  const title = parts.length > 1 ? parts.slice(1).join(' - ') : t.track;
  // core title only: drop (…) / […] parts and "prod. / feat. / ft." tails, which SoundCloud pages write differently
  const core = title.replace(/[\(\[][^\)\]]*[\)\]]/g, ' ').replace(/\b(prod|produced|feat|ft|with)\b.*$/i, ' ');
  const ver = (norm(title).match(/\b(vip|remix|edit|dub|bootleg|flip|extended|rework|refix|remaster(ed)?|acapella|instrumental)\b/g) || []).filter((w) => !norm(core).split(' ').includes(w));
  const tw = norm(core || title).split(' ').filter((w) => w.length > 1 && !['feat', 'ft', 'original', 'mix', 'prod'].includes(w)).slice(0, 3).concat(ver);
  const heading = norm(document.title);
  if (tw.length && !tw.every((w) => (' ' + heading + ' ').includes(' ' + w + ' '))) return { ok: false, reason: 'wrong_match' };
  addBtn().click();
  let filter = null;
  const findFilter = () => { for (const d of docs()) { const x = [...d.querySelectorAll('input')].find((i) => /filter playlists/i.test(i.placeholder || '')); if (x) return x; } return null; };
  for (let k = 0; k < 30 && !(filter = findFilter()); k++) { await sleep(500); if (k === 12) { const b2 = addBtn(); if (b2) b2.click(); } }
  if (!filter) return { ok: false, reason: 'no playlist box' };
  const doc = filter.ownerDocument;   // the box may be drawn in the top page or inside the track frame
  const close = () => { const c = doc.querySelector('.modal__closeButton, button[title="Close"]') || document.querySelector('.modal__closeButton, button[title="Close"]'); if (c) c.click(); };
  const rowFor = () => [...doc.querySelectorAll('a')].filter((a) => (a.textContent || '').trim() === t.playlist)
    .map((a) => { let p = a; for (let k = 0; k < 6 && p; k++) { p = p.parentElement; const b = p && [...p.querySelectorAll('button')].find((x) => /add to playlist|added/i.test(x.textContent || '')); if (b) return b; } return null; }).find(Boolean);
  for (let k = 0; k < 6 && !rowFor(); k++) await sleep(500);
  const b = rowFor();
  if (t.remove) { // take it back out of one of Clean Crate's own playlists: "Added" toggles off
    if (!b) { close(); return { ok: false, reason: 'not_in_playlist' }; }
    if (/added/i.test(b.textContent || '') || b.classList.contains('sc-button-selected')) { b.click(); await sleep(1800); }
    const gone = !/added/i.test(b.textContent || '') && !b.classList.contains('sc-button-selected');
    close();
    return gone ? { ok: true } : { ok: false, reason: 'remove did not stick' };
  }
  if (b) {
    if (!/added/i.test(b.textContent || '')) { b.click(); await sleep(1800); }
    const ok = /added/i.test(b.textContent || '') || b.classList.contains('sc-button-selected');
    close();
    return ok ? { ok: true } : { ok: false, reason: 'add did not stick' };
  }
  const tab = [...doc.querySelectorAll('a.tabs__tab, a, button')].find((a) => /^\s*create a playlist\s*$/i.test(a.textContent || ''));
  if (!tab) { close(); return { ok: false, reason: 'no Create tab' }; }
  tab.click();
  await sleep(1000);
  const save = doc.querySelector('button.createPlaylist__saveButton');
  const panel = save && (save.closest('form') || save.parentElement.parentElement.parentElement);
  const input = panel && [...panel.querySelectorAll('input[type="text"]')].find((x) => x.getBoundingClientRect().width);
  if (!save || !input) { close(); return { ok: false, reason: 'no create form' }; }
  const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
  input.focus(); set.call(input, t.playlist); input.dispatchEvent(new Event('input', { bubbles: true })); input.dispatchEvent(new Event('change', { bubbles: true }));
  const want = t.private ? /private/i : /public/i;
  const lab = [...panel.querySelectorAll('label.sc-radio, label')].find((l) => want.test((l.textContent || '').trim()) && l.querySelector('input[type="radio"]'));
  if (lab && !lab.querySelector('input').checked) lab.click();
  await sleep(500);
  save.click();
  await sleep(3000);
  close();
  return { ok: true, created: true };
}

// Bandcamp: "Buy Digital Track" → minimum price → "Add to cart". NEVER "Check out now".
// The mailing-list box stays unticked (no personal info shared).
async function ccBandcampCart(t) {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const norm = (s) => (s || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]+/g, ' ').trim();
  const buyBtn = () => [...document.querySelectorAll('button.buy-link, button.download-link')].find((b) => /buy digital track/i.test(b.textContent || '')) ||
    [...document.querySelectorAll('button.buy-link, button.download-link')].find((b) => /^\s*digital track\s*$/i.test(b.textContent || ''));
  for (let k = 0; k < 16 && !buyBtn(); k++) await sleep(500);
  const parts = t.track.split(' - ');
  const title = parts.length > 1 ? parts.slice(1).join(' - ') : t.track;
  const tw = norm(title).split(' ').filter((w) => w.length > 1 && !['feat', 'ft', 'original', 'mix'].includes(w));
  const page = norm(document.title + ' ' + ((document.querySelector('h2.trackTitle') || {}).textContent || ''));
  if (tw.length && !tw.every((w) => (' ' + page + ' ').includes(' ' + w + ' '))) return { ok: false, reason: 'wrong_match' };
  if (!buyBtn()) {
    if ([...document.querySelectorAll('button')].some((b) => /free download/i.test(b.textContent || ''))) return { ok: false, reason: 'free' };
    return { ok: false, reason: 'not_found' };
  }
  buyBtn().click();
  let dlg = null;
  for (let k = 0; k < 10 && !(dlg = [...document.querySelectorAll('.ui-dialog')].find((d) => d.offsetParent)); k++) await sleep(400);
  if (!dlg) return { ok: false, reason: 'no purchase box' };
  const text = dlg.innerText || '';
  const min = /\(\s*([^\d\s(]*)\s*([\d.,]+)\s*(?:[A-Z]{3})?\s*or more\)/i.exec(text) || /([^\d\s]?)([\d.,]+)\s*(?:[A-Z]{3})?\s*or more/i.exec(text);
  const price = dlg.querySelector('#userPrice');
  let entered = '';
  if (price) {
    const amount = min ? min[2].replace(',', '.') : '';
    if (!amount || +amount === 0) { const c = [...dlg.querySelectorAll('button, a')].find((b) => /close/i.test((b.textContent || '') + (b.title || ''))); if (c) c.click(); return { ok: false, reason: 'free' }; }
    const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
    price.focus(); set.call(price, amount); price.dispatchEvent(new Event('input', { bubbles: true })); price.dispatchEvent(new Event('keyup', { bubbles: true })); price.dispatchEvent(new Event('change', { bubbles: true }));
    entered = (min[1] || '') + amount;
  }
  const notify = dlg.querySelector('#notify-me');
  if (notify && notify.checked) notify.click();
  await sleep(400);
  const add = [...dlg.querySelectorAll('button')].find((b) => /^\s*add to cart\s*$/i.test(b.textContent || ''));
  if (!add) return { ok: false, reason: 'no Add to cart button' };
  add.click();
  await sleep(2500);
  const cartText = norm(((document.querySelector('#sidecart, .sidecart, #sidecartReveal') || {}).innerText) || '');
  const inCart = tw.length && tw.every((w) => (' ' + cartText + ' ').includes(' ' + w + ' '));
  return inCart || !document.querySelector('.ui-dialog #userPrice:not([style*="none"])') ? { ok: true, price: entered } : { ok: false, reason: 'cart did not change' };
}

// Read (never change) the songs in his Apple Music library: the Songs list, scrolled to the end.
async function ccReadAppleLibrary() {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  // Chrome slows timers to about once a minute in a minimized window; message-channel turns aren't
  // slowed, so pauses are measured with the clock and yield through a MessageChannel (Dec 4)
  const turn = () => new Promise((r) => { const c = new MessageChannel(); c.port1.onmessage = () => r(); c.port2.postMessage(0); });
  const pause = async (ms) => { const until = Date.now() + ms; while (Date.now() < until) await turn(); };
  let sc = null;
  for (let k = 0; k < 40 && !(sc = document.querySelector('div.scrollable-container')) ; k++) await pause(500);
  for (let k = 0; k < 30 && !document.querySelector('[data-testid="library-track"]'); k++) await pause(500);
  if (!document.querySelector('[data-testid="library-track"]')) {
    const signedOut = [...document.querySelectorAll('button, a')].some((b) => /^\s*sign in\s*$/i.test(b.textContent || ''));
    return { ok: false, reason: signedOut ? 'signed_out' : 'library did not load' };
  }
  const seen = new Map();
  const t0 = Date.now();
  let lastNew = Date.now();
  sc.scrollTop = 0;
  await pause(600);
  while (Date.now() - t0 < 540e3) { // keeps going while new songs appear; 9-minute ceiling
    const before = seen.size;
    document.querySelectorAll('[data-testid="library-track"]').forEach((r) => {
      const g = (s) => ((r.querySelector('[data-testid="' + s + '"]') || {}).innerText || '').trim();
      const t = g('library-track__song'), a = g('library-track__artist'), al = g('library-track__album');
      if (t) seen.set(t + '|' + a + '|' + al, { t, a, al });
    });
    if (seen.size > before) lastNew = Date.now();
    window.__ccProgress = seen.size; // the extension shows this count in the app
    const end = sc.scrollTop + sc.clientHeight >= sc.scrollHeight - 10;
    if (end && Date.now() - lastNew > 6000) break;    // at the bottom and nothing more loading
    if (!end && Date.now() - lastNew > 45000) break;  // stalled partway
    sc.scrollTop += Math.max(400, Math.floor(sc.clientHeight * 0.8));
    sc.dispatchEvent(new Event('scroll'));
    await pause(seen.size > before ? 150 : 400);
  }
  const complete = sc.scrollTop + sc.clientHeight >= sc.scrollHeight - 10;
  // his playlists, from the sidebar (names + pages), so he can tick his DJ playlists in the app
  const lists = [], seenL = {};
  document.querySelectorAll('a[href*="/library/playlist/"]').forEach((a) => {
    const n = (a.innerText || a.getAttribute('aria-label') || '').trim(), u = a.href.split('?')[0];
    if (n && !seenL[u]) { seenL[u] = 1; lists.push({ n, u }); }
  });
  return { ok: complete, reason: complete ? '' : 'library read incomplete', songs: [...seen.values()], lists };
}

// Read (never change) one of his playlists: every song on its page, scrolled to the end.
async function ccReadApplePlaylist() {
  const turn = () => new Promise((r) => { const c = new MessageChannel(); c.port1.onmessage = () => r(); c.port2.postMessage(0); });
  const sleep = async (ms) => { const until = Date.now() + ms; while (Date.now() < until) await turn(); }; // not slowed in a minimized window
  const ROW = '[data-testid="track-list-item"], .songs-list-row, [data-testid="library-track"]';
  for (let k = 0; k < 40 && !document.querySelector(ROW); k++) await sleep(500);
  if (!document.querySelector(ROW)) {
    const signedOut = [...document.querySelectorAll('button, a')].some((b) => /^\s*sign in\s*$/i.test(b.textContent || ''));
    const empty = /no (songs|items)|add music/i.test(document.body.innerText || '');
    return { ok: empty, reason: signedOut ? 'signed_out' : empty ? '' : 'playlist did not load', songs: [] };
  }
  const txt = (r, sels) => { for (const q of sels) { const e = r.querySelector(q); if (e && (e.innerText || '').trim()) return e.innerText.trim(); } return ''; };
  // Dec 5: playlist pages scroll in #scrollable-page (the library page uses div.scrollable-container);
  // scrolling the wrong one never reached the bottom, so Apple never loaded past the first 100 songs
  const sc = document.querySelector('#scrollable-page, div.scrollable-container') || document.scrollingElement;
  const seen = new Map();
  let still = 0, lastNew = Date.now();
  const t0 = Date.now();
  sc.scrollTop = 0; await sleep(600);
  while (Date.now() - t0 < 540e3) {
    const before = seen.size;
    document.querySelectorAll(ROW).forEach((r) => {
      const t = txt(r, ['[data-testid="track-title"]', '.songs-list-row__song-name', '[data-testid="library-track__song"]']);
      const a = txt(r, ['[data-testid="track-title-by-line"]', '.songs-list-row__by-line', '[data-testid="library-track__artist"]', '.songs-list__col--secondary']);
      if (t) seen.set(t + '|' + a, { t, a: a.split('\n')[0] });
    });
    window.__ccProgress = seen.size;
    const end = sc.scrollTop + sc.clientHeight >= sc.scrollHeight - 10;
    still = seen.size === before ? still + 1 : 0;
    if (seen.size > before) lastNew = Date.now();
    // Apple loads long playlists 100 songs at a time: at the bottom, wait for the next batch (Dec 4: 108 → 100)
    if (end && Date.now() - lastNew > 6000) break;
    if (!end && Date.now() - lastNew > 45000) break;
    sc.scrollTop += Math.max(400, Math.floor(sc.clientHeight * 0.8)); sc.dispatchEvent(new Event('scroll'));
    await sleep(300);
  }
  // how many songs the playlist says it has ("108 songs, 7 hours"): Apple only loads past the first 100 when the
  // page is actually drawn, which a minimized window isn't (Dec 5: housemusic123456789 read 100 of 108)
  // the footer ("108 songs, 6 hours 1 minute") only appears once every song is loaded
  const foot = document.querySelector('[data-testid="tracklist-footer-description"]');
  const m = /(\d[\d,]*)\s+songs?\b/i.exec((foot && foot.innerText) || '');
  const total = m ? +m[1].replace(/,/g, '') : 0;
  return { ok: seen.size > 0, reason: seen.size ? '' : 'no songs read', songs: [...seen.values()], total, partial: !foot || total > seen.size };
}

// Read (never change) his SoundCloud likes: the likes page, scrolled until nothing new loads.
async function ccReadScLikes() {
  // Dec 5: paced like the Apple readers (timers crawl in a minimized window) and stops only after 20 s
  // with nothing new, so a slow next page isn't mistaken for the end (a background read got 48 of 120)
  const turn = () => new Promise((r) => { const c = new MessageChannel(); c.port1.onmessage = () => r(); c.port2.postMessage(0); });
  const sleep = async (ms) => { const until = Date.now() + ms; while (Date.now() < until) await turn(); };
  for (let k = 0; k < 30 && !document.querySelector('.badgeList__item, .soundList__item'); k++) await sleep(500);
  if (!/\/you\/likes|\/likes/.test(location.pathname) || !document.querySelector('.badgeList__item, .soundList__item')) {
    const signedOut = !!document.querySelector('.header__login, button.loginButton') || /signin|login/.test(location.href);
    return { ok: false, reason: signedOut ? 'signed_out' : 'likes did not load' };
  }
  const seen = new Map();
  let still = 0, lastNew = Date.now();
  const t0 = Date.now();
  while (Date.now() - t0 < 540e3 && Date.now() - lastNew < 20000) {
    const before = seen.size;
    document.querySelectorAll('.badgeList__item, .soundList__item').forEach((li) => {
      // the track's title link: a link to /user/track that has text (the artwork link has none)
      const a = [...li.querySelectorAll('a[href]')].find((x) => /^\/[^/]+\/[^/]+/.test(x.getAttribute('href') || '') && (x.innerText || '').trim());
      const u = li.querySelector('.playableTile__usernameHeading, .playableTile__username, .soundTitle__username');
      const h = a && a.getAttribute('href');
      if (h && !seen.has(h)) seen.set(h, { t: (a.innerText || '').trim(), a: ((u && u.innerText) || '').trim(), u: 'https://soundcloud.com' + h.split('?')[0] });
    });
    still = seen.size === before ? still + 1 : 0;
    if (seen.size > before) lastNew = Date.now();
    window.__ccProgress = seen.size; // the extension shows this count in the app (Dec 5)
    const last = [...document.querySelectorAll('.badgeList__item, .soundList__item')].pop();
    if (last) last.scrollIntoView({ block: 'end' });
    window.scrollTo(0, document.body.scrollHeight);
    window.dispatchEvent(new Event('scroll'));
    await sleep(500);
  }
  const done = Date.now() - lastNew >= 20000;
  return { ok: done && seen.size > 0, reason: done ? '' : 'likes read incomplete', songs: [...seen.values()] };
}

// ---------------------------------------------------------------- free downloads (Dec 3, 2026)
// Downloads only: never follows, likes, reposts or comments to unlock a file, never types an email.
// The file lands in Downloads; the Companion checks it's the right song, grades it and files it.

// Bandcamp track page: "Free Download", or "Buy Digital Track" with name-your-price set to 0.
async function ccBandcampFree(t) {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const norm = (s) => (s || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]+/g, ' ').trim();
  const btns = () => [...document.querySelectorAll('button.download-link, button.buy-link')];
  for (let k = 0; k < 16 && !btns().length; k++) await sleep(500);
  const parts = t.track.split(' - ');
  const title = parts.length > 1 ? parts.slice(1).join(' - ') : t.track;
  const tw = norm(title).split(' ').filter((w) => w.length > 1 && !['feat', 'ft', 'original', 'mix', 'clean', 'explicit'].includes(w));
  const page = norm(document.title + ' ' + ((document.querySelector('h2.trackTitle') || {}).textContent || ''));
  if (tw.length && !tw.every((w) => (' ' + page + ' ').includes(' ' + w + ' '))) return { ok: false, reason: 'wrong_match' };
  const free = btns().find((b) => /free download/i.test(b.textContent || ''));
  const nyp = /name your price/i.test((document.querySelector('.buyItem, #trackInfoInner') || document.body).innerText || '');
  const buy = btns().find((b) => /buy digital track|^\s*digital track\s*$/i.test(b.textContent || ''));
  const btn = free || (nyp && buy);
  if (!btn) return { ok: false, reason: 'not_free' };
  btn.click();
  let dlg = null;
  for (let k = 0; k < 12 && !(dlg = [...document.querySelectorAll('.ui-dialog')].find((d) => d.offsetParent)); k++) await sleep(400);
  if (!dlg) return { ok: false, reason: 'no download box' };
  const price = dlg.querySelector('#userPrice');
  if (price && price.offsetParent) {
    const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
    price.focus(); set.call(price, '0'); ['input', 'keyup', 'change'].forEach((e) => price.dispatchEvent(new Event(e, { bubbles: true })));
    await sleep(800);
  }
  const email = dlg.querySelector('#fan_email_address');
  if (email && email.offsetParent) return { ok: false, reason: 'needs_email' };
  const go = [...dlg.querySelectorAll('a, button')].find((b) => b.offsetParent && /download to your computer|download now/i.test(b.textContent || ''));
  if (!go) {
    if (/\bminimum\b|or more/i.test(dlg.innerText || '')) return { ok: false, reason: 'not_free' };
    return { ok: false, reason: 'no download button' };
  }
  go.click();
  return { ok: true, next: 'bandcamp_download_page' };
}

// Bandcamp's download page (bandcamp.com/download?…): pick FLAC (else WAV), wait for the file to be
// ready, and hand back the link. The background page starts the download.
async function ccBandcampDownloadPage() {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  for (let k = 0; k < 20 && !document.querySelector('.item-format, .download-format-tmp, a.item-button'); k++) await sleep(500);
  const fmtBtn = document.querySelector('.item-format');
  if (fmtBtn) {
    fmtBtn.click(); await sleep(600);
    const opts = [...document.querySelectorAll('.formats li, .formats-container li, li[data-value]')];
    const pick = opts.find((o) => /^\s*flac\b/i.test(o.textContent || '')) || opts.find((o) => /^\s*wav\b/i.test(o.textContent || ''));
    if (pick) { pick.click(); await sleep(800); }
  }
  for (let k = 0; k < 120; k++) {
    const a = [...document.querySelectorAll('a.item-button, .download-title a')].find((x) => x.offsetParent && /^https?:/.test(x.href || ''));
    if (a) return { ok: true, href: a.href };
    await sleep(500);
  }
  return { ok: false, reason: 'file was not ready' };
}

// SoundCloud track page with downloads turned on: More (…) → Download file.
async function ccScDownload(t) {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const norm = (s) => (s || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]+/g, ' ').trim();
  const docs = () => [document, ...[...document.querySelectorAll('iframe')].map((f) => { try { return f.contentDocument; } catch (e) { return null; } }).filter(Boolean)];
  const find = (re, sel) => { for (const d of docs()) { const x = [...d.querySelectorAll(sel)].find((b) => b.getBoundingClientRect().width && re.test((b.getAttribute('aria-label') || '') + ' ' + (b.textContent || '') + ' ' + (b.title || ''))); if (x) return x; } return null; };
  let more = null;
  for (let k = 0; k < 24 && !(more = find(/^\s*more\b/i, 'button')); k++) await sleep(500);
  const txt = docs().map((d) => d.body ? d.body.innerText.slice(0, 2000) : '').join(' ');
  if (!more) return { ok: false, reason: /not found|can.t find that track/i.test(txt) ? 'not_found' : 'no menu' };
  const parts = t.track.split(' - ');
  const title = parts.length > 1 ? parts.slice(1).join(' - ') : t.track;
  const tw = norm(title).split(' ').filter((w) => w.length > 1 && !['feat', 'ft', 'original', 'mix', 'free', 'download', 'dl'].includes(w));
  const heading = norm(document.title + ' ' + txt.slice(0, 400));
  if (tw.length && !tw.every((w) => (' ' + heading + ' ').includes(' ' + w + ' '))) return { ok: false, reason: 'wrong_match' };
  more.click(); await sleep(900);
  const dl = find(/download file|^\s*download\s*$/i, 'button, a, [role="menuitem"]');
  if (!dl) { more.click(); return { ok: false, reason: 'no_download' }; }
  dl.click();
  return { ok: true, next: 'wait_download' };
}

// Any other page (an artist or label site): a direct link to an audio file or zip.
function ccFindFileLink() {
  const a = [...document.querySelectorAll('a[href]')].map((x) => x.href).find((h) => /\.(wav|aiff?|flac|mp3|zip)(\?|$)/i.test(h));
  return a ? { ok: true, href: a } : { ok: false, reason: 'no file link' };
}
