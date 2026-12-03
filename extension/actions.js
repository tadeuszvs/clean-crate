// Website actions. Each function runs inside the store's page (chrome.scripting) and must be
// self-contained. It returns {ok:true} or {ok:false, reason}; reasons the companion understands:
// wrong_match, signed_out, owned, not_found. Anything else is retried later.

async function ccAppleAdd(t) {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const norm = (s) => (s || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]+/g, ' ').trim();
  const has = (hay, ws) => ws.every((w) => (' ' + hay + ' ').includes(' ' + w + ' '));
  const signIn = () => [...document.querySelectorAll('button, a')].some((b) => /^\s*sign in\s*$/i.test(b.textContent || ''));
  const moreBtn = () => [...document.querySelectorAll('button[aria-label="more"], button[aria-label="More"]')]
    .map((b) => ({ b, r: b.getBoundingClientRect() })).filter((x) => x.r.width > 0 && x.r.top < 260)
    .sort((a, c) => c.r.right - a.r.right).map((x) => x.b)[0];
  for (let k = 0; k < 20 && !moreBtn(); k++) await sleep(500);
  if (!moreBtn()) return { ok: false, reason: signIn() ? 'signed_out' : 'page did not load' };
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
  const scope = () => document.querySelector('.listenEngagement__footer') || document.querySelector('.l-listen-hero ~ * .soundActions') || document.querySelector('.listenEngagement .soundActions');
  for (let k = 0; k < 20 && !(scope() && scope().querySelector('button.sc-button-like')); k++) await sleep(500);
  const signedOut = !!document.querySelector('.header__login, button.loginButton, .frontHero__loginButton') && !document.querySelector('.header__userNav, .header__userNavUsernameButton');
  if (signedOut) return { ok: false, reason: 'signed_out' };
  const btn = scope() && scope().querySelector('button.sc-button-like');
  if (!btn) return { ok: false, reason: /not found|can.t find/i.test(document.body.innerText.slice(0, 2000)) ? 'not_found' : 'no like button' };
  const parts = t.track.split(' - ');
  const title = parts.length > 1 ? parts.slice(1).join(' - ') : t.track;
  const tw = norm(title).split(' ').filter((w) => w.length > 1 && !['feat', 'ft', 'original', 'mix'].includes(w));
  const heading = norm((document.querySelector('.soundTitle__title') || {}).textContent || document.title);
  if (tw.length && !tw.every((w) => (' ' + heading + ' ').includes(' ' + w + ' '))) return { ok: false, reason: 'wrong_match' };
  const liked = () => btn.classList.contains('sc-button-selected');
  if (liked() !== want) { btn.click(); await sleep(1800); }
  return liked() === want ? { ok: true } : { ok: false, reason: 'click did not stick' };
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
