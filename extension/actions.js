// Website actions. Each function runs inside the store's page (chrome.scripting) and must be
// self-contained. It returns {ok:true} or {ok:false, reason}; reasons the companion understands:
// wrong_match, signed_out, owned, not_found. Anything else is retried later.

async function ccAppleAdd(t) {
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
  const tw = norm(title).split(' ').filter((w) => w.length > 1 && !['feat', 'ft', 'original', 'mix'].includes(w));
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
