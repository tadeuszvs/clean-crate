(function () {
  'use strict';
  var LI = window.LookupItem, nTok = LI.nTok, officialUrl = LI.officialUrl, officialFree = LI.officialFree, cleanQuery = LI.cleanQuery,
    applyLookup = LI.applyLookup, sourcesFrom = LI.sourcesFrom;
  function withSimpleRetry(q, data) { return LI.withSimpleRetry(q, data, fetchHelper); }
  var $ = function (id) { return document.getElementById(id); };
  function el(tag, cls, text) { var e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; }
  function cssVar(n) { return getComputedStyle(document.documentElement).getPropertyValue(n).trim(); }
  function link(cls, text, href) { var a = el('a', cls, text); a.href = href; a.target = '_blank'; a.rel = 'noopener noreferrer'; return a; }
  var reduced = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  var IOS = /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  function money(v) { return '$' + (Math.round(v * 100) / 100).toFixed(2); }
  function fmtTime(s) { s = Math.round(s || 0); return Math.floor(s / 60) + ':' + ('0' + (s % 60)).slice(-2); }
  function fmtSize(b) { return b > 1e9 ? (b / 1e9).toFixed(1) + ' GB' : b > 1e6 ? Math.round(b / 1e6) + ' MB' : Math.round(b / 1e3) + ' KB'; }
  function sleep(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }

  /* =========================================================== spectrum drawing */
  /* opts.wall marks an encoder cutoff; opts.compare adds the missing range and an estimated full-quality line. */
  function drawSpectrum(cv, db, sr, opts) {
    opts = opts || {};
    var wall = opts.wall;
    var dpr = window.devicePixelRatio || 1, w = cv.clientWidth || 600, h = cv.clientHeight || 170;
    cv.width = Math.round(w * dpr); cv.height = Math.round(h * dpr);
    var g = cv.getContext('2d'); g.setTransform(dpr, 0, 0, dpr, 0, 0); g.clearRect(0, 0, w, h);
    var padL = 2, padR = 2, padT = 12, padB = 20, pw = w - padL - padR, ph = h - padT - padB;
    var nyq = sr / 2, half = db.length, cols = Math.max(40, Math.floor(pw)), ys = new Float64Array(cols), peak = -Infinity, x, k;
    for (x = 0; x < cols; x++) {
      var a = Math.floor(x / cols * half), b = Math.max(a + 1, Math.floor((x + 1) / cols * half)), s = 0;
      for (k = a; k < b; k++) s += db[k];
      ys[x] = s / (b - a); if (ys[x] > peak) peak = ys[x];
    }
    var topDb = peak + 6, range = 110;
    var Y = function (v) { return padT + ph * Math.min(1, Math.max(0, (topDb - v) / range)); };
    var X = function (f) { return padL + pw * f / nyq; };
    var colX = function (i) { return padL + (i + 0.5) / cols * pw; };
    g.font = '500 11px Montserrat, system-ui, sans-serif'; g.textBaseline = 'alphabetic'; g.textAlign = 'center';
    g.strokeStyle = cssVar('--line'); g.fillStyle = cssVar('--muted'); g.lineWidth = 1;
    var step = nyq > 30000 ? 10000 : 5000;
    for (var f = step; f < nyq - 500; f += step) {
      var gx = Math.round(X(f)) + 0.5;
      g.beginPath(); g.moveTo(gx, padT); g.lineTo(gx, padT + ph); g.stroke();
      g.fillText((f / 1000) + ' kHz', gx, h - 5);
    }
    g.beginPath(); g.moveTo(padL, padT + ph + 0.5); g.lineTo(padL + pw, padT + ph + 0.5); g.stroke();
    var bad = cssVar('--bad'), accent = cssVar('--accent');
    if (wall && opts.compare) {
      var wx0 = X(wall.freq);
      g.globalAlpha = 0.13; g.fillStyle = bad; g.fillRect(wx0, padT, padL + pw - wx0, ph); g.globalAlpha = 1;
      /* Estimated full-quality line: carry the level and slope from just below the cutoff on to the top of the range. */
      var hz = nyq / cols, avg = function (f1, f2) { var i1 = Math.max(0, Math.floor(f1 / hz)), i2 = Math.max(i1 + 1, Math.floor(f2 / hz)), s2 = 0; for (var i = i1; i < i2; i++) s2 += ys[i]; return s2 / (i2 - i1); };
      var lvl = avg(wall.freq - 2500, wall.freq - 600), lvl2 = avg(wall.freq - 7000, wall.freq - 5000);
      var slope = Math.min(0, (lvl - lvl2) / 4.25);
      var startF = wall.freq - 1500;
      g.setLineDash([6, 5]); g.strokeStyle = cssVar('--muted'); g.lineWidth = 1.5;
      g.beginPath();
      for (var ff = startF; ff <= nyq; ff += hz) { var yy = Y(lvl + slope * (ff - startF) / 1000 - 2); if (ff === startF) g.moveTo(X(ff), yy); else g.lineTo(X(ff), yy); }
      g.stroke(); g.setLineDash([]);
    }
    g.beginPath(); g.moveTo(padL, padT + ph);
    for (x = 0; x < cols; x++) g.lineTo(colX(x), Y(ys[x]));
    g.lineTo(padL + pw, padT + ph); g.closePath();
    g.globalAlpha = 0.16; g.fillStyle = accent; g.fill(); g.globalAlpha = 1;
    g.beginPath();
    for (x = 0; x < cols; x++) { if (x) g.lineTo(colX(x), Y(ys[x])); else g.moveTo(colX(x), Y(ys[x])); }
    g.strokeStyle = accent; g.lineWidth = 1.6; g.lineJoin = 'round'; g.stroke();
    if (wall) {
      var wx = Math.round(X(wall.freq)) + 0.5;
      g.setLineDash([5, 4]); g.strokeStyle = bad; g.lineWidth = 1.5;
      g.beginPath(); g.moveTo(wx, padT - 6); g.lineTo(wx, padT + ph); g.stroke(); g.setLineDash([]);
      g.fillStyle = bad; g.font = '600 11px Montserrat, system-ui, sans-serif';
      var label = opts.compare ? 'missing above ' + Core.khz(wall.freq) : 'stops at ' + Core.khz(wall.freq), tw = g.measureText(label).width;
      g.textAlign = wx + 8 + tw > w ? 'right' : 'left';
      g.fillText(label, g.textAlign === 'right' ? wx - 7 : wx + 7, padT + 4);
    }
  }
  var plots = [];
  function plot(cv, db, sr, opts) { plots.push([cv, db, sr, opts]); requestAnimationFrame(function () { drawSpectrum(cv, db, sr, opts); }); }
  function redraw() { plots = plots.filter(function (p) { return p[0].isConnected; }); plots.forEach(function (p) { drawSpectrum.apply(null, p); }); }
  var rt; window.addEventListener('resize', function () { clearTimeout(rt); rt = setTimeout(redraw, 120); });
  try { window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', redraw); } catch (e) {}
  try { new MutationObserver(redraw).observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] }); } catch (e) {}

  /* =========================================================== key signature on a staff */
  var SVGNS = 'http://www.w3.org/2000/svg';
  function svg(tag, attrs) { var e = document.createElementNS(SVGNS, tag); for (var k in attrs) e.setAttribute(k, attrs[k]); return e; }
  var SHARP_POS = [8, 5, 9, 6, 3, 7, 4], FLAT_POS = [4, 7, 3, 6, 2, 5, 1];
  function staff(sig, label) {
    var n = Math.abs(sig), gap = 9, w = 52 + n * 11 + 14, base = 50;
    var s = svg('svg', { viewBox: '0 0 ' + w + ' 66', width: w, height: 66, role: 'img', 'aria-label': label, 'class': 'staff' });
    for (var i = 0; i < 5; i++) s.appendChild(svg('line', { x1: 0, x2: w, y1: base - i * gap, y2: base - i * gap, 'class': 'st-line' }));
    var clef = svg('text', { x: 3, y: base + 8, 'class': 'st-clef' }); clef.textContent = '𝄞'; s.appendChild(clef);
    for (var j = 0; j < n; j++) {
      var x = 44 + j * 11, y = base - (sig > 0 ? SHARP_POS[j] : FLAT_POS[j]) * gap / 2;
      if (sig > 0) {
        s.appendChild(svg('path', { d: 'M' + (x + 1.6) + ' ' + (y - 9) + 'V' + (y + 7) + 'M' + (x + 4.8) + ' ' + (y - 7) + 'V' + (y + 9), 'class': 'st-thin' }));
        s.appendChild(svg('path', { d: 'M' + (x - 0.5) + ' ' + (y - 1.8) + 'L' + (x + 7) + ' ' + (y - 4.2) + 'M' + (x - 0.5) + ' ' + (y + 4.2) + 'L' + (x + 7) + ' ' + (y + 1.8), 'class': 'st-thick' }));
      } else {
        s.appendChild(svg('path', { d: 'M' + x + ' ' + (y - 14) + 'V' + (y + 4.5) + 'C' + (x + 3) + ' ' + (y + 2.5) + ' ' + (x + 8.5) + ' ' + (y - 0.5) + ' ' + (x + 7.4) + ' ' + (y - 3.4) + 'C' + (x + 6.4) + ' ' + (y - 6) + ' ' + (x + 2) + ' ' + (y - 4.5) + ' ' + x + ' ' + (y - 1.5), 'class': 'st-flat' }));
      }
    }
    return s;
  }

  /* =========================================================== tabs */
  var VIEWS = ['home', 'weekly', 'dig', 'crate', 'sets', 'check', 'guide'];
  function show(view, push) {
    if (VIEWS.indexOf(view) < 0) view = 'home';
    VIEWS.forEach(function (v) { $('view-' + v).hidden = v !== view; });
    [].forEach.call(document.querySelectorAll('.tab'), function (t) { if (t.dataset.view === view) t.setAttribute('aria-current', 'page'); else t.removeAttribute('aria-current'); });
    if (push !== false && location.hash !== '#' + view) { try { history.replaceState(null, '', '#' + view); } catch (e) { location.hash = view; } }
    if (view === 'crate') renderCrate();
    if (view === 'check') redraw();
    if (view === 'weekly') Weekly.show();
    if (view === 'home') Home.show();
    if (typeof renderSideMe === 'function') renderSideMe();
    if (view === 'sets') Sets.render();
    window.scrollTo(0, 0);
  }
  [].forEach.call(document.querySelectorAll('.tab'), function (t) { t.addEventListener('click', function () { show(t.dataset.view); }); });
  window.addEventListener('hashchange', function () { var h = location.hash.slice(1); if (/^sync-/.test(h)) joinFromText(location.href); else if (VIEWS.indexOf(h) >= 0) show(h, false); });

  /* =========================================================== crate data */
  var LS = 'clean-crate-v2', LS1 = 'clean-crate-v1', LS_SYNC = 'clean-crate-sync';
  var state = { items: [], tab: 'get', buying: false, sort: 'genre', openGenres: {}, mix: null, sel: {}, undo: null };
  var remote = { mode: 'local', col: null, key: null, timer: null, pending: false };

  function lsGet(k) { try { return localStorage.getItem(k); } catch (e) { return null; } }
  function lsSet(k, v) { try { if (v == null) localStorage.removeItem(k); else localStorage.setItem(k, v); } catch (e) {} }
  function loadLocal() {
    var v2 = null; try { v2 = JSON.parse(lsGet(LS) || 'null'); } catch (e) {}
    if (v2 && Array.isArray(v2.items)) return v2.items.map(function (i) { if (i.found === 'pending' && Date.now() - (i.updatedAt || 0) > 120000) i.found = 'error'; return i; });
    var v1 = []; try { v1 = JSON.parse(lsGet(LS1) || '[]') || []; } catch (e) {}
    return v1.filter(function (o) { return o && o.q; }).map(function (o) {
      return { id: o.id || newId(), q: o.q, status: o.got ? 'got' : 'get', found: 'pending', from: 'search', added: o.added || Date.now(), updatedAt: Date.now() };
    });
  }
  function saveLocal() {
    var cutoff = Date.now() - 30 * 864e5;
    state.items = state.items.filter(function (i) { return !i.deleted || i.cleanedAt || i.kind || (i.updatedAt || 0) > cutoff; });
    lsSet(LS, JSON.stringify({ items: state.items }));
  }
  function newId() {
    var b = new Uint8Array(9); (window.crypto || {}).getRandomValues ? crypto.getRandomValues(b) : b.forEach(function (_, i) { b[i] = Math.random() * 256; });
    return 't' + [].map.call(b, function (x) { return ('0' + x.toString(16)).slice(-2); }).join('');
  }
  function liveItems() { return state.items.filter(function (i) { return !i.deleted; }); }
  function findByQuery(q) { var k = Core.crateKey(q); return liveItems().filter(function (i) { return Core.crateKey(i.q) === k; })[0] || null; }
  function getItem(id) { return state.items.filter(function (i) { return i.id === id; })[0] || null; }

  function commit(item) {
    item.updatedAt = Date.now();
    var i = state.items.indexOf(item);
    if (i < 0) { var j = -1; state.items.forEach(function (x, n) { if (x.id === item.id) j = n; }); if (j >= 0) state.items[j] = item; else state.items.push(item); }
    if (remote.mode === 'claude') {
      var ref = remote.col.doc(item.id);
      (item.deleted ? ref.delete() : ref.set(JSON.parse(JSON.stringify(item)))).catch(function () { setDot('Could not save that change', 'bad'); });
    } else if (remote.mode === 'kv') schedulePush();
    // Batch the save and redraw: a re-check commits hundreds of tracks in a row, and redrawing the whole
    // crate after each one froze the page (Dec 2, 2026).
    clearTimeout(commitTimer);
    commitTimer = setTimeout(function () { saveLocal(); renderBadge(); if (!$('view-crate').hidden) renderCrate(); }, 250);
  }
  var commitTimer = null;
  function removeItem(item) { item.deleted = true; commit(item); }
  /* A track leaves the crate once a Club ready or Good enough copy is in Rekordbox Assets. */
  /* A free file counts only when it comes from the artist (or their label's link page), not a random re-upload. */
  function markFree() {
    var n = 0;
    state.items.forEach(function (i) {
      if (i.deleted || !i.best || !i.best.free) return;
      var ok = officialFree(i);
      if (i.freeOk !== ok) { i.freeOk = ok; i.updatedAt = Date.now(); n++; }
    });
    if (n) { saveLocal(); if (remote.mode === 'kv') schedulePush(); }
  }
  // Save every crate track to his streaming libraries (asked Dec 1, 2026): exact song on Apple Music
  // goes into his Apple Music library; the artist's own SoundCloud upload gets liked. The nightly
  // laptop run does the clicking and fills i.saved. Tracks already in his library get skipped.
  function exactSong(s) { return s && (s.match === 'exact' || s.match === 'same song'); }
  // Same artist too, not just the same title (Dec 1: "Your Eyes" matched a 2006 song by another Jude).
  function sameArtist(s, i) {
    var mine = (i.artist || '').split(/,|&| x | and | feat\.? | ft\.? |\//i).map(nTok).filter(function (a) { return a.length >= 3; });
    var theirs = nTok(s.artist);
    if (!mine.length || theirs.length < 3) return false;
    return mine.some(function (a) { return theirs.indexOf(a) >= 0 || a.indexOf(theirs) >= 0; });
  }
  /* Where music lives (Dec 2, 2026). The user picks which linked platforms keep new music and whether
     a song should exist only once. Tadeusz: Apple Music and SoundCloud both on, one copy only, Apple first —
     a song on Apple Music lives there and is NOT in his SoundCloud likes. Settings ride along in the crate
     as a hidden record (kind 'prefs') so the phone, the laptop and the hourly job all see them. */
  var PREFS_ID = '__prefs';
  var DEFAULT_PREFS = { keep: { apple: true, sc: true }, order: ['apple', 'sc'], oneCopy: true, playlists: true, privatePlaylists: true, cleanupApprovedAt: null, dj: 'rekordbox', lowQuality: 'separate', mirror: { apple: true, sc: true }, budget: 100 };
  function prefsItem() { for (var k = 0; k < state.items.length; k++) if (state.items[k].id === PREFS_ID) return state.items[k]; return null; }
  function prefs() {
    var p = (prefsItem() || {}).prefs || {}, d = JSON.parse(JSON.stringify(DEFAULT_PREFS));
    Object.keys(p).forEach(function (k) { d[k] = k === 'keep' ? Object.assign(d.keep, p.keep) : p[k]; });
    return d;
  }
  function setPrefs(patch) {
    var it = prefsItem() || { id: PREFS_ID, kind: 'prefs', deleted: true, q: '(Clean Crate settings)', added: Date.now() };
    it.prefs = Object.assign(prefs(), patch);
    commit(it); markSave();
  }
  function scUrlOf(i) {
    var u = null;
    (i.sources || []).forEach(function (s) { if (!u && /soundcloud/i.test(s.store) && /^https:\/\/(www\.)?soundcloud\.com\/[^/]+\/[^/?#]+/.test(s.url || '')) u = s.url; });
    return u || (/soundcloud\.com\//.test(i.soundcloud || '') ? i.soundcloud : null) || (/soundcloud\.com\//.test(i.url || '') ? i.url : null) || i.pushUrl || null;
  }
  function saveTargets(i) {
    var src = i.sources || [], apple = null, sc = null, P = prefs();
    src.forEach(function (s) {
      if (!exactSong(s) || !s.url || !sameArtist(s, i)) return;
      if (!apple && /apple|itunes/i.test(s.store)) apple = s.url;
      if (!sc && /soundcloud/i.test(s.store) && /^https:\/\/(www\.)?soundcloud\.com\/[^/]+\/[^/?#]+/.test(s.url) && officialUrl(s.url, i)) sc = s.url;
    });
    if (!sc && i.soundcloud && /^https:\/\/(www\.)?soundcloud\.com\/[^/]+\/[^/?#]+/.test(i.soundcloud) && officialUrl(i.soundcloud, i)) sc = i.soundcloud;
    var sv = i.saved || {};
    if (sv.appleNote) apple = null;                         // a match he/we rejected stays rejected
    if (sv.scNote) sc = null;
    if (sc && /demo|snippet|preview|reprise|teaser/i.test(sc) && !/demo|snippet|preview|reprise|teaser/i.test(i.q || '')) sc = null;
    var inApple = i.from === 'apple music playlist' || !!sv.apple;
    var onApple = P.keep.apple && (!!apple || inApple);
    var onSc = P.keep.sc && (!!sc || i.from === 'soundcloud like');
    if (i.from === 'apple music playlist') apple = null;    // already in his Apple Music library
    if (i.from === 'soundcloud like') sc = null;            // already liked
    // His own SoundCloud likes from before he approved the library cleanup are handled by that cleanup.
    var ownOld = i.from === 'soundcloud like' && !(P.cleanupApprovedAt && (i.added || 0) > P.cleanupApprovedAt);
    if (ownOld) apple = null;
    if (!P.keep.apple) apple = null;
    if (!P.keep.sc) sc = null;
    if (P.oneCopy) {
      var home = null;
      P.order.forEach(function (pl) { if (!home && (pl === 'apple' ? onApple : onSc)) home = pl; });
      if (home === 'apple') sc = null;
      if (home === 'sc') apple = null;
    }
    return { apple: apple, sc: sc };
  }
  // A SoundCloud like that should go because the song lives on Apple Music (one copy only).
  function likedByUs(i) { var sv = i.saved || {}; if (sv.scRemovedAt) return false; return !!sv.sc || (i.pushTo === 'soundcloud' && !!i.pushedAt); }
  function shouldUnlike(i, t) {
    var P = prefs(), sv = i.saved || {};
    if (!P.oneCopy || P.order[0] !== 'apple' || sv.scRemovedAt) return false;
    var inApple = !!(t.apple || sv.apple || i.from === 'apple music playlist');
    if (!inApple) return false;
    if (likedByUs(i)) return true;
    return i.from === 'soundcloud like' && !!(P.cleanupApprovedAt && (i.added || 0) > P.cleanupApprovedAt);
  }
  function markSave() {
    var n = 0;
    state.items.forEach(function (i) {
      if (i.kind || (i.deleted && !i.cleanedAt)) return;   // settings/library records, skipped/removed tracks: leave alone
      if (i.streaming) return;   // streaming-only tracks from DJ software: wanted as files, never saved to libraries (Dec 3)
      var t = saveTargets(i), cur = i.save || {}, sv = i.saved || {};
      if (cur.apple !== t.apple || cur.sc !== t.sc) { i.save = t; i.updatedAt = Date.now(); n++; }
      // a dig pick waiting for a SoundCloud like goes to Apple Music instead when it's there
      if (t.apple && i.pushTo === 'soundcloud' && !i.pushedAt) { delete i.pushTo; i.updatedAt = Date.now(); n++; }
      var unlike = shouldUnlike(i, t);
      if (unlike && !i.unlike) { i.unlike = true; i.unlikeUrl = cur.sc || scUrlOf(i); i.updatedAt = Date.now(); n++; }
      if (!unlike && i.unlike) { delete i.unlike; delete i.unlikeUrl; i.updatedAt = Date.now(); n++; }
    });
    if (n) { saveLocal(); if (remote.mode === 'kv') schedulePush(); }
  }


  /* =========================================================== music libraries (settings + cleanup preview) */
  function libMoves() { return state.items.filter(function (i) { return i.kind === 'libmove'; }); }
  function renderLibraries() {
    if (!$('lib-card')) return;
    var P = prefs();
    $('lib-keep-apple').checked = !!P.keep.apple;
    $('lib-keep-sc').checked = !!P.keep.sc;
    $('lib-one').checked = !!P.oneCopy;
    $('lib-first').value = P.order[0];
    $('lib-first-row').hidden = !P.oneCopy || !(P.keep.apple && P.keep.sc);
    $('lib-pl').checked = !!P.playlists;
    $('lib-private').checked = !!P.privatePlaylists;
    var moves = libMoves(), pending = moves.filter(function (m) { return m.status === 'preview'; });
    var approved = moves.filter(function (m) { return m.status === 'approved'; }).length;
    var done = moves.filter(function (m) { return m.status === 'done'; }).length;
    $('lib-cleanup').hidden = !moves.length;
    if (moves.length) {
      var to = function (m) { return m.move === 'apple→sc' ? 'SoundCloud' : 'Apple Music'; };
      $('lib-cleanup-text').textContent = pending.length
        ? pending.length + ' song' + (pending.length === 1 ? ' is' : 's are') + ' in more than one library. Approving keeps each one only where your settings say (it is added there first, then removed from the other). Tap "Keep both" on any you want left alone.'
        : (approved ? approved + (approved === 1 ? ' approved move is' : ' approved moves are') + ' being done (within the hour while the laptop is on). ' : '') + done + ' done.';
      var ul = $('lib-cleanup-list'); ul.textContent = '';
      moves.filter(function (m) { return m.status === 'preview' || m.status === 'keep'; }).slice(0, 400).forEach(function (m) {
        var li = document.createElement('li'); if (m.status === 'keep') li.className = 'keep';
        var t = document.createElement('span'); t.textContent = m.q + ' → ' + to(m); li.appendChild(t);
        var b = document.createElement('button'); b.className = 'ghost'; b.type = 'button';
        b.textContent = m.status === 'keep' ? 'Undo' : 'Keep both';
        b.addEventListener('click', function () { m.status = m.status === 'keep' ? 'preview' : 'keep'; commit(m); renderLibraries(); });
        li.appendChild(b); ul.appendChild(li);
      });
      $('lib-approve').hidden = !pending.length;
    }
    var note = $('lib-note');
    note.hidden = !pending.length;
    note.textContent = 'Library cleanup ready: ' + pending.length + ' song' + (pending.length === 1 ? '' : 's') + ' to keep in one place. Review →';
  }
  var DJ_HINTS = {
    rekordbox: 'New tracks wait in a "Clean Crate" list under rekordbox xml, and drop off it once Rekordbox has them. When the bell says tracks are ready: right-click Clean Crate → Import Playlist, and Rekordbox analyzes them. One-time setup: Preferences → Advanced → Database → rekordbox xml → Imported Library → pick rekordbox.xml in your DJ folder\'s _Clean Crate folder; then Preferences → View → Layout → tick rekordbox xml.',
    serato: 'Serato support is on the way. For now, drag the new tracks from your DJ folder into Serato.',
    traktor: 'Traktor can do this on its own: Preferences → File Management → add your DJ folder under Music Folders, tick "Import Music-Folders at Startup", and turn on "Analyze new imported tracks".',
    engine: 'Engine DJ support is on the way. For now, add your DJ folder in Engine DJ with auto-analysis on.',
    virtualdj: 'VirtualDJ support is on the way. For now, browse to your DJ folder in VirtualDJ and analyze new files.',
    djay: 'djay can do this on its own: Settings → Library → Import → add the folders where new tracks land.',
    none: 'New tracks are filed into your DJ folder by genre.'
  };
  function renderDJ() {
    if (!$('dj-card')) return;
    var P = prefs();
    $('dj-app').value = P.dj;
    $('dj-hint').textContent = DJ_HINTS[P.dj] || '';
    Array.prototype.forEach.call(document.querySelectorAll('input[name=dj-low]'), function (r) { r.checked = r.value === P.lowQuality; });
  }
  if ($('dj-card')) {
    $('dj-app').addEventListener('change', function () { setPrefs({ dj: this.value, djPicked: true }); $('dj-saved').textContent = 'Saved.'; renderDJ(); });
    Array.prototype.forEach.call(document.querySelectorAll('input[name=dj-low]'), function (r) {
      r.addEventListener('change', function () { if (this.checked) { setPrefs({ lowQuality: this.value }); $('dj-saved').textContent = 'Saved. Applies to the next download.'; renderDJ(); } });
    });
  }
  /* ---------- library check (mirror) ---------- */
  function mirAgo(ms) { if (!ms) return 'never'; var m = Math.round((Date.now() - ms) / 60000); return m < 2 ? 'just now' : m < 90 ? m + ' min ago' : m < 2880 ? Math.round(m / 60) + ' h ago' : Math.round(m / 1440) + ' days ago'; }
  function mirrorRec() { var m = null; state.items.forEach(function (i) { if (i.id === '__mirror') m = i; }); return m; }
  var MIRROR_SECTIONS = [
    { key: 'get', title: 'In your libraries, not in your folders', act: 'Add to my crate to download', what: 'They go into To get, like any crate song.' },
    { key: 'add', title: 'In your DJ playlists, not in Apple Music', act: 'Add to Apple Music', what: 'Files you play from your DJ software’s playlists that Apple Music has (exact song and version) and that aren’t in your library under another name.' },
    { key: 'unlike', auto: true, title: 'In Apple Music and liked on SoundCloud', act: 'Unlike on SoundCloud', what: 'Apple Music is your preferred library, so the SoundCloud like is the extra copy. These are unliked automatically right after a library read.' }
  ];
  function mirrorPending(m) {
    if (!m || !m.counts) return 0;
    var a = m.approve || {}, n = 0;
    MIRROR_SECTIONS.forEach(function (s) { if (!a[s.key] && !s.auto) n += m.counts[s.key] || 0; });
    return n;
  }
  // Undo an approved library-check batch: whatever hasn't happened yet is taken back (not downloaded,
  // not added to Apple Music, not unliked). Things already done stay; they show in the activity log.
  var mirUndoMsg = '';
  function undoMirror(key) {
    var r = mirrorRec(); if (!r || !r.approve || !r.approve[key]) return { undone: 0, kept: 0 };
    var since = r.approve[key] - 60000, pre = { get: 'lg', add: 'la', unlike: 'lu' }[key], undone = 0, kept = 0;
    state.items.forEach(function (i) {
      if (String(i.id).indexOf(pre) !== 0 || (i.added || i.updatedAt || 0) < since || i.undone) return;
      var done = key === 'get' ? (i.status === 'got' || !!i.libraryFile || !!i.lastDownload) : key === 'add' ? !!(i.saved && i.saved.apple) : !!i.unlikedAt || !i.unlike;
      if (done) { kept++; return; }
      i.undone = Date.now(); i.deleted = true; if (key === 'unlike') i.unlike = false; commit(i); undone++;
    });
    r.approve = Object.assign({}, r.approve); delete r.approve[key];
    commit(r); renderMirror(); renderBell();
    return { undone: undone, kept: kept };
  }
  function renderMirror() {
    if (!$('mirror-card')) return;
    var P = prefs(), mp = P.mirror || {};
    $('mir-apple').checked = mp.apple !== false; $('mir-sc').checked = mp.sc !== false;
    var m = mirrorRec(), box = $('mir-sections'); box.textContent = '';
    if (!m || !m.counts) { $('mir-status').textContent = 'Waiting for the first read of your libraries (the laptop does it within the day).'; return; }
    var bits = [];
    if (m.apple && m.apple.read) bits.push('Apple Music: ' + m.apple.songs + ' songs, read ' + mirAgo(Date.parse(m.apple.at)));
    if (m.sc && m.sc.read) bits.push('SoundCloud likes: ' + m.sc.songs + ', read ' + mirAgo(Date.parse(m.sc.at)));
    bits.push('Your folders: ' + m.assets + ' songs');
    if (mirUndoMsg) bits.push(mirUndoMsg);
    $('mir-status').textContent = bits.join(' · ');
    var a = m.approve || {};
    MIRROR_SECTIONS.forEach(function (sec) {
      var n = (m.counts || {})[sec.key] || 0; if (!n) return;
      var wrap = document.createElement('div'); wrap.style.marginTop = '14px';
      var h = document.createElement('h3'); h.className = 'sec-h'; h.textContent = sec.title + ' (' + n + ')'; wrap.appendChild(h);
      var p = document.createElement('p'); p.className = 'hint'; p.textContent = sec.what; wrap.appendChild(p);
      var ul = document.createElement('ul'); ul.className = 'lib-list';
      (m[sec.key] || []).slice(0, 400).forEach(function (x) { var li = document.createElement('li'); var t = document.createElement('span'); t.textContent = x.q + (x.from ? ' · ' + x.from : ''); li.appendChild(t); ul.appendChild(li); });
      wrap.appendChild(ul);
      var row = document.createElement('div'); row.className = 'row'; row.style.marginTop = '8px';
      if (sec.auto) {
        var d0 = document.createElement('span'); d0.className = 'hint'; d0.textContent = 'Happening automatically (after each library read).'; row.appendChild(d0);
      }
      else if (a[sec.key]) {
        var d = document.createElement('span'); d.className = 'hint'; d.textContent = 'Approved ' + mirAgo(a[sec.key]) + ' \u2014 being done while the laptop is on.'; row.appendChild(d);
        var u = document.createElement('button'); u.className = 'ghost'; u.type = 'button'; u.textContent = 'Undo';
        u.addEventListener('click', function () { var res = undoMirror(sec.key); mirUndoMsg = 'Undone: ' + res.undone + ' taken back' + (res.kept ? ', ' + res.kept + ' already done stay as they are.' : '.'); renderMirror(); });
        row.appendChild(u);
      }
      else {
        var b = document.createElement('button'); b.className = 'secondary'; b.type = 'button'; b.textContent = sec.act + ' (' + n + ')';
        b.addEventListener('click', function () { var r = mirrorRec(); if (!r) return; r.approve = Object.assign({}, r.approve || {}); r.approve[sec.key] = Date.now(); commit(r); renderMirror(); renderBell(); });
        row.appendChild(b);
      }
      wrap.appendChild(row); box.appendChild(wrap);
    });
    if (m.removed && m.removed.length) {
      var rw = document.createElement('div'); rw.style.marginTop = '14px';
      var rh = document.createElement('h3'); rh.className = 'sec-h'; rh.textContent = 'You removed these from your libraries (' + m.removed.length + ')'; rw.appendChild(rh);
      var rp = document.createElement('p'); rp.className = 'hint'; rp.textContent = 'Not downloaded yet: taken off your crate. Already downloaded: left alone. Clean Crate won’t put them back.'; rw.appendChild(rp);
      var rl = document.createElement('ul'); rl.className = 'lib-list';
      m.removed.slice(0, 200).forEach(function (x) { var li = document.createElement('li'); var t = document.createElement('span'); t.textContent = x.q + ' · ' + x.where + ' · ' + mirAgo(Date.parse(x.at)); li.appendChild(t); rl.appendChild(li); });
      rw.appendChild(rl); box.appendChild(rw);
    }
    if (!box.childNodes.length) { var ok = document.createElement('p'); ok.className = 'hint'; ok.textContent = 'Your libraries and folders match.'; box.appendChild(ok); }
  }
  if ($('mirror-card')) {
    $('mir-apple').addEventListener('change', function () { var mp = Object.assign({}, prefs().mirror || {}); mp.apple = this.checked; setPrefs({ mirror: mp }); renderMirror(); });
    $('mir-sc').addEventListener('change', function () { var mp = Object.assign({}, prefs().mirror || {}); mp.sc = this.checked; setPrefs({ mirror: mp }); renderMirror(); });
  }
  /* ---------- set up a computer: pairing code ---------- */
  if ($('setup-card')) {
    $('setup-code-btn').addEventListener('click', function () { getPairCode($('setup-code'), $('setup-status')); });
  }
  function libSave(patch) { setPrefs(patch); $('lib-saved').textContent = 'Saved. Applies within the hour.'; renderLibraries(); }
  if ($('lib-card')) {
    $('lib-keep-apple').addEventListener('change', function () { var k = prefs().keep; k.apple = this.checked; libSave({ keep: k }); });
    $('lib-keep-sc').addEventListener('change', function () { var k = prefs().keep; k.sc = this.checked; libSave({ keep: k }); });
    $('lib-one').addEventListener('change', function () { libSave({ oneCopy: this.checked }); });
    $('lib-first').addEventListener('change', function () { libSave({ order: this.value === 'sc' ? ['sc', 'apple'] : ['apple', 'sc'] }); });
    $('lib-pl').addEventListener('change', function () { libSave({ playlists: this.checked }); });
    $('lib-private').addEventListener('change', function () { libSave({ privatePlaylists: this.checked }); });
    $('lib-approve').addEventListener('click', function () {
      libMoves().forEach(function (m) { if (m.status === 'preview') { m.status = 'approved'; m.approvedAt = Date.now(); commit(m); } });
      setPrefs({ cleanupApprovedAt: Date.now() });
      renderLibraries();
    });
    $('lib-note').addEventListener('click', function () {
      $('crate-settings').hidden = false; $('crate-gear').setAttribute('aria-expanded', 'true');
      $('lib-card').open = true; $('lib-card').scrollIntoView({ behavior: 'smooth', block: 'start' });
    });
  }


  /* =========================================================== "Needs you" bell (every tab) */
  // Only things that truly need a person: a step on a website (CAPTCHA, connect, sign-in), paying for
  // carts, approving a library cleanup, and notes the laptop helpers leave (kind 'notices' record).
  function bellEntries() {
    var out = [];
    liveItems().forEach(function (i) {
      if (i.needsYou && tabOf(i) !== 'library') out.push({ text: (i.needsYou.step || 'One step needs you') + ': ' + i.q, short: (i.needsYou.step || 'One step needs you') + ':', sub: i.q, url: i.needsYou.url, act: 'Do this step', done: function () { delete i.needsYou; commit(i); } });
    });
    var unpaid = liveItems().filter(function (i) { return i.cart && i.cart.status === 'added'; });
    if (unpaid.length) {
      var stores = {}; unpaid.forEach(function (i) { stores[i.cart.store] = (stores[i.cart.store] || 0) + 1; });
      out.push({ text: 'Pay for ' + unpaid.length + ' track' + (unpaid.length === 1 ? '' : 's') + ' in your carts (' + Object.keys(stores).map(function (k) { return k + ' ' + stores[k]; }).join(', ') + '), then download them (Beatport: Library \u2192 Download; Bandcamp: the download link). Clean Crate files them from your Downloads.', short: 'Pay for ' + unpaid.length + ' track' + (unpaid.length === 1 ? '' : 's') + ' in your carts', sub: Object.keys(stores).map(function (k) { return k + ' ' + stores[k]; }).join(' · '), go: function () { show('crate'); if (typeof openCarts === 'function') openCarts(); } });
    }
    var pend = state.items.filter(function (i) { return i.kind === 'libmove' && i.status === 'preview'; }).length;
    if (pend) out.push({ text: 'Library cleanup ready: ' + pend + ' song' + (pend === 1 ? '' : 's') + ' to keep in one place.', go: function () { show('crate'); $('lib-note').click(); } });
    var rd = (mirrorRec() || {}).reading;
    if (rd && (rd.state === 'failed' || rd.state === 'offline')) out.unshift({ text: 'Library read stopped: ' + rd.say, go: function () { show('home'); } });
    var mrec = mirrorRec(), mpend = mirrorPending(mrec);
    if (mpend) out.push({ text: 'Library check: ' + mpend + ' song' + (mpend === 1 ? '' : 's') + ' to review (libraries vs. your folders).', short: 'Library check: ' + mpend + ' song' + (mpend === 1 ? '' : 's') + ' to review', go: function () { show('crate'); $('crate-settings').hidden = false; $('mirror-card').open = true; $('mirror-card').scrollIntoView({ behavior: 'smooth', block: 'start' }); } });
    var Pn = prefs();
    if ((Pn.dj || 'rekordbox') === 'rekordbox' && libRec() && rbStale() && Date.now() - (Pn.rbNagAt || 0) > 30 * 864e5)
      out.push({ text: (rbRec() ? 'Time for a fresh Rekordbox collection export' : 'Add your Rekordbox collection') + ' (about a minute). It keeps your keys and play counts current.', go: function () { show('home'); $('home-dj').scrollIntoView({ behavior: 'smooth', block: 'start' }); }, done: function () { setPrefs({ rbNagAt: Date.now() }); } });
    var rec = null; state.items.forEach(function (i) { if (i.id === '__notices') rec = i; });
    if (rec && rec.list) {
      var dis = rec.dismissed || [];
      rec.list.forEach(function (n) {
        if (dis.indexOf(n.text) >= 0) return;
        out.push({ text: n.text, url: n.url, act: 'Open', done: function () { rec.dismissed = (rec.dismissed || []).concat([n.text]).slice(-200); commit(rec); } });
      });
    }
    return out;
  }
  function renderBell() {
    if (!$('bell')) return;
    var e = bellEntries();
    $('bell-n').hidden = !e.length; $('bell-n').textContent = String(e.length);
    $('bell').classList.toggle('on', e.length > 0);
    $('bell').setAttribute('aria-label', e.length ? 'Needs you: ' + e.length : 'Nothing needs you');
    if ($('bell-panel').hidden) return;
    $('bell-empty').hidden = e.length > 0;
    var ul = $('bell-list'); ul.textContent = '';
    e.forEach(function (x) {
      var li = document.createElement('li');
      var p = document.createElement('span'); p.appendChild(recIcon()); p.appendChild(document.createTextNode(x.text)); li.appendChild(p);
      var row = document.createElement('div'); row.className = 'row';
      if (x.url) { var a = document.createElement('a'); a.className = 'btn primary'; a.href = x.url; a.target = '_blank'; a.rel = 'noopener'; a.textContent = x.act || 'Open'; row.appendChild(a); }
      if (x.go) { var g = document.createElement('button'); g.className = 'primary'; g.type = 'button'; g.textContent = 'Go'; g.addEventListener('click', function () { $('bell-panel').hidden = true; $('bell').setAttribute('aria-expanded', 'false'); x.go(); }); row.appendChild(g); }
      if (x.done) { var d = document.createElement('button'); d.className = 'ghost'; d.type = 'button'; d.textContent = 'Done'; d.addEventListener('click', function () { x.done(); renderBell(); }); row.appendChild(d); }
      li.appendChild(row); ul.appendChild(li);
    });
  }
  if ($('bell')) {
    $('bell').addEventListener('click', function () {
      var open = $('bell-panel').hidden; $('bell-panel').hidden = !open; this.setAttribute('aria-expanded', String(open)); renderBell();
    });
    $('bell-close').addEventListener('click', function () { $('bell-panel').hidden = true; $('bell').setAttribute('aria-expanded', 'false'); });
    setInterval(renderBell, 5000);
  }

  function autoClean() {
    var n = 0;
    markFree();
    markSave();
    state.items.forEach(function (i) {
      if (!i.deleted && i.status === 'got' && (i.libraryGrade === 'good' || i.libraryGrade === 'fine')) { i.deleted = true; i.cleanedAt = Date.now(); i.updatedAt = Date.now(); n++; }
    });
    if (n) { saveLocal(); if (remote.mode === 'kv') schedulePush(); }
    return n;
  }

  function group(i) {
    if (i.status === 'got') return 'got';
    if (i.found === 'pending' || i.found === 'queued') return 'pending';
    if (i.found === 'error') return 'error';
    if (i.found === 'none') return i.scOnly && !i.inApple ? 'sconly' : 'none'; // in his Apple library: not "SoundCloud only"
    // Free only when the free file is the exact song (or the same song in a clean/extended/original cut).
    if (i.best && i.best.free) return officialFree(i) && !i.freeWrong ? 'free' : 'check';
    if (i.best) return 'buy';
    return 'check';
  }
  function displayName(i) { return i.artist && i.title ? i.artist + ' – ' + i.title : i.q; }

  /* =========================================================== sync */
  function setDot(text, cls) { var d = $('sync-dot'); d.textContent = text; d.className = 'sync-state' + (cls ? ' ' + cls : ''); }
  function syncLinkFor(key) { return location.origin + location.pathname + '#sync-' + key; }
  function newKey() {
    var b = new Uint8Array(18); crypto.getRandomValues(b);
    return btoa(String.fromCharCode.apply(null, b)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  }
  function kvUrl() { return Core.HELPER + 'sync?key=' + encodeURIComponent(remote.key); }
  // Dec 4: every save says which save it started from (X-Clean-Crate-Base), so the helper can store it
  // without re-merging a big crate; if someone saved in between it answers 409 and we fetch, merge, retry.
  function kvGet() { return fetch(kvUrl(), { cache: 'no-store' }).then(function (r) { if (!r.ok) throw new Error('HTTP ' + r.status); remote.base = r.headers.get('X-Clean-Crate-Saved') || ''; return r.json(); }); }
  function kvPull() {
    return kvGet().then(function (d) {
      state.items = Core.mergeCrates(state.items, d.items || []);
      autoClean();
      saveLocal(); renderBadge(); if (!$('view-crate').hidden) renderCrate(); renderRecent();
      setDot('Synced', 'ok');
      processQueued(); Weekly.refresh();
    }).catch(function () { setDot('Sync offline, saved here', 'bad'); });
  }
  function kvPush() {
    if (remote.pending) { remote.again = true; return Promise.resolve(); }
    remote.pending = true;
    return kvGet().then(function (d) {
      state.items = Core.mergeCrates(state.items, d.items || []);
      saveLocal();
      var h = { 'Content-Type': 'application/json' }; if (remote.base) h['X-Clean-Crate-Base'] = remote.base;
      return fetch(kvUrl(), { method: 'PUT', headers: h, body: JSON.stringify({ items: state.items }) });
    }).then(function (r) {
      if (r.status === 409) { remote.again = true; return; } // saved elsewhere meanwhile: fetch + merge again
      if (!r.ok) throw new Error('HTTP ' + r.status);
      remote.base = r.headers.get('X-Clean-Crate-Saved') || remote.base; setDot('Synced', 'ok');
    })
      .catch(function () { setDot('Sync offline, saved here', 'bad'); })
      .then(function () { remote.pending = false; if (remote.again) { remote.again = false; schedulePush(); } });
  }
  function schedulePush() { clearTimeout(remote.timer); setDot('Saving…'); remote.timer = setTimeout(kvPush, 1200); }
  function startKv(key) {
    remote = { mode: 'kv', col: null, key: key, timer: null, pending: false };
    lsSet(LS_SYNC, key);
    renderSync();
    return kvPull().then(kvPush);
  }
  function stopKv() { lsSet(LS_SYNC, null); remote = { mode: 'local' }; setDot('This device'); renderSync(); Weekly.render(); }
  function joinFromText(text) {
    var m = String(text || '').match(/sync-([A-Za-z0-9_-]{24,64})/);
    if (!m) { $('sync-text').textContent = 'That doesn’t look like a Clean Crate sync link.'; return false; }
    if (remote.mode === 'claude') return false;
    startKv(m[1]);
    try { history.replaceState(null, '', '#crate'); } catch (e) {}
    show('crate', false);
    return true;
  }
  function renderSync() {
    var on = remote.mode === 'kv', claude = remote.mode === 'claude';
    $('sync-off').hidden = on || claude;
    $('sync-on').hidden = !on;
    $('sync-join-row').hidden = claude;
    $('sync-text').textContent = claude ? 'Synced through your Claude account. For your phone, use tadeuszvs.github.io/clean-crate and turn on sync there.'
      : on ? 'Sync is on. Changes on any connected device show up on the others.'
      : 'Your crate is saved on this device only. Turn on sync to share it with your other devices.';
    if (on) $('sync-link').textContent = syncLinkFor(remote.key);
  }
  $('sync-start').addEventListener('click', function () { startKv(newKey()); });
  $('sync-stop').addEventListener('click', stopKv);
  $('sync-copy').addEventListener('click', function () { copyText(syncLinkFor(remote.key), $('sync-copy'), 'Copy link'); });
  $('sync-join-go').addEventListener('click', function () { if (joinFromText($('sync-join').value)) $('sync-join').value = ''; });
  document.addEventListener('visibilitychange', function () { if (!document.hidden && remote.mode === 'kv') kvPull(); });
  // Keep the screen current while it's open (Dec 4): it used to fetch only on open, so a finished read
  // kept showing "Read queued". Every 5 s while a read is pending, every 60 s otherwise.
  (function livePull() {
    var last = 0;
    setInterval(function () {
      if (remote.mode !== 'kv' || document.hidden) return;
      if (Date.now() - last < 60000) return; // the read status itself comes from pollLive every 3 s
      last = Date.now();
      kvPull().then(function () { try { renderSideMe(); if (typeof renderDJLists === 'function' && !$('view-home').hidden) renderDJLists(); } catch (e) {} });
    }, 2500);
  })();
  /* Stay current (Dec 5): GitHub can keep serving the old page for a while after an update, so a normal
     reload isn't enough. The app checks for a newer build every 10 minutes and whenever it comes back into
     view, then reloads itself on a fresh address (never while he is typing). */
  (function stayCurrent() {
    var meta = document.querySelector('meta[name=cc-build]'), mine = meta && meta.content, last = 0, newer = null;
    if (!mine || location.protocol === 'file:') return;
    function reloadNow() {
      var a = document.activeElement;
      if (a && (/^(INPUT|TEXTAREA|SELECT)$/.test(a.tagName) || a.isContentEditable)) { setTimeout(reloadNow, 5000); return; }
      try { var u = new URL(location.href); u.searchParams.set('v', newer); location.replace(u.toString()); } catch (e) { location.reload(); }
    }
    function check() {
      if (newer || Date.now() - last < 10 * 60000) return;
      last = Date.now();
      fetch(location.pathname + '?cc=' + Date.now(), { cache: 'no-store' }).then(function (r) { return r.ok ? r.text() : ''; }).then(function (t) {
        var m = /<meta name="cc-build" content="([0-9a-f]+)"/.exec(t);
        if (m && m[1] !== mine) { newer = m[1]; reloadNow(); }
      }).catch(function () {});
    }
    setTimeout(check, 4000); setInterval(check, 60000);
    document.addEventListener('visibilitychange', function () { if (!document.hidden) { last = 0; check(); } });
  })();
  /* Card heads (Dec 5, his Canva edit): a card's small action link ("Edit", "Update it"…) sits beside its
     title. Applied to every card in every tab as they render, so the layout carries through the app. */
  (function cardHeads() {
    var busy = false;
    function tidy() {
      busy = true;
      document.querySelectorAll('.view .card > h2, .view .card > h3').forEach(function (h) {
        if (h.parentNode.classList.contains('card-head')) return;
        var link = null;
        for (var n = h.nextElementSibling, k = 0; n && k < 3; n = n.nextElementSibling, k++) {
          if (n.matches('button.linkish, a.linkish') && n.textContent.trim().length <= 14) { link = n; break; }
        }
        if (!link) return;
        var head = el('div', 'card-head'); h.parentNode.insertBefore(head, h); head.appendChild(h); head.appendChild(link);
      });
      busy = false;
    }
    // Tape (Dec 5, his rules): pieces sit on a window's corners (centred on the corner, at 45°, ends touching
    // both edges) or straddle an edge (parallel to it). Never over text. No more than 3 pieces within half the
    // screen width of each other. Placed in one layer per tab, from the live layout, re-placed when it changes.
    var TAPE_SEL = '.view > .card, .view .budget-card, .view .seg, .wk-settings, .home-tiles .tile, .view .list';
    var SPOTS = [ // c = corner, e = edge (t r b l) with position 0..1 along it
      ['c:tl', 'c:br'], ['c:tr', 'c:bl'], ['c:tl', 'c:tr', 'e:b:.5'], ['e:l:.35', 'e:r:.65'], ['c:tl', 'e:r:.5', 'c:bl'], ['c:tr', 'e:b:.3', 'c:br']];
    function rnd(seed) { return function () { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x7fffffff; }; }
    function hash(t) { var h = 7; for (var i = 0; i < t.length; i++) h = (h * 31 + t.charCodeAt(i)) | 0; return Math.abs(h); }
    function retape(view) {
      if (!view || view.hidden) return;
      view.querySelectorAll('.tape-layer').forEach(function (l) { l.remove(); });
      var vr = view.getBoundingClientRect(), half = window.innerWidth / 2, placed = [], n = 0, words = [];
      // every line of text in the tab, so a piece is never placed over any of it
      var tw = document.createTreeWalker(view, NodeFilter.SHOW_TEXT, { acceptNode: function (t) { return t.nodeValue.trim() && !t.parentNode.closest('.tape-layer') ? 1 : 2; } });
      for (var t = tw.nextNode(); t; t = tw.nextNode()) { var rg = document.createRange(); rg.selectNodeContents(t); [].forEach.call(rg.getClientRects(), function (q) { if (q.width) words.push(q); }); }
      function onText(ax, ay) { for (var k = 0; k < words.length; k++) { var q = words[k]; if (ax + 12 > q.left && ax - 12 < q.right && ay + 12 > q.top && ay - 12 < q.bottom) return true; } return false; }
      view.querySelectorAll(TAPE_SEL).forEach(function (b) {
        if (b.closest('[hidden]') || b.parentNode.closest(TAPE_SEL)) return; // a window inside a taped window: the outer one carries the tape
        if (ro && !b.__ro) { ro.observe(b); b.__ro = 1; }
        var r = b.getBoundingClientRect(); if (r.width < 40 || r.height < 30) return;
        var key = (b.id || b.className) + ':' + n++, rr = rnd(hash(key) + 3);
        var spots = b.classList.contains('tile') ? ['e:t:.5'] : SPOTS[hash(key) % SPOTS.length];
        var layer = el('div', 'tape-layer'); layer.setAttribute('aria-hidden', 'true');
        spots.forEach(function (sp) {
          var p = sp.split(':'), x, y, ang;
          var L = r.left - vr.left, T = r.top - vr.top, W = r.width, H = r.height;
          if (p[0] === 'c') {
            x = L + (p[1][1] === 'l' ? 0 : W); y = T + (p[1][0] === 't' ? 0 : H);
            ang = (p[1] === 'tl' || p[1] === 'br') ? -45 : 45;
          } else {
            var f = +p[2] + (rr() - 0.5) * 0.2;
            if (p[1] === 't' || p[1] === 'b') { x = L + W * f; y = T + (p[1] === 't' ? 0 : H); ang = 0; }
            else { x = L + (p[1] === 'l' ? 0 : W); y = T + H * f; ang = 90; }
          }
          var ax = x + vr.left, ay = y + vr.top;
          if (onText(ax, ay)) return; // never over text
          if (placed.filter(function (q) { return Math.hypot(q[0] - ax, q[1] - ay) < half; }).length >= 2) return; // max 3 close together
          placed.push([ax, ay]);
          var i = el('i'); i.style.left = ((x - L) / W * 100).toFixed(2) + '%'; i.style.top = ((y - T) / H * 100).toFixed(2) + '%'; // relative to the window, so it moves with it
          i.style.setProperty('--r', (ang + (rr() - 0.5) * 4).toFixed(1) + 'deg');
          i.style.backgroundImage = 'url(assets/tf' + Math.floor(rr() * 6) + '.webp)';
          layer.appendChild(i);
        });
        if (layer.childNodes.length) { b.classList.add('taped'); b.appendChild(layer); }
      });
    }
    var ro = window.ResizeObserver ? new ResizeObserver(function () { retapeSoon(); }) : null;
    var tapeT = null;
    function retapeSoon() { clearTimeout(tapeT); tapeT = setTimeout(function () { document.querySelectorAll('main > .view, .view').forEach(function (v) { if (!v.hidden) retape(v); }); }, 120); }
    window.addEventListener('resize', retapeSoon);
    if (document.fonts && document.fonts.ready) document.fonts.ready.then(retapeSoon);
    function tape() { retapeSoon(); }
    var mo = new MutationObserver(function (ms) { if (busy) return; if (ms.every(function (m) { return m.target.closest && m.target.closest('.tape-layer'); })) return; tape(); tidy(); });
    function start() { var root = document.querySelector('main') || document.body; mo.observe(root, { childList: true, subtree: true, attributes: true, attributeFilter: ['hidden', 'open'] }); tape(); tidy(); }
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start); else start();
  })();
  function copyText(text, btn, label) {
    var done = function (t) { btn.textContent = t; setTimeout(function () { btn.textContent = label; }, 1600); };
    try { navigator.clipboard.writeText(text).then(function () { done('Copied'); }, function () { done('Copy was blocked'); }); } catch (e) { done('Copy was blocked'); }
  }

  /* =========================================================== lookups */
  /* Search with the song's real name: drop producer credits, video tags, emojis and leak/rip junk. */
  function fetchHelper(query) {
    return fetch(Core.HELPER + '?q=' + encodeURIComponent(query)).then(function (r) { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); });
  }
  /* Beatport and Bandcamp search come back empty for long multi-artist queries ("A, B & C - Title (feat. D)").
     When neither store found the track, search again with the first artist and the plain title, and use those
     store results (found Dec 2, 2026: Eats Everything "Moonblower", Cloonee "Pegao" were missed this way). */
  function fetchApple(query) {
    return fetch('https://itunes.apple.com/search?entity=song&limit=10&country=US&term=' + encodeURIComponent(query.replace(/\s+[-–—]\s+/, ' ')))
      .then(function (r) { return r.json(); }).then(function (j) { return Core.appleItems(j, query); }).catch(function () { return []; });
  }
  function lookupItem(item, opts) {
    opts = opts || {};
    item.found = 'pending'; if (!opts.dry) commit(item);
    var q = cleanQuery(item.q);
    var helper = fetchHelper(q).catch(function () { return null; }).then(function (data) { return withSimpleRetry(q, data); });
    var apple = opts.apple === false ? Promise.resolve([]) : fetchApple(q);
    return Promise.all([helper, apple]).then(function (res) {
      var live = opts.dry ? item : getItem(item.id);
      if (!live || live.deleted) return null;
      var vm = applyLookup(live, res[0], res[1]);
      if (vm.facts && vm.facts.album && !live.album) live.album = vm.facts.album;
      if (vm.cover && !live.cover) live.cover = vm.cover;
      live.sources = sourcesFrom(vm);
      if (!opts.dry) commit(live);
      return vm;
    });
  }
  function addOrGet(q, from, extra) {
    var it = findByQuery(q);
    if (!it) { it = { id: newId(), q: q, status: 'get', found: 'pending', from: from || 'search', added: Date.now() }; }
    if (extra) for (var k in extra) it[k] = extra[k];
    return it;
  }

  /* =========================================================== dig */
  function reveal(node) { setTimeout(function () { node.scrollIntoView({ behavior: reduced ? 'auto' : 'smooth', block: 'start' }); }, 200); }
  /* ---------- suggestions (Deezer through the helper, Apple as backup) ---------- */
  var sugCache = {};
  function fetchSuggest(q) {
    var k = q.toLowerCase();
    if (sugCache[k]) return Promise.resolve(sugCache[k]);
    var viaHelper = fetch(Core.SUGGEST + encodeURIComponent(q)).then(function (r) { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); })
      .then(function (j) { if (!j.items || !j.items.length) throw new Error('empty'); return j.items; });
    return viaHelper.catch(function () {
      return fetch('https://itunes.apple.com/search?entity=song&limit=8&country=US&term=' + encodeURIComponent(q)).then(function (r) { return r.json(); })
        .then(function (j) { return (j.results || []).map(function (t) { return { title: t.trackName, artist: t.artistName, album: t.collectionName, cover: (t.artworkUrl100 || '').replace('100x100', '200x200'), duration: Math.round((t.trackTimeMillis || 0) / 1000) }; }); });
    }).then(function (items) {
      var seen = {}, out = [];
      items.forEach(function (t) { var key = (t.artist + '|' + t.title).toLowerCase().replace(/\s*[\(\[].*?[\)\]]/g, ''); if (t.title && !seen[key]) { seen[key] = 1; out.push(t); } });
      var words = Core.crateKey(q).split(' ').filter(Boolean);
      var hits = function (t) { var hay = ' ' + Core.crateKey(t.artist + ' ' + t.title + ' ' + (t.album || '')) + ' '; return words.every(function (w) { return hay.indexOf(' ' + w + ' ') >= 0; }); };
      out = out.filter(hits).concat(out.filter(function (t) { return !hits(t); }));
      sugCache[k] = out.slice(0, 8); return sugCache[k];
    });
  }
  function cover(src, alt) {
    if (!src) return el('span', 'cover-ph');
    var img = el('img'); img.src = src; img.alt = alt || ''; img.loading = 'lazy'; img.referrerPolicy = 'no-referrer';
    img.addEventListener('error', function () { img.replaceWith(el('span', 'cover-ph')); });
    return img;
  }
  function sugButton(t, onPick) {
    var b = el('button', 'sug'); b.type = 'button'; b.setAttribute('role', 'option');
    b.appendChild(cover(t.cover, ''));
    var m = el('div', 'item-main');
    var tt = el('span', 'item-top', t.title); if (t.explicit) tt.appendChild(el('span', 'tag tag-muted', 'E'));
    m.appendChild(tt);
    m.appendChild(el('span', 'item-sub', [t.artist, t.album, t.duration ? fmtTime(t.duration) : null, t.source === 'soundcloud' ? (t.freeHint ? 'SoundCloud · free download' : 'SoundCloud') : null].filter(Boolean).join(' · ')));
    b.appendChild(m);
    b.addEventListener('mousedown', function (e) { e.preventDefault(); });
    b.addEventListener('click', function () { onPick(t); });
    return b;
  }
  function everywhereButton(q) {
    var b = el('button', 'sug sug-all'); b.type = 'button';
    var m = el('div', 'item-main');
    m.appendChild(el('span', 'item-top', 'Search every store for “' + q + '”'));
    m.appendChild(el('span', 'item-sub', 'For edits, dubs and bootlegs that aren’t on streaming services'));
    b.appendChild(m);
    b.addEventListener('mousedown', function (e) { e.preventDefault(); });
    b.addEventListener('click', function () { closeSuggest(); sug.seq++; runFind(q, { force: true }); });
    return b;
  }
  var sug = { items: [], active: -1, seq: 0, timer: null };
  function closeSuggest() { $('suggest').hidden = true; $('find-input').setAttribute('aria-expanded', 'false'); sug.active = -1; }
  function renderSuggest(items, q) {
    var box = $('suggest'); box.textContent = '';
    sug.items = items; sug.active = -1;
    if (!items.length) { box.appendChild(el('div', 'sug-hint', 'No songs match “' + q + '” yet. Keep typing, or add the artist.')); }
    items.forEach(function (t, n) { var b = sugButton(t, pickSuggestion); b.id = 'sug-' + n; box.appendChild(b); });
    box.appendChild(everywhereButton(q));
    box.hidden = false; $('find-input').setAttribute('aria-expanded', 'true');
  }
  function moveActive(d) {
    if ($('suggest').hidden || !sug.items.length) return false;
    var n = sug.items.length, x = sug.active + d;
    sug.active = x >= n ? -1 : x < -1 ? n - 1 : x;
    [].forEach.call($('suggest').querySelectorAll('.sug'), function (b, n) { b.setAttribute('aria-selected', n === sug.active ? 'true' : 'false'); if (n === sug.active) b.scrollIntoView({ block: 'nearest' }); });
    if (sug.active >= 0) $('find-input').setAttribute('aria-activedescendant', 'sug-' + sug.active); else $('find-input').removeAttribute('aria-activedescendant');
    return true;
  }
  $('find-input').addEventListener('input', function () {
    var q = this.value.trim(); clearTimeout(sug.timer);
    if (q.length < 2 || /^https?:\/\//i.test(q)) { closeSuggest(); return; }
    var seq = ++sug.seq;
    sug.timer = setTimeout(function () { fetchSuggest(q).then(function (items) { if (seq === sug.seq && document.activeElement === $('find-input')) renderSuggest(items, q); }).catch(function () {}); }, 220);
  });
  $('find-input').addEventListener('keydown', function (e) {
    if (e.key === 'ArrowDown') { if (moveActive(1)) e.preventDefault(); }
    else if (e.key === 'ArrowUp') { if (moveActive(-1)) e.preventDefault(); }
    else if (e.key === 'Escape') closeSuggest();
    else if (e.key === 'Enter' && sug.active >= 0 && !$('suggest').hidden) { e.preventDefault(); pickSuggestion(sug.items[sug.active]); }
  });
  $('find-input').addEventListener('blur', function () { setTimeout(closeSuggest, 150); });
  function pickSuggestion(t) {
    closeSuggest(); sug.seq++;
    $('find-input').value = t.artist + ' - ' + t.title;
    runFind(t.artist + ' - ' + t.title, { pick: t });
  }

  /* ---------- CD / vinyl prices: MusicBrainz -> Discogs (no key needed) ---------- */
  var mbLast = 0;
  function mb(path) {
    var wait = Math.max(0, mbLast + 1100 - Date.now()); mbLast = Date.now() + wait;
    return sleep(wait).then(function () { return fetch('https://musicbrainz.org/ws/2/' + path + (path.indexOf('?') < 0 ? '?' : '&') + 'fmt=json'); })
      .then(function (r) { if (!r.ok) throw new Error('MB ' + r.status); return r.json(); });
  }
  function mbq(s) { return '"' + String(s).replace(/["\\]/g, ' ') + '"'; }
  function findReleaseGroup(item) {
    var artist = item.artist, album = item.album;
    if (!artist) return Promise.resolve(null);
    if (album) return mb('release-group?limit=15&query=' + encodeURIComponent('releasegroup:' + mbq(album) + ' AND artist:' + mbq(artist))).then(function (j) { return Core.pickReleaseGroup(j, album, artist); });
    return mb('recording?limit=10&query=' + encodeURIComponent('recording:' + mbq(item.title) + ' AND artist:' + mbq(artist))).then(function (j) {
      var groups = [];
      (j.recordings || []).forEach(function (r) { (r.releases || []).forEach(function (rel) { var g = rel['release-group']; if (g) groups.push({ id: g.id, title: g.title, score: r.score, 'primary-type': g['primary-type'], 'secondary-types': g['secondary-types'] || [], 'first-release-date': rel.date, 'artist-credit': r['artist-credit'] }); }); });
      groups = groups.filter(function (g) { return g['primary-type'] === 'Album' || g['primary-type'] === 'EP' || g['primary-type'] === 'Single'; });
      groups.sort(function (a, b) { var rank = { Album: 0, EP: 1, Single: 2 }; return rank[a['primary-type']] - rank[b['primary-type']]; });
      return Core.pickReleaseGroup({ 'release-groups': groups }, '', artist);
    });
  }
  function fetchPhysical(item) {
    return findReleaseGroup(item).then(function (g) {
      if (!g) return { none: true, checkedAt: Date.now() };
      return mb('release-group/' + g.id + '?inc=url-rels').then(function (j) {
        var d = Core.discogsFromRels(j);
        if (!d) return { none: true, title: g.title, checkedAt: Date.now() };
        return fetch('https://api.discogs.com/' + (d.kind === 'master' ? 'masters/' : 'releases/') + d.id).then(function (r) { if (!r.ok) throw new Error('Discogs ' + r.status); return r.json(); })
          .then(function (x) { return { title: g.title, lowest: x.lowest_price != null ? x.lowest_price : null, forSale: x.num_for_sale || 0, url: x.uri || 'https://www.discogs.com/' + d.kind + '/' + d.id, master: d.kind === 'master' ? d.id : null, checkedAt: Date.now() }; });
      });
    });
  }
  function ensurePhysical(item, onDone) {
    if (item.physical && Date.now() - (item.physical.checkedAt || 0) < 7 * 864e5) return;
    fetchPhysical(item).then(function (p) {
      var live = getItem(item.id);
      var target = live && !live.deleted ? live : item;
      target.physical = p; if (live && !live.deleted) commit(live);
      onDone(target);
    }).catch(function () {});
  }

  /* ---------- every place to get it ---------- */
  function renderOptions(box, item) {
    Core.allOptions(item).forEach(function (g) {
      var wrap = el('div', 'opt-group');
      wrap.appendChild(el('h3', null, g.title));
      var list = el('div', 'list');
      g.items.forEach(function (o) {
        var row = link('item', null, o.url);
        var m = el('div', 'item-main');
        var top = el('span', 'item-top', o.name);
        if (o.match && o.match !== 'exact' && o.match !== 'same song') top.appendChild(el('span', 'tag tag-warn', o.match));
        m.appendChild(top);
        m.appendChild(el('span', 'item-sub', o.what));
        row.appendChild(m);
        row.appendChild(o.price ? el('span', 'price' + (o.free ? ' free' : ''), o.price) : el('span', 'go', o.auto ? 'Check' : 'Search ↗'));
        list.appendChild(row);
      });
      wrap.appendChild(list);
      box.appendChild(wrap);
    });
  }
  function bestCard(vm) {
    var b = el('div', 'best' + (vm.best.free ? ' free' : ''));
    b.appendChild(el('span', 'best-label', !vm.best.lossless ? 'Free download from the artist' : vm.best.free ? 'Free lossless download' : 'Cheapest lossless copy'));
    var main = el('div', 'best-main');
    main.appendChild(el('span', 'best-title', vm.best.artist + ' – ' + vm.best.title));
    main.appendChild(el('span', 'best-price', vm.best.free ? 'Free' : (vm.best.price || '')));
    b.appendChild(main);
    b.appendChild(el('span', 'best-sub', (vm.best.via ? vm.best.store + ' · ' + vm.best.via : vm.best.store) + (vm.best.quality ? ' · ' + vm.best.quality : '') + ' · ' + (vm.best.match === 'exact' ? 'exact match' : vm.best.match)));
    b.appendChild(link(null, vm.best.via && /via /.test(vm.best.via) ? 'Get the free download' : 'Open on ' + vm.best.store, vm.best.url));
    return b;
  }
  function factsLine(i) {
    var line = el('div', 'facts-line');
    [i.album, i.year, i.duration ? fmtTime(i.duration) : null, i.bpm ? i.bpm + ' BPM' : null, i.camelot ? i.camelot + ' · ' + i.keyName : null, i.label]
      .filter(Boolean).forEach(function (t) { line.appendChild(el('span', null, String(t))); });
    return line.childNodes.length ? line : null;
  }
  function renderLookup(vm, item, saved) {
    var box = $('lookup'); box.textContent = '';
    if (vm.best) box.appendChild(bestCard(vm));
    else if (item.found === 'error') box.appendChild(el('p', 'status', 'Live prices aren’t reachable right now. Every store is still listed below.'));
    else box.appendChild(el('p', 'status', vm.rows.some(function (r) { return !r.none; }) ? 'Found it, but no price came back automatically. Tap a store below to check.' : 'No downloadable lossless copy turned up automatically for “' + displayName(item) + '”. Here’s every other place to look, including CDs.'));
    var f = factsLine(item); if (f) box.appendChild(f);
    var bar = el('div', 'saved');
    function savedState() {
      bar.textContent = '';
      bar.appendChild(el('span', null, '✓ Saved to your crate'));
      var undo = el('button', 'linkish', 'Undo'); undo.type = 'button';
      undo.addEventListener('click', function () { var it = getItem(item.id); if (it) removeItem(it); unsavedState('Removed from your crate.'); });
      var open = el('button', 'linkish', 'Open crate'); open.type = 'button';
      open.addEventListener('click', function () { show('crate'); });
      bar.appendChild(undo); bar.appendChild(open);
    }
    function unsavedState(msg) {
      bar.textContent = '';
      bar.appendChild(el('span', null, msg || 'Not saved yet.'));
      var save = el('button', 'linkish', 'Save to crate anyway'); save.type = 'button';
      save.addEventListener('click', function () { item.deleted = false; item.updatedAt = Date.now(); commit(item); savedState(); });
      bar.appendChild(save);
    }
    if (saved) savedState(); else unsavedState();
    box.appendChild(bar);
    var opts = el('div'); box.appendChild(opts);
    renderOptions(opts, item);
    if (vm.unchecked.length) box.appendChild(el('p', 'status', vm.unchecked.map(Core.storeName).join(', ') + (vm.unchecked.length > 1 ? ' can’t be priced automatically, so they open as searches.' : ' can’t be priced automatically, so it opens as a search.')));
    if (!item.physical) {
      var ph = el('p', 'status loading', 'Looking up CD and vinyl prices…');
      opts.querySelector('.opt-group:nth-child(2) h3') ? opts.insertBefore(ph, opts.childNodes[1]) : opts.appendChild(ph);
      ensurePhysical(item, function (it) { if ($('lookup').contains(opts)) { opts.textContent = ''; renderOptions(opts, it); } });
    }
  }
  function renderChoices(q, items) {
    var box = $('lookup'); box.textContent = '';
    if (!items.length) {
      box.appendChild(el('p', 'status', 'No songs called “' + q + '” in the usual catalogs. Try adding the artist, like “Frank Ocean - Nights”, or search every store.'));
      var l0 = el('div', 'list'); l0.style.marginTop = '10px'; l0.appendChild(everywhereButton(q)); box.appendChild(l0);
      return;
    }
    box.appendChild(el('h3', null, 'Which one do you mean?'));
    var list = el('div', 'list'); list.style.marginTop = '10px';
    items.forEach(function (t) { list.appendChild(sugButton(t, pickSuggestion)); });
    list.appendChild(everywhereButton(q));
    box.appendChild(list);
    box.appendChild(el('p', 'hint', 'Nothing is saved until you pick one.'));
  }
  var digSeq = 0;
  function runFind(text, opts) {
    opts = opts || {};
    closeSuggest();
    var p = Core.parseInput(text);
    $('find-input').blur();
    var note = $('find-note');
    if (!p.ok) { note.textContent = p.note; note.hidden = false; return; }
    note.hidden = !p.note; note.textContent = p.note || '';
    $('dig-empty').hidden = true; $('manual').hidden = true;
    var seq = ++digSeq;
    var box = $('lookup'); box.textContent = '';
    var isLink = /^https?:\/\//i.test(String(text).trim());
    var hasArtist = /\s[-–—]\s/.test(p.query);
    if (!opts.pick && !opts.force && !isLink && !hasArtist) {
      box.appendChild(el('p', 'status loading', 'Finding songs called “' + p.query + '”…'));
      reveal(box);
      fetchSuggest(p.query).then(function (items) {
        if (seq !== digSeq) return;
        var exact = items.filter(function (t) { return Core.crateKey(t.title) === Core.crateKey(p.query) || Core.crateKey(t.artist + ' ' + t.title) === Core.crateKey(p.query); });
        renderChoices(p.query, exact.length ? exact.concat(items.filter(function (t) { return exact.indexOf(t) < 0; })) : items);
      }).catch(function () { if (seq === digSeq) renderChoices(p.query, []); });
      return;
    }
    var existing = findByQuery(p.query);
    var item = existing || { id: newId(), q: p.query, status: 'get', found: 'pending', from: 'search', added: Date.now() };
    var t = opts.pick;
    if (t) { item.artist = t.artist; item.title = t.title; item.album = t.album || item.album; item.cover = t.cover || item.cover; item.duration = t.duration || item.duration; }
    var save = !!(existing || t);
    box.appendChild(el('p', 'status loading', 'Checking Beatport, Bandcamp, SoundCloud and Apple for “' + displayName(item) + '”, and lining up every other store…'));
    reveal(box);
    if (save) commit(item);
    lookupItem(item, { apple: true, dry: !save }).then(function (vm) {
      if (!vm) return;
      var live = getItem(item.id) || item;
      live.sources = sourcesFrom(vm);
      if (vm.facts && vm.facts.album && !live.album) live.album = vm.facts.album;
      if (vm.facts && vm.facts.label) live.label = vm.facts.label;
      var keep = save || live.found === 'ok';
      if (keep) commit(live);
      if (seq === digSeq) renderLookup(vm, live, keep);
    });
  }
  $('find-form').addEventListener('submit', function (e) { e.preventDefault(); if (sug.active >= 0 && !$('suggest').hidden) pickSuggestion(sug.items[sug.active]); else runFind($('find-input').value); });
  $('find-input').addEventListener('paste', function () { setTimeout(function () { var v = $('find-input').value.trim(); if (/^https?:\/\//.test(v)) runFind(v); }, 0); });

  /* ---------- crate detail ---------- */
  var detailFor = null;
  function openDetail(i) {
    detailFor = i.id;
    var body = $('detail-body'); body.textContent = '';
    var head = el('div', 'detail-head');
    head.appendChild(cover(i.cover, ''));
    var hm = el('div');
    var h = el('h2', null, i.title || i.q); h.id = 'detail-title'; hm.appendChild(h);
    if (i.artist) hm.appendChild(el('p', 'hint', i.artist));
    head.appendChild(hm); body.appendChild(head);
    var f = factsLine(i); if (f) { f.style.marginTop = '14px'; body.appendChild(f); }
    var g = group(i);
    if (i.best && (g === 'buy' || g === 'free')) body.appendChild(el('p', 'status', (i.best.free ? 'Free' : 'Cheapest lossless: ' + (i.best.price || '')) + ' on ' + i.best.store + '.'));
    else if (g === 'none') body.appendChild(el('p', 'status', 'No downloadable lossless copy turned up automatically. Every other option is below, or search again to pick the exact song.'));
    var opts = el('div'); body.appendChild(opts);
    renderOptions(opts, i);
    if (!i.physical && i.artist) {
      opts.appendChild(el('p', 'status loading', 'Looking up CD and vinyl prices…'));
      ensurePhysical(i, function (it) { if (detailFor === it.id && !$('detail').hidden) { opts.textContent = ''; renderOptions(opts, it); } });
    }
    body.appendChild(el('h3', null, 'Wrong song? Search again'));
    var again = el('form', 'again');
    var inp = el('input'); inp.type = 'text'; inp.value = i.title ? (i.artist ? i.artist + ' - ' : '') + i.title : i.q; inp.setAttribute('aria-label', 'Search again');
    var go = el('button', 'primary', 'Search'); go.type = 'submit';
    again.appendChild(inp); again.appendChild(go);
    again.addEventListener('submit', function (e) {
      e.preventDefault();
      var q = inp.value.trim(); if (!q) return;
      if (Core.crateKey(q) !== Core.crateKey(i.q) && (!i.sources || !i.sources.length) && g !== 'got') removeItem(i);
      closeDetail(); show('dig'); $('find-input').value = q; $('find-input').focus();
      fetchSuggest(q).then(function (items) { renderChoices(q, items); $('dig-empty').hidden = true; reveal($('lookup')); });
    });
    body.appendChild(again);
    $('detail').hidden = false; document.body.style.overflow = 'hidden';
    $('detail-close').focus();
  }
  function closeDetail() { $('detail').hidden = true; detailFor = null; document.body.style.overflow = ''; }
  $('detail-close').addEventListener('click', closeDetail);
  $('detail').addEventListener('click', function (e) { if (e.target === $('detail')) closeDetail(); });
  document.addEventListener('keydown', function (e) { if (e.key === 'Escape' && !$('detail').hidden) closeDetail(); });

  function renderRecent() {
    var box = $('recent'); box.textContent = '';
    var items = liveItems().slice().sort(function (a, b) { return (b.added || 0) - (a.added || 0); }).slice(0, 5);
    if (!items.length) return;
    box.appendChild(el('h3', null, 'Recent'));
    var list = el('div', 'list'); list.style.marginTop = '10px';
    items.forEach(function (i) {
      var row = el('button', 'item'); row.type = 'button'; row.style.cssText = 'width:100%;border-radius:0;background:none;font-weight:400;text-align:left;color:inherit';
      var m = el('div', 'item-main');
      m.appendChild(el('span', 'item-top', displayName(i)));
      m.appendChild(el('span', 'item-sub', summaryLine(i)));
      row.appendChild(m);
      row.addEventListener('click', function () { openDetail(i); });
      list.appendChild(row);
    });
    box.appendChild(list);
  }
  function summaryLine(i) {
    var g = group(i);
    var bits = [];
    if (g === 'free') bits.push('Free on ' + i.best.store);
    else if (g === 'buy') bits.push((i.best.price || '') + ' on ' + i.best.store);
    else if (g === 'check') bits.push('On ' + (i.lead ? i.lead.store : 'a store') + ', check price');
    else if (g === 'none') bits.push('Not found automatically');
    else if (g === 'error') bits.push('Not checked yet');
    else if (g === 'pending') bits.push('Checking…');
    else if (g === 'got') bits.push('In your library');
    if (i.bpm) bits.push(i.bpm + ' BPM');
    if (i.camelot) bits.push(i.camelot);
    return bits.join(' · ');
  }

  /* =========================================================== batch */
  $('batch-toggle').addEventListener('click', function () {
    var open = $('batch').hidden;
    $('batch').hidden = !open; this.setAttribute('aria-expanded', String(open));
    this.textContent = open ? 'Search one track instead' : 'Paste a whole tracklist';
    if (open) { $('batch-input').focus(); $('dig-empty').hidden = true; }
  });
  function batchLines() { return Core.parseTracklist($('batch-input').value); }
  $('batch-input').addEventListener('input', function () {
    var n = batchLines().length;
    $('batch-go').disabled = !n || running;
    $('batch-go').textContent = n ? 'Look up ' + n + ' track' + (n === 1 ? '' : 's') : 'Look up tracks';
    $('batch-count').textContent = n > 199 ? 'Up to 200 at a time' : '';
  });
  var running = false;
  /* Looks up many queries two at a time; calls progress(done, total) and resolves with the crate items. */
  function runQueue(queries, from, extraFor, progress) {
    var seen = {}, keep = [];
    queries.forEach(function (q, n) { var k = Core.crateKey(q); if (!seen[k]) { seen[k] = 1; keep.push(n); } });
    var srcExtra = extraFor;
    extraFor = srcExtra ? function (n) { return srcExtra(keep[n]); } : null;
    queries = keep.map(function (n) { return queries[n]; });
    var items = queries.map(function (q, n) { var it = addOrGet(q, from, extraFor ? extraFor(n) : null); it.found = 'pending'; commit(it); return it; });
    var i = 0, done = 0;
    function next() {
      if (i >= items.length) return Promise.resolve();
      var it = items[i++];
      return lookupItem(it, {}).catch(function () {}).then(function () { done++; progress(done, items.length); return sleep(150); }).then(next);
    }
    progress(0, items.length);
    return Promise.all([next(), next()]).then(function () { return items.map(function (it) { return getItem(it.id) || it; }); });
  }
  function batchSummary(items) {
    var free = 0, buy = 0, cost = 0, none = 0, check = 0, err = 0;
    items.forEach(function (it) {
      var g = group(it);
      if (g === 'free') free++; else if (g === 'buy') { buy++; cost += it.best.priceValue || 0; } else if (g === 'none') none++; else if (g === 'check') check++; else if (g === 'error') err++;
    });
    var parts = [];
    if (buy) parts.push(buy + ' to buy, ' + money(cost) + ' total');
    if (free) parts.push(free + ' free');
    if (check) parts.push(check + ' found, price to check');
    if (none) parts.push(none + ' not found');
    if (err) parts.push(err + ' couldn’t be checked');
    return parts.join(' · ');
  }
  $('batch-go').addEventListener('click', function () {
    var lines = batchLines(); if (!lines.length || running) return;
    running = true; $('batch-go').disabled = true; $('batch-run').hidden = false;
    var t0 = Date.now();
    runQueue(lines, 'list', null, function (d, n) {
      $('batch-bar').style.width = (n ? d / n * 100 : 0) + '%';
      var left = d ? Math.round((Date.now() - t0) / d * (n - d) / 1000) : null;
      $('batch-status').textContent = 'Checked ' + d + ' of ' + n + (left && d < n ? ' · about ' + fmtTime(left) + ' left' : '');
      $('batch-status').className = 'status' + (d < n ? ' loading' : '');
    }).then(function (items) {
      running = false; $('batch-go').disabled = false;
      $('batch-status').textContent = 'Done: ' + batchSummary(items) + '. Everything is in your crate.';
      var open = el('button', 'linkish', 'Open crate'); open.type = 'button'; open.style.marginLeft = '8px';
      open.addEventListener('click', function () { show('crate'); });
      $('batch-status').appendChild(open);
    });
  });

  /* =========================================================== crate view */
  /* Crate tabs (Dec 2, 2026 redesign): To get (Upgrades first, then New tracks), Free & waiting, In library. */
  function isUpgrade(i) { return i.from === 'upgrade' || i.libraryGrade === 'low'; }
  function tabOf(i) {
    var g = group(i);
    if (i.deleted) return i.cleanedAt ? 'library' : null;
    if (g === 'got') return 'library';
    // Free (Dec 4): only songs that need him for a step (a sign-up gate, an email, a free link to check)
    if (i.needsYou || (g === 'check' && i.best && i.best.free)) return 'free';
    if (g === 'buy' || g === 'check' || (g === 'pending' && i.best)) return 'get';
    return 'waiting'; // downloading on its own, or not available yet
  }
  function inFilter(i, f) { return f === 'all' ? true : tabOf(i) === f; }
  function crateItems(tab) { return state.items.filter(function (i) { return tabOf(i) === tab; }); }
  var GENRES = [
    ['Speed Garage', /speed ?garage/],
    ['Bassline', /bassline|niche/],
    ['UK Garage', /garage|ukg|2 ?step|uk ?funky|4x4/],
    ['Drum & Bass', /drum ?(and|&|n|'n') ?bass|\bdnb\b|jungle|liquid/],
    ['Dubstep & 140', /dubstep|\b140\b|grime|uk ?bass|riddim|bass ?music/],
    ['House & Techno', /house|techno|\btech\b|disco|dance|edm|electronic|club/],
    ['Latin', /reggaeton|latin|dembow|baile|cumbia/],
    ['Hip-Hop & Rap', /hip ?hop|\brap\b|trap|drill|r&b|rnb|plugg|cloud/]
  ];
  function genreOf(i) {
    var hay = ((i.genre || '') + ' ' + (i.tags || []).join(' ')).toLowerCase();
    for (var n = 0; n < GENRES.length; n++) if (hay.trim() && GENRES[n][1].test(hay)) return GENRES[n][0];
    var t = (i.q || '').toLowerCase();
    for (var m = 0; m < 3; m++) if (GENRES[m][1].test(t)) return GENRES[m][0];
    if (i.from === 'apple music playlist') return 'UK Garage';
    if (i.bpm && i.bpm >= 128 && i.bpm <= 142) return 'UK Garage';
    return hay.trim() ? 'Other' : 'Unsorted';
  }
  var GENRE_ORDER = ['UK Garage', 'Speed Garage', 'Bassline', 'Dubstep & 140', 'Drum & Bass', 'House & Techno', 'Latin', 'Hip-Hop & Rap', 'Other', 'Unsorted'];
  function camSortKey(c) { var m = String(c || '').match(/^(\d+)([AB])$/); return m ? (+m[1]) * 2 + (m[2] === 'B' ? 1 : 0) : 999; }
  function sorted(items) {
    var s = state.sort;
    return items.slice().sort(function (a, b) {
      if (s === 'price') { var pa = group(a) === 'free' ? 0 : a.best && a.best.priceValue != null ? a.best.priceValue : 1e9, pb = group(b) === 'free' ? 0 : b.best && b.best.priceValue != null ? b.best.priceValue : 1e9; return pa - pb; }
      if (s === 'bpm') return (a.bpm || 1e9) - (b.bpm || 1e9);
      if (s === 'key') return camSortKey(a.camelot) - camSortKey(b.camelot) || (a.bpm || 0) - (b.bpm || 0);
      if (s === 'genre') return GENRE_ORDER.indexOf(genreOf(a)) - GENRE_ORDER.indexOf(genreOf(b)) || (b.added || 0) - (a.added || 0);
      return (b.added || 0) - (a.added || 0);
    });
  }
  function renderBadge() {
    var n = liveItems().filter(function (i) { var g = group(i); return g === 'buy' || g === 'free' || g === 'check' || (i.needsYou && g !== 'got'); }).length;
    var b = $('crate-badge'); b.hidden = !n; b.textContent = n > 99 ? '99+' : String(n);
    if (Home) { clearTimeout(homeTimer); homeTimer = setTimeout(Home.render, 150); }
  }
  var homeTimer = null;
  /* ---------- buying: cheapest lossless copy on a store whose cart the laptop job can fill */
  function priceNum(p) { var m = String(p == null ? '' : p).replace(/,/g, '').match(/(\d+(?:\.\d+)?)/); return m ? parseFloat(m[1]) : null; }
  function exactish(s) { return s && (s.match === 'exact' || s.match === 'same song'); }
  function buyOption(i) {
    var opts = [];
    var add = function (s) {
      if (!s || !s.url || s.free || !exactish(s)) return;
      var bp = /beatport/i.test(s.store), bc = /bandcamp/i.test(s.store);
      if (!bp && !bc) return;
      if (bc && !(officialUrl(s.url, i) || (i.best && i.best.url === s.url))) return;
      if (opts.some(function (o) { return o.url === s.url; })) return;
      var v = s.priceValue != null ? s.priceValue : priceNum(s.price);
      opts.push({ store: bp ? 'Beatport' : 'Bandcamp', url: s.url, price: v != null ? money(v) : null, priceValue: v, format: bp ? 'WAV' : 'FLAC' });
    };
    add(i.best); (i.sources || []).forEach(add);
    if (!opts.length) return null;
    // Cheaper store wins (he chose this Dec 2). Bandcamp "name your price" with no listed price counts as $1 minimum.
    opts.sort(function (a, b) { return (a.priceValue != null ? a.priceValue : 1) - (b.priceValue != null ? b.priceValue : 1); });
    return opts[0];
  }
  function lossyOnly(i) {
    return !buyOption(i) && (i.sources || []).some(function (s) { return exactish(s) && /apple|itunes/i.test(s.store); });
  }
  function haveFormat(i) {
    if (i.have) return i.have;
    var f = String(i.libraryFile || i.file || '');
    var m = f.match(/\.([a-z0-9]{2,4})$/i);
    return m ? m[1].toUpperCase() : 'a lower-quality copy';
  }
  function inCart(i) { return i.cart && /^(queued|added|paid)$/.test(i.cart.status); }
  function cartLabel(i) {
    var c = i.cart;
    if (c.status === 'queued') return 'Going in your ' + c.store + ' cart';
    if (c.status === 'added') return 'In your ' + c.store + ' cart';
    if (c.status === 'paid') return 'Bought · downloading soon';
    return '';
  }

  function trackRow(i, anchor) {
    var g = group(i), buying = !!state.buying, opt = (buying || tabOf(i) === 'get') ? buyOption(i) : null;
    var row = el('div', 'track');
    if (buying) {
      var can = !!opt && !inCart(i);
      var cb = el('input', 'big-check'); cb.type = 'checkbox'; cb.id = 'sel-' + i.id; cb.checked = can && !!state.sel[i.id]; cb.disabled = !can;
      if (cb.checked) row.classList.add('selected');
      cb.setAttribute('aria-label', 'Buy ' + displayName(i));
      cb.addEventListener('change', function () {
        if (cb.checked) state.sel[i.id] = 1; else delete state.sel[i.id];
        row.classList.toggle('selected', cb.checked); renderBuybar();
      });
      row.appendChild(cb);
    }
    var main = el('div', 'track-main');
    var title = el('button', 'track-title', displayName(i)); title.type = 'button';
    title.setAttribute('aria-label', displayName(i) + ', see every place to get it');
    title.addEventListener('click', function () { openDetail(i); });
    main.appendChild(title);
    var meta = el('div', 'track-meta');
    if (isUpgrade(i) && tabOf(i) === 'get') meta.appendChild(el('span', 'tag tag-low', i.streaming ? 'streaming only' : 'you have ' + haveFormat(i)));
    if (i.inPlaylists && i.inPlaylists.length && tabOf(i) !== 'library') { var tp = el('span', 'tag tag-warn', 'in your playlists'); tp.title = i.inPlaylists.join(', '); meta.appendChild(tp); }
    if (inCart(i)) meta.appendChild(el('span', 'tag tag-cart', cartLabel(i)));
    if (tabOf(i) === 'get') {
      if (opt) meta.appendChild(el('span', 'pill', (opt.price || 'name your price') + ' · ' + opt.store + ' ' + opt.format));
      else if (lossyOnly(i)) { meta.appendChild(el('span', 'tag tag-lossy', 'Apple only')); meta.appendChild(el('span', null, 'not lossless, buy last')); }
      else if (g === 'buy') meta.appendChild(el('span', 'pill', (i.best.price || '') + ' · ' + i.best.store));
      else if (g === 'check') meta.appendChild(el('span', 'pill', 'On ' + (i.lead ? i.lead.store : 'a store') + ' · check price'));
      else if (g === 'pending') meta.appendChild(el('span', 'loading', 'Checking…'));
    } else if (g === 'free') meta.appendChild(el('span', 'pill ok', 'Free · ' + i.best.store + ' · downloads automatically'));
    else if (g === 'check') meta.appendChild(el('span', 'pill', 'Free link to check'));
    else if (g === 'pending') meta.appendChild(el('span', 'loading', 'Checking…'));
    else if (g === 'none') meta.appendChild(el('span', null, i.inApple ? 'In your Apple Music library · no store sells a file yet · checked again automatically' : 'Not available to buy yet · checked again automatically'));
    else if (g === 'sconly') meta.appendChild(el('span', null, 'Only streams on SoundCloud · checked again monthly'));
    else if (g === 'error') meta.appendChild(el('span', null, 'Not checked yet'));
    else if (tabOf(i) === 'library') meta.appendChild(el('span', null, i.libraryFile ? 'Rekordbox Assets: ' + i.libraryFile : 'In your library'));
    if (!buying) {
      if (i.bpm) meta.appendChild(el('span', 'pill', i.bpm + ' BPM'));
      if (i.camelot) { var c = el('span', 'pill cam', i.camelot); c.title = i.keyName || ''; meta.appendChild(c); }
    }
    if (i.needsYou && tabOf(i) !== 'library') {
      meta.appendChild(el('span', 'tag tag-bad', 'needs you'));
      meta.appendChild(el('span', null, i.needsYou.step || 'One step needs you'));
    }
    if (anchor && anchor !== i) {
      if (Core.keysMix(anchor.camelot, i.camelot)) meta.appendChild(el('span', 'tag tag-good', 'key fits'));
      if (Core.bpmsMix(anchor.bpm, i.bpm)) meta.appendChild(el('span', 'tag tag-good', 'tempo fits'));
    }
    main.appendChild(meta);
    if (!buying && tabOf(i) !== 'library') {
      var acts = el('div', 'track-acts');
      if (i.needsYou && i.needsYou.url) {
        acts.appendChild(link('btn primary', 'Do this step', i.needsYou.url));
        var done = el('button', 'ghost', 'Done it'); done.type = 'button';
        done.addEventListener('click', function () { delete i.needsYou; commit(i); });
        acts.appendChild(done);
      } else {
        var url = opt ? opt.url : i.best ? i.best.url : i.lead ? i.lead.url : null;
        if (url) acts.appendChild(link('btn secondary', g === 'free' ? 'Download' : 'Open', url));
      }
      if ((i.camelot || i.bpm) && (!anchor || anchor !== i)) {
        var mix = el('button', 'ghost', 'Mixes with'); mix.type = 'button';
        mix.addEventListener('click', function () { state.mix = i.id; renderCrate(); window.scrollTo({ top: 0, behavior: reduced ? 'auto' : 'smooth' }); });
        acts.appendChild(mix);
      }
      if (g !== 'pending') {
        var re = el('button', 'ghost', 'Re-check'); re.type = 'button';
        re.addEventListener('click', function () { lookupItem(i, {}); });
        acts.appendChild(re);
      }
      var rm = el('button', 'ghost danger', 'Remove'); rm.type = 'button'; rm.setAttribute('aria-label', 'Remove ' + displayName(i));
      rm.addEventListener('click', function () { removeItem(i); });
      acts.appendChild(rm);
      main.appendChild(acts);
    }
    row.appendChild(main);
    return row;
  }

  function genreGroups(list, items, anchor, key) {
    var buckets = {};
    items.forEach(function (i) { var g = group(i) === 'sconly' ? 'SoundCloud only' : genreOf(i); (buckets[g] = buckets[g] || []).push(i); });
    GENRE_ORDER.concat(['SoundCloud only']).forEach(function (g) {
      var rows = buckets[g]; if (!rows) return;
      var okey = key + ':' + g;
      var d = el('details', 'genre'); d.open = !!state.openGenres[okey];
      var sm = el('summary'); sm.appendChild(el('span', null, g));
      var cost = 0, nb = 0, canBuy = [];
      rows.forEach(function (i) { var o = buyOption(i); if (o) { nb++; cost += o.priceValue != null ? o.priceValue : 1; if (!inCart(i)) canBuy.push(i); } });
      var picked = canBuy.filter(function (i) { return state.sel[i.id]; }).length;
      var metaTxt = state.buying ? picked + ' of ' + canBuy.length + ' picked' : rows.length + ' track' + (rows.length === 1 ? '' : 's') + (key !== 'library' && nb ? ' · ' + money(cost) : '');
      sm.appendChild(el('span', 'gmeta', metaTxt));
      if (state.buying && canBuy.length) {
        var all = picked === canBuy.length;
        var b = el('button', 'gsel', all ? 'Clear' : 'Select all'); b.type = 'button';
        b.addEventListener('click', function (e) { e.preventDefault(); e.stopPropagation(); canBuy.forEach(function (i) { if (all) delete state.sel[i.id]; else state.sel[i.id] = 1; }); state.openGenres[okey] = 1; renderCrate(); });
        sm.appendChild(b);
      }
      d.appendChild(sm);
      d.addEventListener('toggle', function () { if (d.open) state.openGenres[okey] = 1; else delete state.openGenres[okey]; });
      sorted(rows).forEach(function (i) { d.appendChild(trackRow(i, anchor)); });
      list.appendChild(d);
    });
  }
  function section(title, meta, note) {
    var h = el('div', 'sec-h'); h.appendChild(el('h3', null, title)); if (meta) h.appendChild(el('span', null, meta));
    var frag = document.createDocumentFragment(); frag.appendChild(h);
    if (note) frag.appendChild(el('p', 'sec-note', note));
    return frag;
  }
  function costOf(items) { var c = 0; items.forEach(function (i) { var o = buyOption(i); if (o) c += o.priceValue != null ? o.priceValue : 1; }); return c; }

  // Monthly budget (Dec 4): never one big bill. Free downloads come on their own; paid tracks come as a small
  // batch of the most important ones that fit this month's budget. The full total stays out of sight.
  function pickOrder(a, b) {
    var top = ((prefs().sound || {}).artists || []).map(function (x) { return String(x).toLowerCase(); });
    var sc = function (i) { var n = 0; if (isUpgrade(i)) n += 100; if (i.djList) n += 20; var a = String(i.artist || i.q || '').toLowerCase(); top.forEach(function (t) { if (t && a.indexOf(t) >= 0) n += 10; }); return n; };
    var pl = function (i) { var p = i.plays || {}; return (p.apple || 0) + (p.rb || 0); };
    var d = pl(b) - pl(a); if (d) return d;   // most played first (Apple Music + Rekordbox)
    d = sc(b) - sc(a); if (d) return d;
    var pa = (buyOption(a) || {}).priceValue, pb = (buyOption(b) || {}).priceValue;
    return (pa == null ? 99 : pa) - (pb == null ? 99 : pb);
  }
  function monthlyPicks(get, budget) {
    var month = new Date().toISOString().slice(0, 7), spent = 0;
    state.items.forEach(function (i) { if (!i.deleted && i.cart && i.cart.at && new Date(i.cart.at).toISOString().slice(0, 7) === month) spent += i.cart.priceValue || 0; });
    var left = Math.max(0, budget - spent), picks = [], cost = 0;
    get.filter(function (i) { return buyOption(i) && !inCart(i); }).sort(pickOrder).forEach(function (i) {
      var p = buyOption(i).priceValue; p = p == null ? 1.5 : p;
      if (cost + p <= left) { picks.push(i); cost += p; }
    });
    return { picks: picks, cost: cost, spent: spent, left: left };
  }
  function budgetCard(get, ups, lib, budget) {
    var box = el('div', 'card budget-card');
    var freeN = state.items.filter(function (i) { return !i.deleted && !i.kind && group(i) === 'free' && i.status !== 'got'; }).length;
    var LS = (libRec() || {}).sum || {}, hq = LS.files ? LS.files - (LS.low || 0) : lib.length;
    var head = hq + ' of your DJ tracks in high quality';
    if (!budget) {
      box.appendChild(el('h3', null, head));
      box.appendChild(el('p', 'hint', 'Set a monthly budget and Clean Crate picks the tracks that matter most each month: upgrades of songs you already play first, then your top artists. Free downloads are collected on their own.'));
    } else {
      var M = monthlyPicks(get, budget);
      box.appendChild(el('h3', null, head + (M.picks.length ? ' · ' + M.picks.length + ' more this month' : '')));
      box.appendChild(el('p', 'hint', M.picks.length ? 'This month’s picks: ' + M.picks.length + ' track' + (M.picks.length === 1 ? '' : 's') + ', ' + money(M.cost) + ' of your ' + money(budget) + (M.spent ? ' (' + money(M.spent) + ' already in carts)' : '') + '.' : M.left <= 0 ? 'This month’s budget is used. New picks on the 1st.' : 'Nothing priced fits what’s left this month (' + money(M.left) + ').'));
      if (M.picks.length) {
        var l = el('div', 'list'); M.picks.forEach(function (i) { l.appendChild(trackRow(i)); }); box.appendChild(l);
        var go = el('button', 'primary', 'Add this month’s picks to carts'); go.type = 'button';
        go.addEventListener('click', function () {
          var now = Date.now();
          M.picks.forEach(function (i) { var o = buyOption(i); i.cart = { store: o.store, url: o.url, price: o.price, priceValue: o.priceValue, format: o.format, at: now, status: 'queued' }; commit(i); });
          markSave(); renderCrate();
        });
        box.appendChild(go);
      }
    }
    if (budget && !state.items.some(function (i) { return i.plays && i.plays.apple; })) box.appendChild(el('p', 'hint', 'Picks are sorted by how often you play each song. To count your Apple Music plays too: in the Apple Music app on your computer, choose File → Library → Export Library… and save it to Downloads. Do it again whenever you like; Clean Crate reads the newest one.'));
    if (freeN) box.appendChild(el('p', 'hint', freeN + ' free download' + (freeN === 1 ? ' is' : 's are') + ' being collected on their own.'));
    var row = el('div', 'sound-row'), inp = el('input'); inp.type = 'number'; inp.min = 0; inp.step = 5; inp.placeholder = 'Monthly budget, e.g. 20'; inp.value = budget || ''; inp.setAttribute('aria-label', 'Monthly budget');
    var sv = el('button', 'ghost', budget ? 'Change budget' : 'Set budget'); sv.type = 'button';
    sv.addEventListener('click', function () { setPrefs({ budget: Math.max(0, +inp.value || 0) }); renderCrate(); });
    row.appendChild(inp); row.appendChild(sv); box.appendChild(row);
    return box;
  }

  function renderCrate() {
    renderLibraries(); renderDJ(); renderMirror(); renderBell();
    if (!state.tab) state.tab = 'get';
    if (!$('carts').hidden) { renderCarts(); renderBadge(); return; }
    var get = crateItems('get'), waiting = crateItems('waiting'), lib = crateItems('library'), freeT = crateItems('free');
    var ups = get.filter(isUpgrade), news = get.filter(function (i) { return !isUpgrade(i); });
    renderBadge();
    $('crate-sum').textContent = lib.length + ' in high quality · ' + ups.length + ' to upgrade · ' + news.length + ' new';
    $('n-get').textContent = get.length; $('n-waiting').textContent = waiting.length; $('n-library').textContent = lib.length; $('n-free').textContent = freeT.length || '';
    ['get', 'free', 'waiting', 'library'].forEach(function (t) { $('tab-' + t).setAttribute('aria-selected', String(state.tab === t)); });
    var carted = state.items.filter(function (i) { return !i.deleted && inCart(i); });
    $('cart-note').hidden = !carted.length || state.buying;
    if (carted.length) $('cart-note').textContent = '🛒 ' + carted.length + ' track' + (carted.length === 1 ? '' : 's') + ' in your carts · see carts';

    var list = $('crate-list'); list.textContent = '';
    var anchor = state.mix ? getItem(state.mix) : null;
    if (anchor && anchor.deleted) anchor = null;
    $('mixbar').hidden = !anchor;
    $('buy-start').hidden = state.buying || !!anchor || state.tab !== 'get' || !get.some(function (i) { return buyOption(i) && !inCart(i); });
    $('buy-head').hidden = !state.buying;
    $('crate-tabs').hidden = state.buying;
    var shownN = 0;
    if (anchor) {
      $('mix-label').textContent = 'Mixes with ' + displayName(anchor) + [anchor.bpm ? ' · ' + anchor.bpm + ' BPM' : '', anchor.camelot ? ' · ' + anchor.camelot : ''].join('');
      var others = liveItems().filter(function (i) {
        if (i === anchor) return false;
        var km = anchor.camelot && i.camelot ? Core.keysMix(anchor.camelot, i.camelot) : null;
        var bm = anchor.bpm && i.bpm ? Core.bpmsMix(anchor.bpm, i.bpm) : null;
        if (km === false || bm === false) return false;
        return km || bm;
      });
      others.sort(function (a, b) { return Math.abs((a.bpm || 999) - (anchor.bpm || 0)) - Math.abs((b.bpm || 999) - (anchor.bpm || 0)); });
      var box = el('div', 'list'); [anchor].concat(others).forEach(function (i) { box.appendChild(trackRow(i, anchor)); }); list.appendChild(box);
      shownN = others.length + 1;
      if (!others.length) $('mix-label').textContent += '. No other tracks in your crate fit both key and tempo yet.';
    } else if (state.tab === 'get' || state.buying) {
      var budget = +prefs().budget || 0;
      if (!state.buying) list.appendChild(budgetCard(get, ups, lib, budget));
      if (ups.length) {
        list.appendChild(section('Upgrades', budget ? String(ups.length) : ups.length + ' · ' + money(costOf(ups)), 'Tracks you already play, in low quality. Get these first.'));
        var b1 = el('div', 'list'); genreGroups(b1, ups, null, 'up'); list.appendChild(b1);
      }
      if (news.length) {
        list.appendChild(section('New tracks', budget ? String(news.length) : news.length + ' · ' + money(costOf(news))));
        var b2 = el('div', 'list'); genreGroups(b2, news, null, 'new'); list.appendChild(b2);
      }
      shownN = get.length;
    } else if (state.tab === 'free') {
      if (freeT.length) { list.appendChild(section('Free, but one step needs you', String(freeT.length), 'A sign-up gate, an email or a link to check. Clean Crate never does these for you. Everything else free downloads on its own (see Waiting).')); var bf = el('div', 'list'); genreGroups(bf, freeT, null, 'free'); list.appendChild(bf); }
      shownN = freeT.length;
    } else if (state.tab === 'waiting') {
      var auto = waiting.filter(function (i) { return group(i) === 'free'; });
      var rest = waiting.filter(function (i) { return auto.indexOf(i) < 0; });
      if (auto.length) { list.appendChild(section('Downloading on their own', String(auto.length), 'Free downloads Clean Crate is collecting and filing by genre. Nothing for you to do.')); var b3 = el('div', 'list'); genreGroups(b3, auto, null, 'free'); list.appendChild(b3); }
      if (rest.length) { list.appendChild(section('Not available yet', String(rest.length), 'Checked again automatically. When one becomes free or buyable it moves over.')); var b4 = el('div', 'list'); genreGroups(b4, rest, null, 'wait'); list.appendChild(b4); }
      shownN = waiting.length;
    } else {
      var b5 = el('div', 'list'); genreGroups(b5, lib, null, 'library'); list.appendChild(b5);
      shownN = lib.length;
    }
    var live = {}; get.forEach(function (i) { live[i.id] = 1; });
    Object.keys(state.sel).forEach(function (id) { if (!live[id]) delete state.sel[id]; });
    state.shownIds = get.map(function (i) { return i.id; });
    list.hidden = !shownN;
    $('crate-empty').hidden = !!shownN;
    $('crate-empty').textContent = !state.items.length ? 'Nothing here yet. Every track you look up on Dig lands here with its price, BPM and key.'
      : state.tab === 'library' ? 'Tracks you buy or download show up here once they’re in your Rekordbox Assets folder.' : 'Nothing here right now.';
    renderBuybar();
    renderQuick(ups, news);
    renderSync();
  }

  function renderQuick(ups, news) {
    var box = $('buy-quick'); box.textContent = '';
    if (!state.buying) return;
    var pickable = function (arr) { return arr.filter(function (i) { return buyOption(i) && !inCart(i) && !state.sel[i.id]; }); };
    var cheapest = function (arr, n) { return pickable(arr).sort(function (a, b) { var x = buyOption(a), y = buyOption(b); return (x.priceValue != null ? x.priceValue : 1) - (y.priceValue != null ? y.priceValue : 1); }).slice(0, n); };
    var add = function (label, arr) {
      if (!arr.length) return;
      var b = el('button', null, label); b.type = 'button';
      b.addEventListener('click', function () { arr.forEach(function (i) { state.sel[i.id] = 1; }); renderCrate(); });
      box.appendChild(b);
    };
    add('+ Cheapest 10 upgrades', cheapest(ups, 10));
    var ukg = pickable(ups).filter(function (i) { return /Garage|Bassline/.test(genreOf(i)); });
    add('+ All UKG upgrades (' + ukg.length + ')', ukg);
    add('+ Cheapest 10 new tracks', cheapest(news, 10));
  }
  function selectedItems() { return Object.keys(state.sel).map(getItem).filter(function (i) { return i && !i.deleted && buyOption(i) && !inCart(i); }); }
  function renderBuybar() {
    var bar = $('buybar');
    if (!state.buying) { bar.hidden = true; return; }
    var sel = selectedItems(), cost = 0, per = {};
    sel.forEach(function (i) { var o = buyOption(i); cost += o.priceValue != null ? o.priceValue : 1; per[o.store] = (per[o.store] || 0) + 1; });
    bar.hidden = false;
    $('buy-count').textContent = sel.length ? sel.length + ' selected · ' + money(cost) : 'Pick the tracks to buy';
    $('buybar-total').textContent = sel.length + ' selected · ' + money(cost);
    $('buybar-split').textContent = Object.keys(per).map(function (k) { return k + ' ' + per[k]; }).join(' · ') || 'Tick tracks below';
    $('buybar-go').disabled = !sel.length;
  }
  function setBuying(on) { state.buying = on; if (!on) state.sel = {}; state.mix = null; renderCrate(); if (on) window.scrollTo({ top: 0, behavior: reduced ? 'auto' : 'smooth' }); }
  $('buy-start').addEventListener('click', function () { setBuying(true); });
  $('buy-cancel').addEventListener('click', function () { setBuying(false); });
  $('buybar-go').addEventListener('click', function () {
    var sel = selectedItems(); if (!sel.length) return;
    var now = Date.now();
    sel.forEach(function (i) { var o = buyOption(i); i.cart = { store: o.store, url: o.url, price: o.price, priceValue: o.priceValue, format: o.format, at: now, status: 'queued' }; commit(i); });
    state.buying = false; state.sel = {};
    renderCrate(); openCarts(sel.length);
  });
  $('crate-tabs').addEventListener('click', function (e) {
    var b = e.target.closest('button[data-tab]'); if (!b) return;
    state.tab = b.getAttribute('data-tab'); state.mix = null; renderCrate();
  });
  $('crate-gear').addEventListener('click', function () {
    var open = $('crate-settings').hidden; $('crate-settings').hidden = !open; this.setAttribute('aria-expanded', String(open));
  });
  $('cart-note').addEventListener('click', function () { openCarts(); });

  /* ---------- carts screen */
  var CART_URL = { Beatport: 'https://www.beatport.com/cart' };
  function openCarts(justAdded) {
    $('carts').hidden = false;
    ['crate-tabs', 'cart-note', 'buy-start', 'buy-head', 'crate-list', 'crate-empty', 'mixbar', 'buybar'].forEach(function (id) { $(id).hidden = true; });
    renderCarts(justAdded);
    window.scrollTo({ top: 0, behavior: reduced ? 'auto' : 'smooth' });
  }
  function closeCarts() { $('carts').hidden = true; $('crate-list').hidden = false; renderCrate(); }
  $('carts-close').addEventListener('click', closeCarts);
  function renderCarts(justAdded) {
    var body = $('carts-body'); body.textContent = '';
    var carted = state.items.filter(function (i) { return !i.deleted && i.cart && /^(queued|added|paid|failed)$/.test(i.cart.status); });
    if (justAdded) body.appendChild(el('p', 'done-line', '✓ ' + justAdded + ' track' + (justAdded === 1 ? '' : 's') + ' going into your carts'));
    if (!carted.length) { body.appendChild(el('p', 'hint', 'Nothing in your carts right now. Tap Buy tracks on the To get tab to pick some.')); return; }
    var p = el('p', 'hint', 'Your laptop adds them to the carts in your own Chrome (it checks every evening at 5:36, or ask Claude to run it now). Then pay on each store. Once you’ve bought them, they’re downloaded in lossless, filed by genre, the old copies are replaced, and they move to In library.');
    body.appendChild(p);
    ['Beatport', 'Bandcamp'].forEach(function (store) {
      var rows = carted.filter(function (i) { return i.cart.store === store && i.cart.status !== 'failed'; });
      if (!rows.length) return;
      var card = el('div', 'store-card');
      var h = el('div', 'store-h'); h.appendChild(el('div', 'store-logo ' + (store === 'Beatport' ? 'bp' : 'bc'), store === 'Beatport' ? 'BP' : 'bc'));
      var cost = 0; rows.forEach(function (i) { cost += i.cart.priceValue != null ? i.cart.priceValue : 1; });
      var q = rows.filter(function (i) { return i.cart.status === 'queued'; }).length, a = rows.filter(function (i) { return i.cart.status === 'added'; }).length, pd = rows.filter(function (i) { return i.cart.status === 'paid'; }).length;
      var t = el('div'); t.appendChild(el('b', null, store));
      t.appendChild(el('span', null, rows.length + ' track' + (rows.length === 1 ? '' : 's') + ' · about ' + money(cost) + (q ? ' · ' + q + ' waiting for your laptop' : '') + (a ? ' · ' + a + ' in cart' : '') + (pd ? ' · ' + pd + ' bought' : '')));
      h.appendChild(t); card.appendChild(h);
      var ul = el('ul', 'store-tracks'); rows.forEach(function (i) { ul.appendChild(el('li', null, displayName(i) + (i.cart.price ? ' · ' + i.cart.price : ''))); }); card.appendChild(ul);
      var acts = el('div', 'store-acts');
      var cartUrl = CART_URL[store] || (rows.filter(function (i) { return i.cart.cartUrl; })[0] || rows[0]).cart.cartUrl || rows[rows.length - 1].cart.url;
      if (a) acts.appendChild(link('btn primary', 'Open ' + store + ' cart ↗', cartUrl));
      var unpaid = rows.filter(function (i) { return i.cart.status === 'added'; });
      if (unpaid.length) {
        var paid = el('button', 'btn secondary', 'I’ve paid for these'); paid.type = 'button';
        paid.addEventListener('click', function () { unpaid.forEach(function (i) { i.cart.status = 'paid'; i.cart.paidAt = Date.now(); commit(i); }); renderCarts(); });
        acts.appendChild(paid);
      }
      var waiting = rows.filter(function (i) { return i.cart.status === 'queued' || i.cart.status === 'added'; });
      if (waiting.length) {
        var cancel = el('button', 'ghost', 'Take these off the list'); cancel.type = 'button';
        cancel.addEventListener('click', function () { waiting.forEach(function (i) { delete i.cart; commit(i); }); renderCarts(); renderBadge(); });
        acts.appendChild(cancel);
      }
      card.appendChild(acts);
      body.appendChild(card);
    });
    var failed = carted.filter(function (i) { return i.cart.status === 'failed'; });
    if (failed.length) {
      var card2 = el('div', 'store-card');
      var h2 = el('div', 'store-h'); h2.appendChild(el('div', 'store-logo warn', '!'));
      var t2 = el('div'); t2.appendChild(el('b', null, 'Couldn’t add')); t2.appendChild(el('span', null, failed.length + ' track' + (failed.length === 1 ? '' : 's') + ' · open them to buy by hand'));
      h2.appendChild(t2); card2.appendChild(h2);
      failed.forEach(function (i) {
        var r = el('div', 'store-acts');
        r.appendChild(link('btn secondary', displayName(i) + ' ↗', i.cart.url));
        var x = el('button', 'ghost', 'Dismiss'); x.type = 'button';
        x.addEventListener('click', function () { delete i.cart; commit(i); renderCarts(); });
        r.appendChild(x);
        if (i.cart.note) card2.appendChild(el('p', 'hint', displayName(i) + ': ' + i.cart.note));
        card2.appendChild(r);
      });
      body.appendChild(card2);
    }
  }

  $('sort').addEventListener('change', function () { state.sort = this.value; renderCrate(); });
  $('mix-clear').addEventListener('click', function () { state.mix = null; renderCrate(); });
  $('copy-list').addEventListener('click', function () {
    var lines = sorted(crateItems(state.tab || 'get')).map(function (i) {
      var g = group(i);
      return (g === 'got' || i.deleted ? '[x] ' : '[ ] ') + displayName(i) + (summaryLine(i) ? '  (' + summaryLine(i) + ')' : '');
    });
    copyText(lines.join('\n'), $('copy-list'), 'Copy list');
  });
  $('recheck-all').addEventListener('click', function () {
    var btn = this, todo = liveItems().filter(function (i) { return group(i) !== 'got'; }).map(function (i) { return i.q; });
    if (!todo.length) return;
    btn.disabled = true;
    runQueue(todo, null, null, function (d, n) { btn.textContent = 'Checking ' + d + ' of ' + n + '…'; })
      .then(function () { btn.disabled = false; btn.textContent = 'Re-check prices'; });
  });

  /* =========================================================== check: reading files */
  var AUDIO = /\.(wav|wave|aif|aiff|aifc|flac|mp3|m4a|aac|alac|ogg|oga|opus|mp4)$/i;
  function decode(buf, rate) {
    var Ctx = window.OfflineAudioContext || window.webkitOfflineAudioContext;
    if (!Ctx) return Promise.reject(new Error('This browser cannot decode audio.'));
    var ctx; try { ctx = new Ctx(2, 2, rate); } catch (e) { ctx = new Ctx(2, 2, 44100); }
    return new Promise(function (res, rej) { var p = ctx.decodeAudioData(buf, res, rej); if (p && p.catch) p.catch(rej); });
  }
  function readSlice(file, a, b) { return file.slice(a, b).arrayBuffer(); }

  /* Uncompressed files: read a few seconds from 14 places rather than the whole file. */
  async function pcmSource(file, full) {
    var head = await readSlice(file, 0, Math.min(file.size, 2 * 1024 * 1024));
    var info = Core.parseWav(head) || Core.parseAiff(head);
    if (!info) return null;
    var frames = Math.min(info.declaredFrames || info.frames, Math.floor((file.size - info.offset) / info.blockAlign));
    if (full && file.size < 450 * 1024 * 1024) {
      var whole = await file.arrayBuffer();
      var info2 = Core.parseWav(whole) || Core.parseAiff(whole);
      return { info: info2, sr: info2.sampleRate, total: info2.frames, getFrame: Core.pcmReader(whole, info2), duration: info2.frames / info2.sampleRate };
    }
    var n = 14, per = Math.min(Math.round(info.sampleRate * 2.5), Math.floor(frames / n));
    if (per < 4096) {
      var all = await file.arrayBuffer(); var i3 = Core.parseWav(all) || Core.parseAiff(all);
      return { info: i3, sr: i3.sampleRate, total: i3.frames, getFrame: Core.pcmReader(all, i3), duration: i3.frames / i3.sampleRate };
    }
    var bytes = per * info.blockAlign, joined = new Uint8Array(bytes * n);
    for (var k = 0; k < n; k++) {
      var startFrame = Math.floor((frames - per) * (0.06 + 0.88 * k / (n - 1)));
      var off = info.offset + startFrame * info.blockAlign;
      joined.set(new Uint8Array(await readSlice(file, off, off + bytes)), k * bytes);
    }
    var pinfo = Object.assign({}, info, { offset: 0, frames: per * n });
    return { info: info, sr: info.sampleRate, total: per * n, getFrame: Core.pcmReader(joined.buffer, pinfo), duration: frames / info.sampleRate };
  }

  /* Compressed files: decode the browser way; for big MP3s decode an 8 MB stretch from the middle. */
  async function decodedSource(file, full) {
    var head = await readSlice(file, 0, Math.min(file.size, 512 * 1024));
    var info = Core.sniff(head, file.name);
    var mp3 = info.container === 'MP3' ? Core.mp3Info(head, file.size) : null;
    var tags = Core.id3Tags(head);
    var native = (mp3 && mp3.sampleRate) || info.sampleRate || 44100;
    var rate = Math.min(native, 48000);
    var audio = null, partial = false;
    if (info.container === 'MP3' && file.size > 12 * 1024 * 1024 && !full) {
      var a = Math.floor(file.size * 0.3);
      try { audio = await decode(await readSlice(file, a, a + 8 * 1024 * 1024), rate); partial = true; } catch (e) { audio = null; }
    }
    if (!audio) {
      if (file.size > 160 * 1024 * 1024) throw new Error('This file is too large to check in the browser.');
      try { audio = await decode(await file.arrayBuffer(), rate); }
      catch (e) { throw new Error('This browser couldn’t read this file.'); }
    }
    var chans = []; for (var c = 0; c < audio.numberOfChannels; c++) chans.push(audio.getChannelData(c));
    var duration = partial && mp3 && mp3.kbps ? file.size * 8 / (mp3.kbps * 1000) : audio.length / audio.sampleRate;
    return {
      info: info, mp3: mp3, tags: tags, sr: audio.sampleRate, native: native, total: audio.length, duration: duration,
      getFrame: function (start, N) {
        var out = new Float32Array(N);
        for (var ch = 0; ch < chans.length; ch++) { var d = chans[ch]; for (var i = 0; i < N; i++) out[i] += (d[start + i] || 0) / chans.length; }
        return out;
      }
    };
  }
  function shrink(db, bins) {
    var out = new Float32Array(bins), per = db.length / bins;
    for (var i = 0; i < bins; i++) { var a = Math.floor(i * per), b = Math.max(a + 1, Math.floor((i + 1) * per)), s = 0; for (var k = a; k < b; k++) s += db[k]; out[i] = s / (b - a); }
    return out;
  }
  async function analyzeFile(file, full) {
    var src = AUDIO.test(file.name) && /\.(wav|wave|aif|aiff|aifc)$/i.test(file.name) ? await pcmSource(file, full) : null;
    if (!src) src = await decodedSource(file, full);
    var sr = src.sr, N = sr > 50000 ? 16384 : 8192;
    if (src.total < N * 6) throw new Error('Too short to judge.');
    var spec = Core.averageSpectrum(src.getFrame, src.total, N, full ? 48 : 36);
    if (spec.used < 4) throw new Error('Too quiet to judge.');
    var wall = Core.detectWall(spec.db, sr);
    var info = src.info;
    var gr = Core.grade(info, wall, src.native || info.sampleRate || sr, src.mp3);
    var res = {
      name: file.name, path: file.webkitRelativePath || file.relPath || file.name, size: file.size,
      grade: gr.grade, label: gr.label, why: gr.why,
      container: info.container, bits: info.bits || null, float: !!info.float, sr: src.native || info.sampleRate || sr,
      kbps: src.mp3 ? src.mp3.kbps : null, vbr: src.mp3 ? src.mp3.vbr : false,
      cutoff: wall ? wall.freq : null, duration: src.duration,
      db: shrink(spec.db, 1024), dbSr: sr, query: Core.queryFromFile(file.name, src.tags), limited: sr < (src.native || sr)
    };
    if (full) {
      try { res.tempo = Core.tempo(src.getFrame, src.total, sr); } catch (e) {}
      try { res.key = Core.key(src.getFrame, src.total, sr); } catch (e) {}
    }
    return res;
  }

  /* =========================================================== check: running and showing */
  var check = { files: [], filter: null, open: null, busy: false };
  async function collectEntries(items) {
    var files = [];
    async function walk(entry, path) {
      if (!entry) return;
      if (entry.isFile) {
        await new Promise(function (res) { entry.file(function (f) { try { f.relPath = path + f.name; } catch (e) {} files.push(f); res(); }, function () { res(); }); });
      } else if (entry.isDirectory) {
        var reader = entry.createReader(), batch;
        do {
          batch = await new Promise(function (res) { reader.readEntries(res, function () { res([]); }); });
          for (var i = 0; i < batch.length; i++) await walk(batch[i], path + entry.name + '/');
        } while (batch.length);
      }
    }
    for (var i = 0; i < items.length; i++) {
      var en = items[i].webkitGetAsEntry ? items[i].webkitGetAsEntry() : null;
      if (en) await walk(en, ''); else { var f = items[i].getAsFile && items[i].getAsFile(); if (f) files.push(f); }
    }
    return files;
  }
  async function runCheck(fileList) {
    var files = Array.prototype.slice.call(fileList || []).filter(function (f) { return AUDIO.test(f.name) && f.size > 0 && !/^\._/.test(f.name) && !Core.isBadFolder(f.webkitRelativePath || f.relPath || ''); });
    var skipped = (fileList.length || 0) - files.length;
    if (!files.length) { $('check-run').hidden = false; $('check-status').textContent = 'No audio files found there.'; $('check-bar').style.width = '0'; return; }
    if (check.busy) return;
    check.busy = true;
    var full = files.length <= 5;
    files.sort(function (a, b) { return (a.webkitRelativePath || a.relPath || a.name).localeCompare(b.webkitRelativePath || b.relPath || b.name); });
    check.files = []; check.filter = null; check.open = full && files.length === 1 ? 0 : null;
    $('check-run').hidden = false; $('check-results').hidden = false;
    var t0 = Date.now(), lastDraw = 0;
    for (var i = 0; i < files.length; i++) {
      var res;
      try { res = await analyzeFile(files[i], full); }
      catch (e) { res = { name: files[i].name, path: files[i].webkitRelativePath || files[i].relPath || files[i].name, size: files[i].size, grade: 'none', label: 'Not checked', why: (e && e.message) || 'Couldn’t read this file.' }; }
      check.files.push(res);
      var left = Math.round((Date.now() - t0) / (i + 1) * (files.length - i - 1) / 1000);
      $('check-bar').style.width = ((i + 1) / files.length * 100) + '%';
      $('check-status').textContent = 'Checked ' + (i + 1) + ' of ' + files.length + (i + 1 < files.length && i > 1 ? ' · about ' + fmtTime(left) + ' left' : '') + (skipped > 0 ? ' · ' + skipped + ' non-audio file' + (skipped === 1 ? '' : 's') + ' skipped' : '');
      $('check-status').className = 'status' + (i + 1 < files.length ? ' loading' : '');
      if (Date.now() - lastDraw > 700 || i === files.length - 1) { renderCheck(); lastDraw = Date.now(); }
      await sleep(0);
    }
    check.busy = false;
    renderCheck();
  }
  var GRADES = [['good', 'Club ready'], ['fine', 'Good enough'], ['low', 'Low quality']];
  function fileFacts(f) {
    var bits = [f.container];
    if (f.kbps) bits.push((f.vbr ? '~' : '') + f.kbps + ' kbps');
    if (f.bits) bits.push(f.bits + '-bit' + (f.float ? ' float' : ''));
    if (f.sr) bits.push(f.sr / 1000 + ' kHz');
    if (f.duration) bits.push(fmtTime(f.duration));
    if (f.grade !== 'none') bits.push(f.cutoff ? 'stops at ' + Core.khz(f.cutoff) : 'full range');
    return bits.filter(Boolean).join(' · ');
  }
  function renderCheck() {
    var files = check.files;
    var counts = { good: 0, fine: 0, low: 0, none: 0 };
    files.forEach(function (f) { counts[f.grade]++; });
    var g = $('grades'); g.textContent = '';
    GRADES.forEach(function (gr) {
      var b = el('button', 'grade-tile ' + gr[0]); b.type = 'button';
      b.setAttribute('aria-pressed', String(check.filter === gr[0]));
      b.appendChild(el('b', null, String(counts[gr[0]]))); b.appendChild(el('span', null, gr[1]));
      b.addEventListener('click', function () { check.filter = check.filter === gr[0] ? null : gr[0]; renderCheck(); });
      g.appendChild(b);
    });
    $('grade-help').textContent = check.filter === 'good' ? 'Full-bandwidth lossless files. Safe on any system and for sampling.'
      : check.filter === 'fine' ? 'High-bitrate MP3 or AAC. Most people can’t hear the difference on a club system, but heavy EQ, pitching or sampling can bring out artifacts.'
      : check.filter === 'low' ? 'Missing high frequencies or low bitrate. These are the ones to replace before playing out.'
      : 'Tap a group to filter, and tap a file to see what’s missing.' + (counts.none ? ' ' + counts.none + ' file' + (counts.none === 1 ? '' : 's') + ' couldn’t be checked.' : '');
    var acts = $('check-actions'); acts.textContent = '';
    var lows = files.filter(function (f) { return f.grade === 'low'; });
    if (lows.length && !check.busy) {
      var up = el('button', 'primary', 'Find better copies of ' + lows.length + ' low-quality file' + (lows.length === 1 ? '' : 's')); up.type = 'button';
      up.addEventListener('click', function () { upgrade(lows, up); });
      acts.appendChild(up);
      var lowsLeft = lows.filter(function (f) { return !f.moved; });
      if (lowsLeft.length) {
        var mv = el('button', 'ghost', 'Move ' + lowsLeft.length + ' low-quality file' + (lowsLeft.length === 1 ? '' : 's') + ' to a BADQUALITY folder'); mv.type = 'button';
        mv.addEventListener('click', function () { moveSetup(lowsLeft); });
        acts.appendChild(mv);
      }
      var cp = el('button', 'ghost', 'Copy list of low-quality files'); cp.type = 'button';
      cp.addEventListener('click', function () { copyText(lows.map(function (f) { return f.path + '  (' + f.why.split('.')[0] + ')'; }).join('\n'), cp, 'Copy list of low-quality files'); });
      acts.appendChild(cp);
    }
    var list = $('file-list'); list.textContent = '';
    var order = { low: 0, none: 1, fine: 2, good: 3 };
    var shown = files.map(function (f, i) { return { f: f, i: i }; })
      .filter(function (x) { return !check.filter || x.f.grade === check.filter; })
      .sort(function (a, b) { return order[a.f.grade] - order[b.f.grade] || a.i - b.i; });
    var cap = 400;
    shown.slice(0, cap).forEach(function (x) { list.appendChild(fileRow(x.f, x.i)); });
    if (shown.length > cap) list.appendChild(el('p', 'status', 'Showing ' + cap + ' of ' + shown.length + '. Filter by group to see the rest.')).style.padding = '14px 16px';
    list.hidden = !shown.length;
  }
  /* ---------- move low-quality files (Chrome / Edge on a computer) ---------- */
  function movePanel() { var p = $('move-panel'); p.textContent = ''; p.hidden = false; return p; }
  function closeMove() { $('move-panel').hidden = true; $('move-panel').textContent = ''; }
  function moveButtons(p, items) {
    var row = el('div', 'row');
    items.forEach(function (b) { row.appendChild(b); });
    p.appendChild(row);
  }
  function mkBtn(cls, text, fn) { var b = el('button', cls, text); b.type = 'button'; b.addEventListener('click', fn); return b; }
  function topFolder(files) { var t = (files[0] && files[0].path || '').split('/'); return t.length > 1 ? t[0] : ''; }
  function moveSetup(lows) {
    var p = movePanel();
    p.appendChild(el('h3', null, 'Move ' + lows.length + ' low-quality file' + (lows.length === 1 ? '' : 's')));
    if (!window.showDirectoryPicker) {
      p.appendChild(el('p', 'status', 'Moving files needs Chrome or Edge on a computer. Safari and phones don’t let web pages change your folders. Open Clean Crate in Chrome or Edge, check the folder there, then use this button.'));
      moveButtons(p, [mkBtn('ghost', 'Close', closeMove)]);
      p.scrollIntoView({ behavior: reduced ? 'auto' : 'smooth', block: 'start' });
      return;
    }
    var top = topFolder(lows);
    var steps = el('ol', 'move-steps');
    steps.appendChild(el('li', null, 'Choose the folder you just checked' + (top ? ' (“' + top + '”)' : '') + '. Your browser will ask to let Clean Crate edit it.'));
    steps.appendChild(el('li', null, 'Choose where the new “' + (top || 'folder') + C_BAD + '” folder goes. Usually the folder that holds “' + (top || 'your assets folder') + '”.'));
    steps.appendChild(el('li', null, 'Check the preview, then confirm. Each file is copied, checked, and only then removed from the original folder.'));
    p.appendChild(steps);
    p.appendChild(el('p', 'hint', 'Tracks in Rekordbox, Serato or Traktor will show as missing after this until you relocate them. Clean Crate gives you a list of every move to help.'));
    moveButtons(p, [mkBtn('primary', 'Choose “' + (top || 'the') + '” folder', function () { pickSource(lows, top); }), mkBtn('ghost', 'Cancel', closeMove)]);
    p.scrollIntoView({ behavior: reduced ? 'auto' : 'smooth', block: 'start' });
  }
  var C_BAD = ' BADQUALITY';
  async function pickSource(lows, top) {
    var src;
    try { src = await window.showDirectoryPicker({ id: 'cc-assets', mode: 'readwrite' }); } catch (e) { return; }
    if (top && src.name !== top) {
      try { src = await src.getDirectoryHandle(top); }
      catch (e) { return moveError('That folder is “' + src.name + '”, but the files you checked are in “' + top + '”. Choose “' + top + '” itself.', lows); }
    }
    var p = movePanel();
    p.appendChild(el('p', 'status loading', 'Finding the ' + lows.length + ' files in “' + src.name + '”…'));
    var plan = [], missing = [];
    for (var i = 0; i < lows.length; i++) {
      var f = lows[i], pl = Core.badPlan(f.path, src.name);
      try {
        var dir = src;
        for (var d = 0; d < pl.srcDirs.length; d++) dir = await dir.getDirectoryHandle(pl.srcDirs[d]);
        var fh = await dir.getFileHandle(pl.name);
        var file = await fh.getFile();
        if (file.size !== f.size) { missing.push({ f: f, why: 'changed since it was checked' }); continue; }
        plan.push({ f: f, pl: pl, dir: dir, fh: fh, size: file.size });
      } catch (e) { missing.push({ f: f, why: 'not found' }); }
    }
    p = movePanel();
    p.appendChild(el('h3', null, 'Now choose where the BADQUALITY folder goes'));
    p.appendChild(el('p', 'hint', 'Pick the folder that holds “' + src.name + '” to put “' + src.name + C_BAD + '” right next to it.' + (missing.length ? ' ' + missing.length + ' file' + (missing.length === 1 ? ' was' : 's were') + ' skipped (' + missing.slice(0, 3).map(function (m) { return m.f.name + ': ' + m.why; }).join('; ') + (missing.length > 3 ? '…' : '') + ').' : '')));
    if (!plan.length) return moveError('None of the files could be found in that folder.', lows);
    moveButtons(p, [mkBtn('primary', 'Choose where it goes', function () { pickDest(src, plan, missing, lows); }), mkBtn('ghost', 'Cancel', closeMove)]);
  }
  function moveError(msg, lows) {
    var p = movePanel();
    p.appendChild(el('p', 'note-warn status', msg));
    moveButtons(p, [mkBtn('primary', 'Try again', function () { moveSetup(lows); }), mkBtn('ghost', 'Cancel', closeMove)]);
  }
  async function pickDest(src, plan, missing, lows) {
    var dst;
    try { dst = await window.showDirectoryPicker({ id: 'cc-bad', mode: 'readwrite', startIn: src }); } catch (e) { return; }
    try { if (await dst.isSameEntry(src)) return moveError('That’s the same folder. Choose the folder that holds “' + src.name + '”, so the BADQUALITY folder sits next to it instead of inside it.', lows); } catch (e) {}
    try { if ((await src.resolve(dst)) !== null) return moveError('That folder is inside “' + src.name + '”. Choose the folder that holds “' + src.name + '” instead.', lows); } catch (e) {}
    var p = movePanel();
    p.appendChild(el('h3', null, 'Ready to move ' + plan.length + ' file' + (plan.length === 1 ? '' : 's')));
    p.appendChild(el('p', 'hint', 'From “' + src.name + '” into “' + dst.name + '/' + src.name + C_BAD + '”. Nothing is overwritten: if a file with the same name is already there, that one is skipped.'));
    var map = el('div', 'move-map');
    plan.slice(0, 300).forEach(function (x) {
      var row = el('div');
      row.appendChild(el('div', null, x.f.path));
      row.appendChild(el('span', 'to', '→ ' + dst.name + '/' + x.pl.display));
      row.style.borderTop = 'none'; map.appendChild(row);
    });
    if (plan.length > 300) map.appendChild(el('div', 'to', '…and ' + (plan.length - 300) + ' more'));
    p.appendChild(map);
    moveButtons(p, [mkBtn('btn-danger', 'Move ' + plan.length + ' file' + (plan.length === 1 ? '' : 's'), function () { doMove(src, dst, plan, missing); }), mkBtn('ghost', 'Cancel', closeMove)]);
  }
  async function getDirPath(root, names) { var d = root; for (var i = 0; i < names.length; i++) d = await d.getDirectoryHandle(names[i], { create: true }); return d; }
  async function exists(dir, name) { try { await dir.getFileHandle(name); return true; } catch (e) { return false; } }
  async function doMove(src, dst, plan, missing) {
    var p = movePanel();
    p.appendChild(el('h3', null, 'Moving…'));
    var bar = el('div', 'progress'); var fill = el('span'); bar.appendChild(fill); p.appendChild(bar);
    var st = el('p', 'status loading', ''); p.appendChild(st);
    window.addEventListener('beforeunload', warnLeave);
    var log = [['status', 'from', 'to', 'note']], moved = 0, skipped = [];
    missing.forEach(function (m) { log.push(['skipped', m.f.path, '', m.why]); });
    for (var i = 0; i < plan.length; i++) {
      var x = plan[i], to = dst.name + '/' + x.pl.display;
      st.textContent = 'Moving ' + (i + 1) + ' of ' + plan.length + ': ' + x.pl.name;
      try {
        var target = await getDirPath(dst, [x.pl.top].concat(x.pl.dstDirs));
        if (await exists(target, x.pl.name)) throw new Error('a file with that name is already there');
        var done = false;
        if (typeof x.fh.move === 'function') { try { await x.fh.move(target); done = await exists(target, x.pl.name) && !(await exists(x.dir, x.pl.name)); } catch (e) { done = false; } }
        if (!done) {
          var file = await x.fh.getFile();
          var nh = await target.getFileHandle(x.pl.name, { create: true });
          var w = await nh.createWritable();
          await file.stream().pipeTo(w);
          var copy = await nh.getFile();
          if (copy.size !== x.size) { try { await target.removeEntry(x.pl.name); } catch (e) {} throw new Error('the copy didn’t match, so the original was left in place'); }
          await x.dir.removeEntry(x.pl.name);
        }
        moved++; x.f.moved = to;
        log.push(['moved', src.name + '/' + x.pl.srcDirs.concat([x.pl.name]).join('/'), to, '']);
      } catch (e) {
        skipped.push(x.pl.name + ': ' + (e && e.message || 'couldn’t move'));
        log.push(['skipped', x.f.path, to, String(e && e.message || e)]);
      }
      fill.style.width = ((i + 1) / plan.length * 100) + '%';
    }
    window.removeEventListener('beforeunload', warnLeave);
    var csv = log.map(function (r) { return r.map(function (v) { return '"' + String(v).replace(/"/g, '""') + '"'; }).join(','); }).join('\r\n');
    p = movePanel();
    p.appendChild(el('h3', null, 'Moved ' + moved + ' file' + (moved === 1 ? '' : 's') + ' into “' + src.name + C_BAD + '”'));
    if (skipped.length) p.appendChild(el('p', 'note-warn status', skipped.length + ' skipped: ' + skipped.slice(0, 4).join('; ') + (skipped.length > 4 ? '…' : '')));
    p.appendChild(el('p', 'hint', 'Save the move list. It shows where every file went, which helps when relocating tracks in Rekordbox.'));
    var dl = mkBtn('primary', 'Save the move list (CSV)', function () {
      var blob = new Blob(['﻿' + csv], { type: 'text/csv' });
      var a2 = document.createElement('a'); a2.href = URL.createObjectURL(blob); a2.download = 'clean-crate-moves-' + new Date().toISOString().slice(0, 10) + '.csv';
      document.body.appendChild(a2); a2.click(); setTimeout(function () { URL.revokeObjectURL(a2.href); a2.remove(); }, 1000);
    });
    moveButtons(p, [dl, mkBtn('ghost', 'Done', closeMove)]);
    renderCheck();
  }
  function warnLeave(e) { e.preventDefault(); e.returnValue = ''; }

  function fileRow(f, idx) {
    var wrap = el('div', 'file');
    var b = el('button'); b.type = 'button'; b.setAttribute('aria-expanded', String(check.open === idx));
    b.appendChild(el('span', 'dot ' + f.grade));
    var m = el('span', 'item-main');
    m.appendChild(el('span', 'item-top', f.path));
    m.appendChild(el('span', 'item-sub', f.moved ? 'Moved to ' + f.moved : f.grade === 'none' ? f.why : fileFacts(f)));
    b.appendChild(m);
    b.appendChild(el('span', 'tag ' + (f.grade === 'good' ? 'tag-good' : f.grade === 'fine' ? 'tag-warn' : f.grade === 'low' ? 'tag-bad' : 'tag-muted'), f.label));
    b.addEventListener('click', function () { check.open = check.open === idx ? null : idx; renderCheck(); });
    wrap.appendChild(b);
    if (check.open === idx && f.db) {
      var d = el('div', 'file-detail');
      d.appendChild(el('p', null, f.why));
      var cv = el('canvas', 'spec'); cv.setAttribute('role', 'img');
      cv.setAttribute('aria-label', 'Frequency content of ' + f.name + (f.cutoff ? ', stopping at ' + Core.khz(f.cutoff) : ', reaching the top of the range'));
      d.appendChild(cv);
      var lg = el('div', 'legend-row');
      var item = function (cls, text) { var s = el('span'); s.appendChild(el('i', cls)); s.appendChild(document.createTextNode(text)); lg.appendChild(s); };
      item('', 'This file');
      if (f.cutoff) { item('gap', 'Missing range'); item('ref', 'A full-quality copy (estimate)'); }
      d.appendChild(lg);
      if (f.tempo || f.key) d.appendChild(djBlock(f));
      if (f.grade === 'low' || f.grade === 'fine') {
        var bt = el('button', 'secondary', 'Find a better copy'); bt.type = 'button';
        bt.addEventListener('click', function () { upgrade([f], bt); });
        d.appendChild(bt);
      }
      wrap.appendChild(d);
      plot(cv, f.db, f.dbSr, { wall: f.cutoff ? { freq: f.cutoff } : null, compare: true });
    }
    return wrap;
  }
  function djBlock(f) {
    var dj = el('div', 'dj');
    var b1 = el('div', 'dj-item'); b1.appendChild(el('span', 'dj-label', 'Tempo'));
    b1.appendChild(el('span', 'dj-value', f.tempo ? f.tempo.bpm + ' BPM' : 'No steady beat'));
    if (f.tempo && f.tempo.alt) b1.appendChild(el('span', 'dj-alt', 'or ' + f.tempo.alt + (f.tempo.alt < f.tempo.bpm ? ' half-time' : ' double-time')));
    var b2 = el('div', 'dj-item'); b2.appendChild(el('span', 'dj-label', 'Key'));
    b2.appendChild(el('span', 'dj-value', f.key ? f.key.name : 'Not clear'));
    if (f.key) {
      var line = el('div', 'track-meta');
      line.appendChild(el('span', 'pill cam', f.key.camelot));
      line.appendChild(el('span', null, f.key.short + ' · ' + f.key.sigText));
      b2.appendChild(line);
      b2.appendChild(staff(f.key.sig, f.key.name + ', ' + f.key.sigText));
      if (f.key.margin < 0.05) b2.appendChild(el('span', 'dj-alt', 'Close call with ' + f.key.alt.name + ' (' + f.key.alt.camelot + ')'));
    }
    dj.appendChild(b1); dj.appendChild(b2);
    return dj;
  }
  function upgrade(files, btn) {
    var label = btn.textContent;
    btn.disabled = true;
    runQueue(files.map(function (f) { return f.query; }), 'upgrade', function (n) { return { file: files[n].name, from: 'upgrade' }; }, function (d, n) { btn.textContent = 'Looking up ' + d + ' of ' + n + '…'; })
      .then(function (items) {
        btn.disabled = false; btn.textContent = label;
        state.tab = 'get';
        var s = $('check-status'); s.className = 'status';
        s.textContent = 'Added to your crate: ' + batchSummary(items) + '. ';
        var open = el('button', 'linkish', 'Open crate'); open.type = 'button';
        open.addEventListener('click', function () { show('crate'); });
        s.appendChild(open);
      });
  }
  var drop = $('drop');
  $('folder-input').addEventListener('change', function () { runCheck(this.files); this.value = ''; });
  $('file-input').addEventListener('change', function () { runCheck(this.files); this.value = ''; });
  ['dragenter', 'dragover'].forEach(function (t) { drop.addEventListener(t, function (e) { e.preventDefault(); drop.classList.add('over'); }); });
  ['dragleave', 'drop'].forEach(function (t) { drop.addEventListener(t, function (e) { e.preventDefault(); drop.classList.remove('over'); }); });
  drop.addEventListener('drop', function (e) {
    var dt = e.dataTransfer; if (!dt) return;
    if (dt.items && dt.items.length && dt.items[0].webkitGetAsEntry) collectEntries([].slice.call(dt.items)).then(runCheck);
    else runCheck(dt.files);
  });
  window.addEventListener('dragover', function (e) { e.preventDefault(); });
  window.addEventListener('drop', function (e) { e.preventDefault(); });
  $('check-clear').addEventListener('click', function () { closeMove(); check.files = []; check.open = null; $('check-results').hidden = true; $('check-run').hidden = true; });
  if (IOS || !('webkitdirectory' in document.createElement('input'))) { $('folder-label').hidden = true; $('drop').querySelector('strong').textContent = 'Choose files to check'; }
  else $('drop-hint').textContent = 'Point it at a whole folder of your DJ drive, or drop files here. WAV, AIFF, FLAC, MP3 and M4A.';

  /* =========================================================== start */
  async function initStore() {
    state.items = loadLocal();
    saveLocal(); renderBadge(); renderRecent();
    if (!$('view-crate').hidden) renderCrate();
    var hashKey = (location.hash.match(/^#sync-([A-Za-z0-9_-]{24,64})$/) || [])[1];
    var claudeApi = window.claude && typeof window.claude.use === 'function';
    if (claudeApi) {
      setDot('Connecting…');
      var db = null, user = null, uid = null;
      try { var got = await Promise.all([window.claude.use('db'), window.claude.use('user')]); db = got[0]; user = got[1]; } catch (e) {}
      try { uid = user ? await user.id() : null; } catch (e) {}
      if (db && uid) {
        var col; try { col = db.doc('data/users/' + uid + '/crate').collection('tracks'); } catch (e) { col = null; }
        if (col) {
          var live = false, timer = setTimeout(function () { setDot('Saved here; Claude sync not reached yet'); }, 10000);
          col.onSnapshot(function (snap) {
            var cloud = snap.docs.map(function (d) { return Object.assign({ id: d.id }, d.data()); }).filter(function (d) { return d.q; });
            if (!snap.metadata.fromCache && !live) {
              live = true; clearTimeout(timer); remote = { mode: 'claude', col: col }; setDot('Synced', 'ok');
              var have = {}; cloud.forEach(function (c) { have[c.id] = 1; });
              state.items.filter(function (l) { return !l.deleted && !have[l.id]; }).forEach(function (l) { col.doc(l.id).set(JSON.parse(JSON.stringify(l))).catch(function () {}); });
            }
            if (live) { state.items = Core.mergeCrates(state.items.filter(function (l) { return !l.deleted; }), cloud); saveLocal(); renderBadge(); renderRecent(); if (!$('view-crate').hidden) renderCrate(); renderSync(); }
          }, function () { clearTimeout(timer); setDot('This device'); });
          renderSync();
          return;
        }
      }
      setDot('This device');
    }
    if (hashKey) { startKv(hashKey); try { history.replaceState(null, '', '#crate'); } catch (e) {} show('crate', false); return; }
    var saved = lsGet(LS_SYNC);
    if (saved) startKv(saved); else renderSync();
  }
  /* =========================================================== crate items added by the helper (likes, playlists) */
  var queuedBusy = false;
  function processQueued() {
    if (queuedBusy) return;
    var month = 30 * 864e5;
    var list = liveItems().filter(function (i) { return i.found === 'queued' || (i.scOnly && i.found === 'none' && i.status !== 'got' && Date.now() - (i.checkedAt || 0) > month); });
    if (!list.length) return;
    queuedBusy = true;
    var n = 0;
    (function next() {
      if (n >= list.length) { queuedBusy = false; return; }
      var it = list[n++];
      lookupItem(it, {}).catch(function () {}).then(function () { return sleep(400); }).then(next);
    })();
  }

  /* =========================================================== weekly dig */
  var Weekly = (function () {
    var W = { dig: null, building: null, filter: 'todo', open: null, loaded: false, busy: false, cfg: null, status: null };
    function api(path, opts) {
      if (remote.mode !== 'kv' || !remote.key) return Promise.reject(new Error('nosync'));
      return fetch(Core.HELPER + path + (path.indexOf('?') < 0 ? '?' : '&') + 'key=' + encodeURIComponent(remote.key), Object.assign({ cache: 'no-store' }, opts || {}))
        .then(function (r) { return r.json().then(function (j) { if (!r.ok) { var e = new Error(j.error || ('HTTP ' + r.status)); e.status = r.status; throw e; } return j; }); });
    }
    function tidy(s) { return String(s || '').replace(/(\s*[*•~|])+\s*$/, '').replace(/\s{2,}/g, ' ').trim(); }
    function verdictOf(t) { return W.dig && W.dig.verdicts ? W.dig.verdicts[t.id] || null : null; }
    function weekLabel(w) { try { return new Date(w + 'T12:00:00Z').toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' }); } catch (e) { return w; } }
    function ago(iso) { if (!iso) return 'never'; var m = Math.round((Date.now() - Date.parse(iso)) / 60000); return m < 2 ? 'just now' : m < 90 ? m + ' min ago' : Math.round(m / 60) + ' h ago'; }

    function load() {
      return Promise.all([api('dig'), api('auto')]).then(function (res) {
        W.dig = res[0].dig; W.building = res[0].building; W.cfg = res[1].config; W.status = res[1].status; W.loaded = true; W.err = null;
        render(); fillSettings();
      }).catch(function (e) { W.loaded = true; W.err = e; render(); });
    }
    // the settings (SoundCloud profile, watched playlists) are needed on Home too: load them at start (Dec 4)
    setTimeout(function () { api('auto').then(function (j) { if (!W.cfg) { W.cfg = j.config; W.status = W.status || j.status; } }).catch(function () {}); }, 1200);
    function fillSettings() {
      var c = W.cfg || {};
      if (document.activeElement !== $('wk-sc')) $('wk-sc').value = c.soundcloud || '';
      if (document.activeElement !== $('wk-apple')) $('wk-apple').value = (c.apple || []).join('\n');
      if (document.activeElement !== $('wk-scpl')) $('wk-scpl').value = (c.scPlaylists || []).join('\n');
      $('wk-sclikes').checked = c.scLikes !== false;
      if (document.activeElement !== $('wk-seeds')) $('wk-seeds').value = (c.seeds && c.seeds.length ? c.seeds : ['Oppidan', 'MPH', 'efan']).join(', ');
      var s = W.status || {}, bits = [];
      if (c.soundcloud && c.scLikes !== false) bits.push('SoundCloud likes checked ' + ago(s.likesAt) + (s.likesAdded ? ', ' + s.likesAdded + ' added so far' : ''));
      if (c.apple && c.apple.length) bits.push('Apple Music playlists checked ' + ago(s.appleAt) + (s.appleAdded ? ', ' + s.appleAdded + ' added so far' : ''));
      if (c.scPlaylists && c.scPlaylists.length) bits.push('SoundCloud playlists checked ' + ago(s.scPlAt) + (s.scPlAdded ? ', ' + s.scPlAdded + ' added so far' : ''));
      if (s.lastError) bits.push('Last problem: ' + s.lastError);
      $('wk-health').textContent = bits.join('. ') + (bits.length ? '.' : '');
      if (!W.cfg) $('wk-settings').open = true;
    }
    function counts() {
      var c = { todo: 0, keep: 0, skip: 0, all: 0 };
      (W.dig && W.dig.tracks || []).forEach(function (t) { var v = verdictOf(t); c.all++; if (v === 'keep') c.keep++; else if (v === 'skip') c.skip++; else c.todo++; });
      return c;
    }
    function renderBadgeW() {
      var b = $('wk-badge'), c = counts();
      b.hidden = !c.todo; b.textContent = String(c.todo);
    }
    function render() {
      renderBadgeW();
      var list = $('wk-list'), empty = $('wk-empty');
      list.textContent = ''; $('wk-filters').textContent = '';
      $('wk-build').hidden = remote.mode !== 'kv';
      if (remote.mode !== 'kv') {
        $('wk-sub').textContent = remote.mode === 'claude' ? 'The weekly dig lives on tadeuszvs.github.io/clean-crate. Open it there with crate sync on.' : 'Turn on crate sync in the Crate tab first. The weekly dig and the automatic likes need it.';
        list.hidden = true; empty.hidden = true; $('wk-goal').hidden = true; $('wk-settings').hidden = true; return;
      }
      $('wk-settings').hidden = false;
      if (!W.loaded) { $('wk-sub').textContent = 'Loading…'; return; }
      if (W.err && W.err.status !== 409) { $('wk-sub').textContent = 'Could not reach the helper (' + W.err.message + '). Pull down to try again.'; return; }
      var d = W.dig;
      if (!d || !d.tracks || !d.tracks.length) {
        $('wk-sub').textContent = W.building ? 'Building this week’s dig: ' + W.building.found + ' candidates so far.' : !W.cfg ? 'Add your SoundCloud link below and save. Your first dig is built Saturday night.' : 'No dig yet. It is built Saturday night and ready Sunday morning, or tap “Build a fresh dig now”.';
        list.hidden = true; empty.hidden = true; $('wk-goal').hidden = true; return;
      }
      var c = counts();
      var nCar = d.tracks.filter(function (t) { return t.carried; }).length;
      $('wk-sub').textContent = 'Week of ' + weekLabel(d.week) + ' · ' + (d.tracks.length - nCar) + ' new picks from ' + (d.pool || d.tracks.length) + ' candidates' + (nCar ? ' + ' + nCar + ' still to judge from earlier digs' : '');
      $('wk-goal').hidden = false;
      $('wk-bar').style.width = Math.min(100, c.keep / 4 * 100) + '%';
      $('wk-goal-text').textContent = c.keep + ' kept · goal 3–4 · ' + c.todo + (c.todo === 1 ? ' track' : ' tracks') + ' left to judge';
      [['todo', 'To review'], ['keep', 'Kept'], ['skip', 'Skipped'], ['all', 'All']].forEach(function (f) {
        var b = el('button', 'chip'); b.type = 'button'; b.setAttribute('aria-pressed', W.filter === f[0] ? 'true' : 'false');
        b.appendChild(document.createTextNode(f[1] + ' ')); b.appendChild(el('span', 'n', String(c[f[0]])));
        b.addEventListener('click', function () { W.filter = f[0]; render(); });
        $('wk-filters').appendChild(b);
      });
      var shown = d.tracks.filter(function (t) { var v = verdictOf(t); return W.filter === 'all' || (W.filter === 'todo' ? !v : v === W.filter); });
      list.hidden = !shown.length; empty.hidden = !!shown.length;
      empty.textContent = W.filter === 'todo' ? 'All done for this week. Your keepers are in the crate, and the next dig lands Sunday.' : 'Nothing here.';
      shown.forEach(function (t) { list.appendChild(card(t)); });
    }
    function card(t) {
      var v = verdictOf(t);
      var box = el('div', 'wk-card' + (W.open === t.id ? ' now' : ''));
      var row = el('div', 'wk-row');
      row.appendChild(cover(t.art, ''));
      var m = el('div', 'item-main');
      m.appendChild(el('span', 'item-top', (t.artist ? t.artist + ' – ' : '') + tidy(t.title)));
      var meta = el('div', 'track-meta');
      if (t.bpm) meta.appendChild(el('span', 'pill', t.bpm + ' BPM'));
      if (t.key) meta.appendChild(el('span', null, t.key));
      if (t.free) meta.appendChild(el('span', 'pill ok', 'Free download'));
      if (t.price) meta.appendChild(el('span', 'pill', t.price));
      meta.appendChild(el('span', null, t.src === 'bp' ? 'Beatport' : t.src === 'bc' ? 'Bandcamp' : 'SoundCloud'));
      if (t.pick === 'wildcard') meta.appendChild(el('span', 'tag tag-muted', 'wildcard'));
      if (t.carried) meta.appendChild(el('span', 'tag tag-muted', 'from an earlier dig'));
      if (v) meta.appendChild(el('span', 'wk-verdict ' + v, v === 'keep' ? 'Kept' : 'Skipped'));
      m.appendChild(meta);
      var why = (t.via || []).slice(0, 3).join(' · ');
      if (why) m.appendChild(el('span', 'wk-why', why.charAt(0).toUpperCase() + why.slice(1)));
      var av = el('span', 'wk-avail'); av.id = 'av-' + t.id.replace(/[^a-z0-9]/gi, '_');
      av.textContent = availText(t); m.appendChild(av); queueAvail(t);
      row.appendChild(m);
      box.appendChild(row);
      if (W.open === t.id) box.appendChild(player(t));
      var acts = el('div', 'wk-acts');
      var play = el('button', 'secondary', W.open === t.id ? 'Close' : 'Listen'); play.type = 'button';
      play.addEventListener('click', function () { W.open = W.open === t.id ? null : t.id; render(); });
      acts.appendChild(play);
      var keep = el('button', 'wk-keep', v === 'keep' ? 'Kept ✓' : 'Keep'); keep.type = 'button';
      keep.addEventListener('click', function () { decide(t, v === 'keep' ? null : 'keep'); });
      var skip = el('button', 'wk-skip', v === 'skip' ? 'Skipped' : 'Skip'); skip.type = 'button';
      skip.addEventListener('click', function () { decide(t, v === 'skip' ? null : 'skip'); });
      acts.appendChild(keep); acts.appendChild(skip);
      box.appendChild(acts);
      return box;
    }
    /* Where each dig track can be bought or downloaded: every store the helper checks, plus Apple. */
    var AV_KEY = 'clean-crate-dig-avail', avail = {};
    try { avail = JSON.parse(localStorage.getItem(AV_KEY) || '{}'); } catch (e) { avail = {}; }
    var avQueue = [], avBusy = false;
    function availText(t) {
      var a = avail[t.id] && avail[t.id].list;
      if (!a) return 'Checking every store…';
      if (!a.length) return 'Not in any store yet: SoundCloud stream only';
      return 'Get it: ' + a.map(function (x) { return x.store + (x.free ? ' (free)' : x.price ? ' ' + x.price : '') + (x.lossy ? ' (lossy)' : ''); }).join(' · ');
    }
    function queueAvail(t) {
      var a = avail[t.id];
      if ((a && Date.now() - (a.at || 0) < 7 * 864e5) || avQueue.some(function (x) { return x.id === t.id; })) return;
      avQueue.push(t); if (!avBusy) nextAvail();
    }
    function nextAvail() {
      var t = avQueue.shift(); if (!t) { avBusy = false; return; }
      avBusy = true;
      var q = cleanQuery((t.artist ? t.artist + ' - ' : '') + tidy(t.title));
      Promise.all([fetchHelper(q).catch(function () { return null; }), fetchApple(q)]).then(function (res) {
        var vm = Core.viewModel(res[0], res[1]), seen = {}, out = [];
        vm.rows.forEach(function (r) {
          if (r.none || !r.url || !(r.match === 'exact' || r.match === 'same song')) return;
          var store = r.sc ? 'SoundCloud' : r.store;
          if (r.sc && !r.free) return;
          if (seen[store]) return; seen[store] = 1;
          out.push({ store: store, price: r.price || null, free: !!r.free, lossy: !r.lossless && !r.sc, url: r.url });
        });
        if (t.free && !seen.SoundCloud) out.unshift({ store: 'SoundCloud', free: true });
        avail[t.id] = { at: Date.now(), list: out };
        try { var keep = {}; Object.keys(avail).slice(-300).forEach(function (k) { keep[k] = avail[k]; }); avail = keep; localStorage.setItem(AV_KEY, JSON.stringify(avail)); } catch (e) {}
        var node = document.getElementById('av-' + t.id.replace(/[^a-z0-9]/gi, '_')); if (node) node.textContent = availText(t);
      }).then(function () { setTimeout(nextAvail, 300); });
    }
    var scApi = null;
    function loadScApi() {
      if (scApi) return scApi;
      scApi = new Promise(function (res, rej) { var s = document.createElement('script'); s.src = 'https://w.soundcloud.com/player/api.js'; s.onload = function () { res(window.SC); }; s.onerror = rej; document.head.appendChild(s); });
      return scApi;
    }
    function player(t) {
      var wrap = el('div', 'wk-player');
      if (t.src === 'bp' && t.preview) {
        var a = el('audio'); a.controls = true; a.autoplay = true; a.preload = 'auto'; a.src = t.preview; wrap.appendChild(a);
        wrap.appendChild(el('p', 'hint', 'Beatport plays a 2-minute preview.'));
        return wrap;
      }
      if (t.src === 'bc' && t.bcid) {
        var bf = document.createElement('iframe'); bf.title = 'Player for ' + t.title; bf.allow = 'autoplay';
        bf.src = 'https://bandcamp.com/EmbeddedPlayer/track=' + t.bcid + '/size=large/bgcol=ffffff/linkcol=3a38e8/tracklist=false/artwork=small/transparent=true/';
        bf.style.height = '120px'; wrap.appendChild(bf);
        return wrap;
      }
      var f = document.createElement('iframe');
      f.allow = 'autoplay'; f.title = 'Player for ' + t.title;
      f.src = 'https://w.soundcloud.com/player/?url=' + encodeURIComponent(t.url) + '&auto_play=true&hide_related=true&show_comments=false&show_reposts=false&show_teaser=false&visual=false&color=%233a38e8';
      wrap.appendChild(f);
      var r = el('div', 'row'); r.style.marginTop = '8px';
      [['Jump to the drop', 0.33], ['+30 s', 30]].forEach(function (x) {
        var b = el('button', 'ghost', x[0]); b.type = 'button';
        b.addEventListener('click', function () {
          loadScApi().then(function (SC) {
            var w = SC.Widget(f);
            if (x[1] < 1) w.getDuration(function (ms) { w.seekTo(ms * x[1]); w.play(); });
            else w.getPosition(function (ms) { w.seekTo(ms + 30000); w.play(); });
          }).catch(function () {});
        });
        r.appendChild(b);
      });
      r.appendChild(link('ghost', 'Open in SoundCloud', t.url));
      wrap.appendChild(r);
      return wrap;
    }
    function decide(t, verdict) {
      var prev = verdictOf(t);
      W.dig.verdicts = W.dig.verdicts || {};
      if (verdict) W.dig.verdicts[t.id] = verdict; else delete W.dig.verdicts[t.id];
      var q = (t.artist ? t.artist + ' - ' : '') + tidy(t.title);
      if (verdict === 'keep') {
        var it = addOrGet(q, 'weekly dig', { artist: t.artist || null, title: tidy(t.title), cover: t.art || null, soundcloud: t.src === 'sc' ? t.url : null, bandcamp: t.src === 'bc' ? t.url : null, bpm: t.bpm || null, digId: t.id });
        // Also save it where it lives: a SoundCloud like for SoundCloud picks, his Apple Music library for the rest (the laptop job does this).
        if (!it.pushedAt) { it.pushTo = t.src === 'sc' ? 'soundcloud' : 'apple'; it.pushUrl = t.url || null; it.updatedAt = Date.now(); }
        commit(it); lookupItem(it, {}).catch(function () {});
      } else if (prev === 'keep') {
        var ex = liveItems().filter(function (i) { return i.digId === t.id && i.status !== 'got'; })[0];
        if (ex) { if (!ex.pushedAt) delete ex.pushTo; removeItem(ex); }
      }
      if (verdict && W.open === t.id) {
        var todo = W.dig.tracks.filter(function (x) { return !verdictOf(x); });
        W.open = todo.length ? todo[0].id : null;
      }
      render();
      api('dig/feedback', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: t.id, verdict: verdict }) })
        .catch(function () { setDot('Could not save that choice', 'bad'); });
    }
    function build() {
      if (W.busy) return;
      if (W.dig && W.dig.tracks && W.dig.tracks.length && counts().todo && !confirm('Build a fresh dig? Tracks you have not judged yet stay in the list.')) return;
      W.busy = true; $('wk-build').disabled = true;
      var rounds = 0;
      (function step() {
        $('wk-build-status').textContent = rounds ? 'Still digging… (' + rounds + ')' : 'Digging through SoundCloud, Beatport and Bandcamp…';
        api('dig/run', { method: 'POST' }).then(function (j) {
          rounds++;
          if (j.done || rounds > 8) { $('wk-build-status').textContent = j.done ? 'Done.' : 'Taking a while. It will finish on its own within the hour.'; W.busy = false; $('wk-build').disabled = false; W.filter = 'todo'; load(); return; }
          step();
        }).catch(function (e) { $('wk-build-status').textContent = e.status === 409 ? 'Save your settings first.' : 'Something went wrong: ' + e.message; W.busy = false; $('wk-build').disabled = false; });
      })();
    }
    $('wk-build').addEventListener('click', build);
    $('wk-save').addEventListener('click', function () {
      var body = {
        soundcloud: $('wk-sc').value.trim(),
        apple: $('wk-apple').value.split(/\s+/).filter(function (s) { return /^https:\/\/music\.apple\.com\//.test(s); }),
        scLikes: $('wk-sclikes').checked,
        scPlaylists: $('wk-scpl').value.split(/\s+/).filter(function (s) { return /^https:\/\/(m\.|on\.)?soundcloud\.com\/[^\/\s]+\/sets\//.test(s); }),
        seeds: $('wk-seeds').value.split(',').map(function (s) { return s.trim(); }).filter(Boolean)
      };
      if (body.soundcloud && !/^https:\/\/(m\.|on\.)?soundcloud\.com\/[^\/\s]+/.test(body.soundcloud)) { $('wk-save-status').textContent = 'That doesn’t look like a SoundCloud profile link.'; return; }
      $('wk-save-status').textContent = 'Saving…';
      api('auto', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
        .then(function (j) { W.cfg = j.config; $('wk-save-status').textContent = 'Saved. Likes are checked every hour.'; fillSettings(); if (!W.dig) render(); })
        .catch(function (e) { $('wk-save-status').textContent = 'Could not save: ' + e.message; });
    });
    return {
      show: function () { render(); load(); },
      refresh: function () { if (!$('view-weekly').hidden || !W.loaded) load(); },
      render: render,
      counts: counts,
      cfg: function () { return W.cfg; }
    };
  })();
  /* =========================================================== library index, keys */
  // The companion's read of his DJ folder (kind 'library', id __library): tracks with grade, BPM, key,
  // play counts and whether Rekordbox has them, plus a summary and what he has been playing.
  function libRec() { var m = null; state.items.forEach(function (i) { if (i.id === '__library') m = i; }); return m; }
  function libTracks() { var L = libRec(); return (L && L.tracks) || []; }
  function libSeen() { var L = libRec(); var t = L && Date.parse(L.seen); return t || 0; }
  function computerConnected() { return libSeen() > Date.now() - 3 * 864e5; }
  function libName(t) { return (t.a ? t.a + ' - ' : '') + t.t; }
  var CAM_MAJ = [8, 3, 10, 5, 12, 7, 2, 9, 4, 11, 6, 1], CAM_MIN = [5, 12, 7, 2, 9, 4, 11, 6, 1, 8, 3, 10];
  var PC = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };
  // Camelot from whatever the DJ software or the tags wrote: "8A", "Am", "F#m", "Bbmaj", "A minor", Open Key "1m".
  function camelot(k) {
    if (!k) return null;
    var s = String(k).trim().replace(/♯/g, '#').replace(/♭/g, 'b'), m;
    if ((m = s.match(/^(\d{1,2})\s*([ABab])$/)) && +m[1] >= 1 && +m[1] <= 12) return { n: +m[1], l: m[2].toUpperCase() };
    if ((m = s.match(/^(\d{1,2})\s*([dm])$/)) && +m[1] >= 1 && +m[1] <= 12) return { n: (+m[1] + 6) % 12 + 1, l: m[2] === 'm' ? 'A' : 'B' };
    if (!(m = s.match(/^([A-Ga-g])\s*(#|b)?\s*(m|min|minor|maj|major|M)?$/))) return null;
    var pc = (PC[m[1].toUpperCase()] + (m[2] === '#' ? 1 : m[2] === 'b' ? 11 : 0)) % 12;
    var minor = !!m[3] && m[3] !== 'M' && /^m(in(or)?)?$/i.test(m[3]) && !/^maj/i.test(m[3]);
    return minor ? { n: CAM_MIN[pc], l: 'A' } : { n: CAM_MAJ[pc], l: 'B' };
  }
  function camStr(c) { return c ? c.n + c.l : ''; }
  // 0 = same key, 1 = next door on the wheel, 2 = a two-step energy lift, 4 = clashes, 1.5 = unknown.
  function keyCost(a, b) {
    if (!a || !b) return 1.5;
    if (a.n === b.n && a.l === b.l) return 0;
    var d = Math.min((a.n - b.n + 12) % 12, (b.n - a.n + 12) % 12);
    if (a.l === b.l && d === 1) return 1;
    if (a.n === b.n) return 1;
    if (a.l === b.l && d === 2) return 2;
    return 4;
  }
  function bpmGap(a, b) {
    if (!a || !b) return 3;
    return Math.min(Math.abs(a - b), Math.abs(a * 2 - b), Math.abs(a - b * 2));
  }
  function linkClass(a, b) {
    var k = keyCost(camelot(a.k), camelot(b.k)), g = bpmGap(a.b, b.b);
    return k <= 1 && g <= 3 ? 'ok' : k <= 2 && g <= 6 ? 'meh' : 'bad';
  }

  /* =========================================================== health score */
  var DJ_NAMES = { rekordbox: 'Rekordbox', serato: 'Serato DJ', traktor: 'Traktor', engine: 'Engine DJ', virtualdj: 'VirtualDJ', djay: 'djay', none: 'your DJ software' };
  function goMirror() { show('crate'); $('crate-settings').hidden = false; $('crate-gear').setAttribute('aria-expanded', 'true'); $('mirror-card').open = true; $('mirror-card').scrollIntoView({ behavior: 'smooth', block: 'start' }); }
  function goUpgrades() { show('crate'); state.tab = 'get'; state.mix = null; renderCrate(); }
  function rbSteps(L) {
    var dir = (L && L.sum && L.sum.files) ? 'your DJ folder → _Clean Crate → rekordbox.xml' : '_Clean Crate\\rekordbox.xml in your DJ folder';
    return ['One time: Rekordbox → Preferences → Advanced → Database → rekordbox xml → Imported Library: pick ' + dir + '. Then View → Layout → tick rekordbox xml.',
      'Each time the bell says tracks are ready: in the rekordbox xml section, right-click Clean Crate → Import Playlist. Rekordbox imports and analyzes them.'];
  }
  function health() {
    var L = libRec(); if (!L || !L.sum || !L.sum.files) return null;
    var S = L.sum, files = S.files, P = prefs(), dj = P.dj || 'rekordbox', parts = [];
    parts.push({ key: 'quality', label: 'Sound quality', sub: 'files that hold up on a big system', w: 35, v: 1 - S.low / files,
      detail: S.low ? S.low + ' of ' + files + ' files are low quality. They stay in “To get as upgrades” until a better copy turns up.' : 'Every file holds up on a big system.',
      fix: S.low ? { act: 'See the upgrades', go: goUpgrades } : null });
    var m = mirrorRec();
    if (m && m.counts) {
      var pend = mirrorPending(m), tot = (m.assets || files) + pend;
      parts.push({ key: 'match', label: 'In sync', sub: 'your libraries match your DJ folders', w: 25, v: 1 - pend / Math.max(1, tot),
        detail: pend ? pend + ' song' + (pend === 1 ? '' : 's') + ' differ between your music libraries and your DJ folder.' : 'Your Apple Music library, SoundCloud likes and DJ folder line up.',
        fix: pend ? { act: 'Review them', go: goMirror } : null });
    }
    if (dj === 'rekordbox' && S.rekordbox) {
      var miss = files - S.inRekordbox;
      parts.push({ key: 'dj', label: 'In Rekordbox', sub: 'imported and analyzed', w: 20, v: S.inRekordbox / files,
        detail: miss ? miss + ' track' + (miss === 1 ? '' : 's') + ' in your folders aren’t in Rekordbox yet.' : 'Everything in your folders is in Rekordbox.',
        fix: miss ? { act: 'How to bring them in', steps: rbSteps(L) } : null });
    }
    var vb = S.bpm / files, vk = S.key / files;
    var exp = L.export;
    parts.push({ key: 'ready', label: 'Tagged', sub: 'BPM and key known', w: 20, v: (vb + vk) / 2,
      detail: 'BPM known for ' + S.bpm + ', key for ' + S.key + ' of ' + files + '.' + (exp ? ' From your Rekordbox export of ' + mirAgo(Date.parse(exp.at)) + '.' : ''),
      fix: vk < 0.95 ? (dj === 'rekordbox' ? { act: 'Fill in the keys', steps: ['Add your Rekordbox collection on the card below (one export, about a minute). Clean Crate also works out keys itself for files that have none, a few at a time.'] }
        : { act: 'Fill in the keys', steps: ['Nothing to do: Clean Crate reads ' + DJ_NAMES[dj] + '\u2019s library and works out keys itself for files that have none, a few at a time.'] }) : null });
    var W = 0, V = 0; parts.forEach(function (p) { W += p.w; V += p.w * Math.max(0, Math.min(1, p.v)); });
    var score = Math.round(100 * V / W);
    return { score: score, label: score >= 90 ? 'Club ready' : score >= 75 ? 'Solid' : score >= 50 ? 'Needs some work' : 'Needs work', parts: parts, files: files };
  }

  /* =========================================================== his DJ software's library (Dec 3, 2026) */
  // Rekordbox keeps keys and play counts in an encrypted database, so Clean Crate reads its collection
  // export instead: dragged in here (read in this browser) or found by the companion. Same record either
  // way ("__rbexport"): tracks by file name, his playlists, and streaming-only tracks.
  function rbRec() { var m = null; state.items.forEach(function (i) { if (i.id === '__rbexport') m = i; }); return m; }
  var STREAM_RE = /^(file:\/\/localhost\/)?(spotify|tidal|soundcloud|beatport|beatsource|apple-?music|deezer):/i;
  function parseRBXml(text) {
    var doc = new DOMParser().parseFromString(text, 'application/xml');
    if (doc.getElementsByTagName('parsererror').length || !doc.getElementsByTagName('DJ_PLAYLISTS').length) throw new Error('That isn’t a Rekordbox collection file.');
    var coll = doc.getElementsByTagName('COLLECTION')[0]; if (!coll) throw new Error('No collection in that file.');
    var tracks = {}, streaming = [], idTo = {};
    [].forEach.call(coll.getElementsByTagName('TRACK'), function (t) {
      var g = function (a) { return t.getAttribute(a) || ''; }, loc = g('Location'), m = loc.match(STREAM_RE);
      if (m) { idTo[g('TrackID')] = '~' + streaming.length; streaming.push({ a: g('Artist'), t: g('Name'), s: m[2].toLowerCase(), p: parseInt(g('PlayCount'), 10) || 0, d: g('DateAdded') }); return; }
      var p = loc.replace(/^file:\/\/localhost/, ''); try { p = decodeURIComponent(p); } catch (e) {}
      if (/^\/[A-Za-z]:/.test(p)) p = p.slice(1);
      var name = p.slice(Math.max(p.lastIndexOf('/'), p.lastIndexOf('\\')) + 1).toLowerCase(); if (!name) return;
      idTo[g('TrackID')] = name;
      tracks[name] = [g('Tonality'), parseFloat(g('AverageBpm')) || 0, parseInt(g('PlayCount'), 10) || 0, g('Artist'), g('Name'), p, g('Genre'), g('DateAdded')];
    });
    var playlists = [];
    var pls = doc.getElementsByTagName('PLAYLISTS')[0];
    if (pls) [].forEach.call(pls.getElementsByTagName('NODE'), function (n) {
      if (n.getAttribute('Type') !== '1') return;
      var t = []; [].forEach.call(n.children, function (c) { if (c.tagName === 'TRACK' && idTo[c.getAttribute('Key')]) t.push(idTo[c.getAttribute('Key')]); });
      if (t.length) playlists.push({ n: n.getAttribute('Name'), t: t });
    });
    if (!Object.keys(tracks).length && !streaming.length) throw new Error('That collection file has no tracks.');
    return { tracks: tracks, playlists: playlists, streaming: streaming };
  }
  function takeRBFile(file, statusEl) {
    if (!file) return;
    statusEl.textContent = 'Reading ' + file.name + '…';
    file.text().then(function (text) {
      var r = parseRBXml(text);
      var rec = rbRec() || { id: '__rbexport', kind: 'rbexport', deleted: true, q: '(Rekordbox collection)', added: Date.now() };
      rec.tracks = r.tracks; rec.playlists = r.playlists; rec.streaming = r.streaming;
      rec.at = new Date(file.lastModified || Date.now()).toISOString().replace(/\.\d+Z$/, 'Z'); rec.file = file.name; rec.by = 'app'; rec.v = 2;
      commit(rec);
      setPrefs({ rbNagAt: Date.now() });
      var keys = 0; Object.keys(r.tracks).forEach(function (k) { if (r.tracks[k][0]) keys++; });
      statusEl.textContent = 'Got it: ' + Object.keys(r.tracks).length + ' tracks (' + keys + ' with a key), ' + r.playlists.length + ' playlists. Your computer fills in your library within 20 minutes.';
      Home.render();
    }).catch(function (e) { statusEl.textContent = e.message || 'Couldn’t read that file.'; });
  }
  function rbDropZone() {
    var wrap = el('div');
    var ol = el('ol', 'steps-num');
    ['Open Rekordbox on your computer.', 'Click File → Export Collection in xml format.', 'Save it anywhere (Documents is fine), then drag the file here, or tap here to pick it.'].forEach(function (s) { ol.appendChild(el('li', null, s)); });
    wrap.appendChild(ol);
    var zone = el('label', 'drop-xml'), inp = el('input'); inp.type = 'file'; inp.accept = '.xml,text/xml,application/xml';
    zone.appendChild(el('b', null, 'Drop your collection file here'));
    var st = el('span', 'hint', 'or tap to choose it · if it’s saved in Documents, your computer also finds it on its own');
    zone.appendChild(st); zone.appendChild(inp);
    inp.addEventListener('change', function () { takeRBFile(inp.files[0], st); });
    zone.addEventListener('dragover', function (e) { e.preventDefault(); zone.classList.add('over'); });
    zone.addEventListener('dragleave', function () { zone.classList.remove('over'); });
    zone.addEventListener('drop', function (e) { e.preventDefault(); zone.classList.remove('over'); takeRBFile(e.dataTransfer.files[0], st); });
    wrap.appendChild(zone);
    return wrap;
  }
  function rbStale() { var r = rbRec(); return !r || Date.now() - Date.parse(r.at) > 30 * 864e5; }
  // Streaming tracks he plays from (Spotify, TIDAL…) can't go on a USB stick: the ones in his playlists can be
  // added to To get, where they're looked up like any other track.
  function streamingInPlaylists() {
    var r = rbRec(); if (!r || !r.streaming) return { all: [], inPl: [] };
    var used = {}; (r.playlists || []).forEach(function (p) { p.t.forEach(function (x) { if (x.charAt(0) === '~') used[x] = (used[x] || []).concat([p.n]); }); });
    var all = r.streaming.map(function (s, n) { return { a: s.a, t: s.t, s: s.s, pl: used['~' + n] || [] }; });
    return { all: all, inPl: all.filter(function (x) { return x.pl.length; }) };
  }
  function addStreaming(list) {
    var have = {}; libTracks().forEach(function (t) { have[Core.crateKey(libName(t))] = 1; });
    var n = 0;
    list.forEach(function (x) {
      var q = (x.a ? x.a + ' - ' : '') + x.t;
      if (!x.t || have[Core.crateKey(q)] || findByQuery(q)) return;
      commit({ id: newId(), q: q, status: 'get', found: 'queued', from: 'Rekordbox (streaming only)', added: Date.now() }); n++;
    });
    processQueued();
    return n;
  }
  function renderDJCard() {
    var box = $('home-dj'); box.textContent = '';
    var P = prefs(), dj = P.dj || 'rekordbox', L = libRec(), r = rbRec();
    if (dj === 'none') { box.hidden = true; return; }
    box.hidden = false;
    var btn = function (cls, text, fn) { var b = el('button', cls, text); b.type = 'button'; b.addEventListener('click', fn); return b; };
    if (dj !== 'rekordbox') {
      box.appendChild(el('h3', null, 'Your ' + DJ_NAMES[dj] + ' library'));
      var src = ((L && L.sources) || []).filter(function (s) { return s.name === dj; })[0];
      box.appendChild(el('p', 'hint', src ? 'Read automatically: ' + src.tracks + ' tracks, updated ' + mirAgo(Date.parse(src.at)) + '. Keys, BPM and play counts come from it; nothing to do.'
        : dj === 'engine' || dj === 'djay' ? DJ_NAMES[dj] + '’s library isn’t read yet. Clean Crate works out keys itself and reads BPM and key from your files’ tags.'
        : 'Waiting for your computer to find ' + DJ_NAMES[dj] + '’s library (it looks in the usual place).'));
      return;
    }
    box.appendChild(el('h3', null, 'Your Rekordbox collection'));
    if (!r) {
      box.appendChild(el('p', 'hint', 'Rekordbox keeps your keys and play counts to itself. One export a month shares them with Clean Crate: sets get keys, and your weekly dig leans toward what you actually play.'));
      box.appendChild(rbDropZone());
      return;
    }
    var nT = Object.keys(r.tracks || {}).length;
    box.appendChild(el('p', 'hint', 'Exported ' + mirAgo(Date.parse(r.at)) + ': ' + nT + ' tracks, ' + (r.playlists || []).length + ' playlists' + (rbStale() ? '. Time for a fresh export.' : '.')));
    var upd = el('div'); upd.hidden = !rbStale(); upd.appendChild(rbDropZone());
    if (!rbStale()) box.appendChild(btn('linkish', 'Update it', function () { upd.hidden = !upd.hidden; }));
    box.appendChild(upd);
    // streaming-only tracks: the companion puts them in To get as upgrades (playlist ones first)
    var s = streamingInPlaylists(), SVC = { 'apple-music': 'Apple Music', applemusic: 'Apple Music', spotify: 'Spotify', tidal: 'TIDAL', soundcloud: 'SoundCloud', beatport: 'Beatport', beatsource: 'Beatsource', deezer: 'Deezer' };
    if (s.all.length) {
      var svcs = {}; s.all.forEach(function (x) { svcs[SVC[x.s] || x.s] = 1; });
      var inCrate = liveItems().filter(function (i) { return i.streaming && tabOf(i) === 'get'; }).length;
      var sw = el('div', 'fix');
      sw.appendChild(el('b', null, s.all.length + ' streaming-only track' + (s.all.length === 1 ? '' : 's') + ' in Rekordbox'));
      sw.appendChild(el('span', null, 'From ' + Object.keys(svcs).join(' and ') + '. They can\u2019t go on a USB stick, so each one is in To get as an upgrade until a good copy is in your DJ folder' + (s.inPl.length ? ', the ' + s.inPl.length + ' in your playlists first' : '') + '.' + (inCrate ? ' In To get now: ' + inCrate + '.' : ' Being added while your computer is on.')));
      sw.appendChild(btn('ghost', 'See them', function () { goUpgrades(); }));
      box.appendChild(sw);
    }
    // files Rekordbox plays from outside the DJ folders
    var strays = (L && L.strays) || [], plNames = {};
    (r.playlists || []).forEach(function (p) { p.t.forEach(function (x) { plNames[x] = 1; }); });
    var strayPl = strays.filter(function (p) { return plNames[p.slice(p.lastIndexOf('/') + 1).toLowerCase()]; });
    if (strayPl.length) box.appendChild(el('p', 'hint', strayPl.length + ' track' + (strayPl.length === 1 ? '' : 's') + ' in your playlists live outside your DJ folders. They\u2019re being copied in (quality-checked; the originals stay put).'));
    strays = strays.filter(function (p) { return !plNames[p.slice(p.lastIndexOf('/') + 1).toLowerCase()]; });
    if (strays.length) {
      var fw = el('div', 'fix');
      fw.appendChild(el('b', null, strays.length + ' other track' + (strays.length === 1 ? '' : 's') + ' outside your DJ folders'));
      fw.appendChild(el('span', null, 'They’re not in any playlist, so they stay where they are unless you want them in. Copying puts a quality-checked copy in your DJ folder (low-quality ones in the low-quality folder). The originals stay put, so Rekordbox keeps every cue.'));
      var det = el('details'); det.appendChild(el('summary', null, 'See them'));
      var ul = el('ul', 'lib-list'); strays.slice(0, 400).forEach(function (p) { ul.appendChild(el('li', null, p.split('/').slice(-2).join(' / '))); }); det.appendChild(ul); fw.appendChild(det);
      var r2 = el('div', 'row');
      if ((P.strayCopyAt || 0) > libSeen() - 6e4 && P.strayCopyAt) r2.appendChild(el('span', 'hint', 'Copying while your computer is on…'));
      else r2.appendChild(btn('ghost', 'Copy these in too', function () { setPrefs({ strayCopyAt: Date.now() }); renderDJCard(); }));
      fw.appendChild(r2); box.appendChild(fw);
    }
  }

  /* =========================================================== Your sound (Dec 3, 2026) */
  // The first judge of taste is the user: genres, top 3 artists right now, usual BPM, and their own artist
  // name(s) (never counted as taste). The weekly dig reads it from the crate's settings.
  var SOUND_GENRES = ['UK Garage', 'Speed Garage', 'Bassline', '2-Step', 'UK Funky', 'Bass House', 'House', 'Tech House', 'Afro House', 'Amapiano', 'Techno',
    'Drum & Bass', 'Jungle', 'Dubstep', '140 / Grime', 'Breaks', 'Jersey Club', 'Baile Funk', 'Reggaeton', 'Hip-Hop', 'R&B'];
  function soundSet() { var s = prefs().sound; return !!(s && s.genres && s.genres.length); }
  var soundEditing = false;
  // Which playlists hold his DJ tracks (Dec 4): only those feed the crate; the rest of his library is left alone.
  var djEditing = false;
  function renderDJLists() {
    var box = $('home-djlists'); if (!box) return; box.textContent = '';
    var own = function (n) { return /^clean crate/i.test(String(n)); };
    var D = prefs().djLists || {}, m = mirrorRec() || {}, lists = (m.lists || []).filter(function (n) { return !own(n); });
    box.appendChild(el('h3', null, 'Your DJ collection'));
    if (D.picked && !djEditing) {
      var e = el('button', 'linkish', 'Edit'); e.type = 'button'; e.addEventListener('click', function () { djEditing = true; renderDJLists(); }); box.appendChild(e);
      box.appendChild(el('p', 'sub', 'Only songs in these (and in your DJ software’s playlists) go in your crate. The rest of your library is left alone.'));
      var ul = el('ul', 'srclist');
      (D.apple || []).filter(function (n) { return !own(n); }).forEach(function (n) { var li = el('li'); li.appendChild(el('span', null, '“' + n + '”')); li.appendChild(srcIcon('apple')); ul.appendChild(li); });
      if (D.scLikes !== false) { var li = el('li'); li.appendChild(el('span', null, 'SoundCloud likes')); li.appendChild(srcIcon('sc')); ul.appendChild(li); }
      if (!ul.childNodes.length) ul.appendChild(el('li', null, 'Nothing ticked yet'));
      box.appendChild(ul);
      box.appendChild(readNowBtn());
      return;
    }
    box.appendChild(el('p', 'hint', 'Tick the playlists that hold the music you DJ (Clean Crate’s own genre playlists aren’t listed: the app fills those itself). Only those songs go in your crate, so music you just listen to never ends up in it. Songs in your DJ software’s playlists always count.'));
    var picked = {}; (D.apple || []).forEach(function (n) { picked[n] = 1; });
    (D.apple || []).forEach(function (n) { if (!own(n) && lists.indexOf(n) < 0) lists.push(n); });
    if (lists.length) {
      box.appendChild(el('p', 'sound-label', 'Apple Music playlists'));
      var chips = el('div', 'chips-pick');
      lists.forEach(function (n) {
        var c = el('button', 'chip', n); c.type = 'button'; c.setAttribute('aria-pressed', picked[n] ? 'true' : 'false');
        c.addEventListener('click', function () { picked[n] = !picked[n]; c.setAttribute('aria-pressed', picked[n] ? 'true' : 'false'); });
        chips.appendChild(c);
      });
      box.appendChild(chips);
    } else {
      box.appendChild(el('p', 'hint', 'Your Apple Music playlists show up here after Clean Crate’s next read of your library. It runs on the desktop while you’re away from the computer.'));
    }
    box.appendChild(el('p', 'sound-label', 'SoundCloud'));
    var likes = D.picked ? D.scLikes !== false : true;
    var lc = el('button', 'chip', 'My SoundCloud likes are DJ tracks'); lc.type = 'button'; lc.setAttribute('aria-pressed', likes ? 'true' : 'false');
    lc.addEventListener('click', function () { likes = !likes; lc.setAttribute('aria-pressed', likes ? 'true' : 'false'); });
    var lrow = el('div', 'chips-pick'); lrow.appendChild(lc); box.appendChild(lrow);
    var r = el('div', 'actions'), sv = el('button', 'primary', 'Save'); sv.type = 'button';
    r.appendChild(sv);
    sv.addEventListener('click', function () {
      var apple = lists.filter(function (n) { return picked[n]; });
      setPrefs({ djLists: { picked: true, apple: apple, scLikes: likes } });
      if (remote.mode === 'kv' && remote.key) fetch(Core.HELPER + 'auto?key=' + encodeURIComponent(remote.key), { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ scLikes: likes }) }).catch(function () {});
      djEditing = false; renderDJLists(); Home.render();
    });
    if (D.picked) { var c2 = el('button', 'ghost', 'Cancel'); c2.type = 'button'; c2.addEventListener('click', function () { djEditing = false; renderDJLists(); }); r.appendChild(c2); }
    box.appendChild(r);
  }

  // platform marks for lists (Dec 5): small generic glyphs, labelled for screen readers
  function srcIcon(k) {
    var w = el('span', 'src-ico'); w.setAttribute('aria-label', k === 'apple' ? 'Apple Music' : 'SoundCloud'); w.setAttribute('role', 'img');
    w.innerHTML = k === 'apple'
      ? '<svg viewBox="0 0 24 24" width="15" height="15" aria-hidden="true"><path fill="currentColor" d="M16.4 12.6c0-2.3 1.9-3.4 2-3.5-1.1-1.6-2.8-1.8-3.4-1.8-1.4-.1-2.8.9-3.5.9-.7 0-1.8-.8-3-.8-1.5 0-3 .9-3.8 2.3-1.6 2.8-.4 7 1.2 9.3.8 1.1 1.7 2.4 2.9 2.3 1.2 0 1.6-.7 3-.7s1.8.7 3 .7c1.3 0 2.1-1.1 2.8-2.3.9-1.3 1.3-2.6 1.3-2.7-.1 0-2.5-1-2.5-3.7ZM14.2 5.8c.6-.8 1.1-1.9 1-3-.9 0-2.1.6-2.7 1.4-.6.7-1.1 1.8-1 2.9 1 .1 2.1-.5 2.7-1.3Z"/></svg>'
      : '<svg viewBox="0 0 24 24" width="17" height="15" aria-hidden="true"><path fill="currentColor" d="M19 11.2a4 4 0 0 0-7.6-1.6 3 3 0 0 0-1.4-.3V17h9a2.6 2.6 0 0 0 0-5.2v-.6ZM8.9 9.8h1V17h-1zm-1.6 1h1V17h-1zm-1.6.6h1V17h-1zm-1.6 1h1V17h-1zm-1.6 1.2h1V17h-1z"/></svg>';
    return w;
  }
  function renderSound() {
    var box = $('home-sound'); if (!box) return; box.textContent = '';
    var S = prefs().sound || {}, set = soundSet();
    box.appendChild(el('h3', null, 'Your sound'));
    if (set && !soundEditing) {
      var e = el('button', 'linkish', 'Edit'); e.type = 'button'; e.addEventListener('click', function () { soundEditing = true; renderSound(); }); box.appendChild(e);
      box.appendChild(el('p', 'sub', 'Your weekly dig starts from this, then your DJ playlists, then what you keep and skip.'));
      var lines = el('div', 'lines');
      lines.appendChild(el('p', null, S.genres.join(', ') + (S.bpmMin && S.bpmMax ? ' · ' + S.bpmMin + '–' + S.bpmMax + ' BPM' : '')));
      if ((S.artists || []).length) lines.appendChild(el('p', null, 'Top artists right now: ' + S.artists.join(', ')));
      if ((S.me || []).length) lines.appendChild(el('p', null, 'You: ' + S.me.join(', ')));
      box.appendChild(lines);
      return;
    }
    if (!soundEditing) soundEditing = 'auto'; // shown because nothing is set yet; switches to the summary once his settings arrive (Dec 5)
    box.appendChild(el('p', 'hint', 'Tell Clean Crate what you play. This leads your weekly dig; what you stream to relax never does.'));
    var picked = {}; (S.genres || []).forEach(function (g) { picked[g] = 1; });
    box.appendChild(el('p', 'sound-label', 'Genres you play'));
    var chips = el('div', 'chips-pick');
    SOUND_GENRES.forEach(function (g) {
      var c = el('button', 'chip', g); c.type = 'button'; c.setAttribute('aria-pressed', picked[g] ? 'true' : 'false');
      c.addEventListener('click', function () { picked[g] = !picked[g]; c.setAttribute('aria-pressed', picked[g] ? 'true' : 'false'); });
      chips.appendChild(c);
    });
    box.appendChild(chips);
    var played = ((libRec() || {}).played || {}).artists || [];
    box.appendChild(el('p', 'sound-label', 'Your top 3 artists right now'));
    var grid = el('div', 'sound-grid'), ins = [];
    for (var n = 0; n < 3; n++) { var i = el('input'); i.type = 'text'; i.value = (S.artists || [])[n] || ''; i.placeholder = (played[n] && played[n].a) || 'Artist'; i.setAttribute('aria-label', 'Top artist ' + (n + 1)); ins.push(i); grid.appendChild(i); }
    box.appendChild(grid);
    box.appendChild(el('p', 'sound-label', 'Your usual BPM'));
    var row = el('div', 'sound-row'), lo = el('input'), hi = el('input');
    lo.type = hi.type = 'number'; lo.min = hi.min = 60; lo.max = hi.max = 200; lo.placeholder = 'from (e.g. 130)'; hi.placeholder = 'to (e.g. 140)';
    lo.value = S.bpmMin || ''; hi.value = S.bpmMax || ''; lo.setAttribute('aria-label', 'BPM from'); hi.setAttribute('aria-label', 'BPM to');
    row.appendChild(lo); row.appendChild(hi); box.appendChild(row);
    box.appendChild(el('p', 'sound-label', 'Your own artist name(s), if you release music'));
    var me = el('input'); me.type = 'text'; me.value = (S.me || []).join(', '); me.placeholder = 'Leave empty if you don’t'; me.style.cssText = 'font:inherit;font-size:15px;padding:10px 12px;border-radius:12px;border:1.5px solid var(--line);background:var(--panel);color:var(--ink)';
    box.appendChild(me);
    var msg = el('span', 'hint'), r2 = el('div', 'row');
    var save = el('button', 'primary', 'Save my sound'); save.type = 'button';
    save.addEventListener('click', function () {
      var g = SOUND_GENRES.filter(function (x) { return picked[x]; });
      if (!g.length) { msg.textContent = 'Pick at least one genre.'; return; }
      var a = parseInt(lo.value, 10) || 0, b = parseInt(hi.value, 10) || 0;
      if (a && b && a > b) { var t = a; a = b; b = t; }
      setPrefs({ sound: { genres: g, artists: ins.map(function (x) { return x.value.trim(); }).filter(Boolean), bpmMin: a, bpmMax: b,
        me: me.value.split(',').map(function (x) { return x.trim(); }).filter(Boolean), at: Date.now() } });
      soundEditing = false; renderSound(); Home.render();
    });
    r2.appendChild(save);
    if (set) { var c2 = el('button', 'ghost', 'Cancel'); c2.type = 'button'; c2.addEventListener('click', function () { soundEditing = false; renderSound(); }); r2.appendChild(c2); }
    r2.appendChild(msg); box.appendChild(r2);
  }

  /* =========================================================== pairing a computer */
  function getPairCode(codeEl, statusEl) {
    if (remote.mode !== 'kv' || !remote.key) { statusEl.textContent = 'Turn on sync first, then get a code.'; return; }
    statusEl.textContent = 'Getting a code…';
    fetch(Core.HELPER + 'pair/new?key=' + encodeURIComponent(remote.key), { method: 'POST' })
      .then(function (r) { return r.json(); })
      .then(function (j) {
        if (!j.code) throw new Error(j.error || 'no code');
        codeEl.textContent = j.code; codeEl.hidden = false;
        statusEl.textContent = 'Type this on your computer’s setup page. It works once, for 15 minutes.';
      })
      .catch(function (e) { statusEl.textContent = 'Couldn’t get a code: ' + e.message; });
  }

  /* =========================================================== Home */
  var Home = (function () {
    function btn(cls, text, fn) { var b = el('button', cls, text); b.type = 'button'; b.addEventListener('click', fn); return b; }
    function steps() {
      var P = prefs(), cfgW = Weekly.cfg();
      return [
        { done: remote.mode !== 'local', title: 'Turn on sync', text: 'So your phone, your computer and Clean Crate’s helpers all see the same crate.',
          build: function (box) { box.appendChild(btn('primary', 'Turn on sync', function () { $('sync-start').click(); setTimeout(render, 1500); })); } },
        { done: computerConnected(), title: 'Connect your computer', text: 'Install the Clean Crate Companion and open it. A setup page opens; type the code from here into it and pick your music folders.',
          build: function (box) {
            var code = el('p', 'code'); code.hidden = true; code.style.cssText = 'font-size:26px;letter-spacing:6px;margin:0';
            var st = el('span', 'hint');
            box.appendChild(btn('secondary', 'Get a code', function () { getPairCode(code, st); }));
            box.appendChild(code); box.appendChild(st);
          } },
        { done: !!((prefs().djLists || {}).picked || (cfgW && (cfgW.soundcloud || (cfgW.apple || []).length || (cfgW.scPlaylists || []).length)) || ((mirrorRec() || {}).sc || {}).read), title: 'Choose what feeds your crate', text: 'Your SoundCloud likes, the playlists you want watched, and artists to dig from.',
          build: function (box) { box.appendChild(btn('secondary', 'Choose', function () { show('weekly'); $('wk-settings').open = true; $('wk-settings').scrollIntoView({ behavior: 'smooth' }); })); } },
        { done: soundSet(), title: 'Tell Clean Crate your sound', text: 'Genres, your top 3 artists right now and your usual BPM. It leads your weekly dig.',
          build: function (box) { box.appendChild(btn('secondary', 'Fill it in', function () { soundEditing = true; renderSound(); $('home-sound').scrollIntoView({ behavior: 'smooth' }); })); } },
        { done: !!P.djPicked, title: 'Pick your DJ software', text: 'New downloads go straight to it, and sets are sent there.',
          build: function (box) {
            var sel = el('select'); Object.keys(DJ_NAMES).forEach(function (k) { var o = el('option', null, k === 'none' ? 'None' : DJ_NAMES[k]); o.value = k; sel.appendChild(o); });
            sel.value = P.dj || 'rekordbox';
            box.appendChild(sel);
            box.appendChild(btn('secondary', 'Use this', function () { setPrefs({ dj: sel.value, djPicked: true }); if (typeof renderDJ === 'function') renderDJ(); render(); }));
          } }
      ];
    }
    function renderStart() {
      var st = steps(), left = st.filter(function (s) { return !s.done; }).length, P = prefs();
      $('home-start').hidden = !left || P.setupHidden;
      if ($('home-start').hidden) return;
      var ol = $('home-steps'); ol.textContent = '';
      st.forEach(function (s, n) {
        var li = el('li', s.done ? 'done' : ''); li.appendChild(el('span', 'dot', s.done ? '✓' : String(n + 1)));
        var body = el('div', 'step-body'); body.appendChild(el('b', null, s.title));
        if (!s.done) { body.appendChild(el('span', 'hint', s.text)); var row = el('div', 'row'); s.build(row); body.appendChild(row); }
        li.appendChild(body); ol.appendChild(li);
      });
    }
    function renderHealth() {
      var box = $('home-health'); box.textContent = '';
      var h = health();
      if (!h) {
        box.appendChild(el('h3', null, 'Collection health'));
        box.appendChild(el('p', 'hint', computerConnected() || libRec() ? 'Reading your folders…' : 'Your score shows up once your computer is connected and has read your DJ folder (a few minutes).'));
        return;
      }
      var top = el('div', 'score-top'), ring = el('div', 'score-ring');
      ring.style.setProperty('--p', h.score);
      ring.style.setProperty('--sc', h.score >= 75 ? 'var(--good)' : h.score >= 50 ? 'var(--warn)' : 'var(--bad)');
      ring.appendChild(el('span', null, String(h.score))); ring.setAttribute('aria-label', 'Collection health ' + h.score + ' out of 100');
      top.appendChild(ring);
      var t = el('div'); t.appendChild(el('h3', null, 'Collection health:')); t.appendChild(el('p', 'hint', h.files + ' tracks in your DJ folders' + (h.score >= 90 ? ' are ready for quality sound systems' : '') + '. Fix the bars that aren’t full and the score goes up.'));
      top.appendChild(t); box.appendChild(top);
      var parts = el('div', 'parts');
      h.parts.forEach(function (p) {
        var d = el('div', 'part'), pt = el('div', 'part-top'), pct = Math.round(100 * Math.max(0, Math.min(1, p.v)));
        pt.appendChild(el('span', null, p.label)); pt.appendChild(el('small', null, pct + '%')); d.appendChild(pt);
        if (p.sub) d.appendChild(el('span', 'hint', p.sub));
        var bar = el('div', 'hbar'), i = el('i', pct >= 90 ? '' : pct >= 60 ? 'warn' : 'bad'); i.style.width = pct + '%'; bar.appendChild(i); d.appendChild(bar);
        d.appendChild(el('span', 'hint', p.detail));
        if (p.fix) {
          var row = el('div', 'row');
          if (p.fix.go) row.appendChild(btn('ghost', p.fix.act, p.fix.go));
          else {
            var panel = el('div', 'fix'); panel.hidden = true; var ol = el('ol'); p.fix.steps.forEach(function (s) { ol.appendChild(el('li', null, s)); }); panel.appendChild(ol);
            row.appendChild(btn('ghost', p.fix.act, function () { panel.hidden = !panel.hidden; }));
            d.appendChild(row); d.appendChild(panel); parts.appendChild(d); return;
          }
          d.appendChild(row);
        }
        parts.appendChild(d);
      });
      box.appendChild(parts);
    }
    function renderNeeds() {
      var box = $('home-needs'); box.textContent = '';
      var e = bellEntries();
      box.appendChild(el('h3', null, e.length ? 'Needs you (' + e.length + ')' : 'Nothing needs you'));
      if (!e.length) { box.appendChild(el('p', 'hint', 'Clean Crate is running on its own. New songs, downloads and filing happen in the background.')); return; }
      var ul = el('ul', 'mini');
      e.slice(0, 3).forEach(function (x) {
        var li = el('li', 'need'), sp = el('span'); sp.appendChild(recIcon()); var tx = el('span', 'need-t'); tx.appendChild(document.createTextNode(x.short || x.text)); if (x.sub) tx.appendChild(el('small', null, x.sub)); sp.appendChild(tx); li.appendChild(sp);
        var go = x.go ? btn('ghost go', 'Go', x.go) : null;
        if (!go && x.url) { go = link('btn ghost go', 'Go', x.url); }
        if (go) li.appendChild(go);
        ul.appendChild(li);
      });
      box.appendChild(ul);
      if (e.length > 3) box.appendChild(btn('linkish', 'See all ' + e.length, function () { $('bell').click(); }));
    }
    function tile(n, label, fn, accent) {
      var b = el('button', 'tile' + (accent ? ' accent' : '')); b.type = 'button';
      b.appendChild(el('b', null, String(n))); b.appendChild(el('span', null, label)); b.addEventListener('click', fn); return b;
    }
    function renderTiles() {
      var box = $('home-tiles'); box.textContent = '';
      var get = crateItems('get'), ups = get.filter(isUpgrade).length, wait = crateItems('waiting').length, wc = Weekly.counts();
      box.appendChild(tile(wc.todo, (wc.todo === 1 ? 'track' : 'tracks') + ' left to judge', function () { show('weekly'); }, wc.todo > 0));
      box.appendChild(tile(get.length, 'to get' + (ups ? ' (' + ups + ' upgrade' + (ups === 1 ? '' : 's') + ')' : ''), goUpgrades));
      box.appendChild(tile(wait, 'waiting', function () { show('crate'); state.tab = 'waiting'; renderCrate(); }));
      box.appendChild(tile(libTracks().length || '—', 'in your DJ folders · check files', function () { show('check'); }));
    }
    function renderPlayed() {
      var L = libRec(), box = $('home-played'); box.textContent = '';
      if (!L || !L.sum || !L.sum.files) { box.hidden = true; return; }
      box.hidden = false;
      var pl = L.played;
      box.appendChild(el('h3', null, 'What you’ve been playing'));
      if (!pl || !pl.artists || !pl.artists.length) {
        box.appendChild(el('p', 'hint', rbRec() || ((L && L.sources) || []).length ? 'Your computer is reading your play counts; they show here within 20 minutes.' : (prefs().dj || 'rekordbox') === 'rekordbox'
          ? 'Export your collection from Rekordbox now and then (File → Export Collection in xml format, save it in Documents). Clean Crate reads your play counts from it and leans your weekly dig toward what you actually play.'
          : 'Play counts come from a Rekordbox collection export. Other DJ software isn’t read yet.'));
        return;
      }
      box.appendChild(el('p', 'sub', 'From your Rekordbox export' + (L.export ? ' of ' + mirAgo(Date.parse(L.export.at)) : '') + ', ' + pl.span + '. Your weekly dig leans toward these artists and skips songs you already have.'));
      var ul = el('ul', 'mini');
      pl.artists.slice(0, 5).forEach(function (a) { var li = el('li'); li.appendChild(el('span', null, a.a)); li.appendChild(el('span', null, a.n + ' play' + (a.n === 1 ? '' : 's'))); ul.appendChild(li); });
      box.appendChild(ul);
    }
    function renderNew() {
      var box = $('home-new'); box.textContent = '';
      var cut = Date.now() / 1000 - 14 * 86400, list = libTracks().filter(function (t) { return t.d > cut; }).slice(0, 8);
      box.hidden = !list.length; if (!list.length) return;
      box.appendChild(el('h3', null, 'New in your folders'));
      var ul = el('ul', 'mini');
      list.forEach(function (t) {
        var li = el('li'); li.appendChild(el('span', null, libName(t)));
        var g = el('span', 'gcol', t.n || ''), notes = [];
        if (t.g === 'low') notes.push('needs upgrade');
        if (t.x === 0 && prefs().dj === 'rekordbox' && (libRec().sum || {}).rekordbox) notes.push('not in Rekordbox yet');
        if (notes.length) g.appendChild(el('small', null, notes.join(' · ')));
        li.appendChild(g);
        ul.appendChild(li);
      });
      box.appendChild(ul);
    }
    function renderBadgeH() { var n = bellEntries().length, b = $('home-badge'); b.hidden = !n; b.textContent = String(n); }
    function render() {
      renderBadgeH();
      if ($('view-home').hidden) return;
      renderStart(); if (soundEditing === 'auto' && soundSet() && !$('home-sound').contains(document.activeElement)) soundEditing = false; if (!soundEditing || !$('home-sound').childNodes.length) renderSound(); if (!djEditing || !$('home-djlists').childNodes.length) renderDJLists(); renderHealth(); renderDJCard(); renderNeeds(); renderTiles(); renderPlayed(); renderNew();
    }
    setInterval(function () { renderBadgeH(); if (!$('view-home').hidden && !document.hidden && !$('view-home').contains(document.activeElement)) render(); }, 5000);
    return { render: render, show: function () { Weekly.refresh(); render(); } };
  })();

  /* =========================================================== Sets */
  var Sets = (function () {
    var cur = null; // the set being edited (a crate record, kind 'set')
    function allSets() { return state.items.filter(function (i) { return i.kind === 'set' && !i.removed; }).sort(function (a, b) { return (b.updatedAt || 0) - (a.updatedAt || 0); }); }
    function trackOf(r) { var hit = null; libTracks().forEach(function (t) { if (t.r === r) hit = t; }); return hit; }
    function rows() { return (cur.tracks || []).map(function (x) { var t = x.r && trackOf(x.r); return t ? Object.assign({ gone: false }, t) : { r: x.r || '', p: x.p, a: '', t: x.q, gone: true, stream: x.s, b: x.b, k: x.k }; }); }
    function save() { cur.q = '(set) ' + (cur.name || 'Set'); commit(cur); }
    function store(list) { cur.tracks = list.map(function (t) { var o = { r: t.r, q: libName(t), b: t.b || 0, k: t.k || '' }; if (t.stream) o.s = t.stream; if (t.p) o.p = t.p; return o; }); save(); renderEdit(); }
    function djName() { return DJ_NAMES[prefs().dj || 'rekordbox'] || 'your DJ software'; }
    function statusText(s) {
      if (!s.exportReq) return '';
      if ((s.exportReq || 0) > (s.exported || 0)) return computerConnected() ? 'Sending… your computer picks it up within a few minutes.' : 'Waiting for your computer to come online to send it.';
      var info = s.exportInfo || {}, dj = prefs().dj || 'rekordbox', bits = [];
      if (dj === 'rekordbox') bits.push('In Rekordbox: rekordbox xml → Clean Crate Sets → ' + s.name + '. Right-click it → Import Playlist.');
      else if (dj === 'serato') bits.push(info.serato ? 'In Serato: the crate Clean Crate › ' + s.name + ' (restart Serato if it was open).' : 'Serato’s library folder wasn’t found on your computer. Drag the playlist file below into Serato instead.');
      else if (dj === 'virtualdj' && info.virtualdj) bits.push('In VirtualDJ: Playlists → Clean Crate - ' + s.name + '.');
      if (info.m3u) bits.push((dj === 'rekordbox' ? 'Also saved as a playlist file for other software: ' : 'Import this playlist file in ' + djName() + ': ') + info.m3u);
      if (info.missing && info.missing.length) bits.push(info.missing.length + ' track' + (info.missing.length === 1 ? ' wasn’t' : 's weren’t') + ' found on your computer and were left out: ' + info.missing.join(', ') + '.');
      return 'Sent ' + mirAgo(Date.parse(s.exportedAt)) + '. ' + bits.join(' ');
    }
    function renderList() {
      var box = $('sets-list'); box.textContent = '';
      var list = allSets();
      if (!libTracks().length) box.appendChild(el('p', 'hint', 'Sets need your computer connected, so Clean Crate knows what’s in your DJ folder. Set it up from Home.'));
      renderRB();
      if (!list.length) { box.appendChild(el('p', 'empty', 'No sets yet.')); return; }
      var ul = el('ul', 'lib-list'); ul.style.maxHeight = 'none';
      list.forEach(function (s) {
        var li = el('li'), t = el('span'); t.appendChild(el('b', null, s.name || 'Set'));
        t.appendChild(el('span', 'hint', ' · ' + (s.tracks || []).length + ' tracks' + (s.exportedAt ? ' · sent ' + mirAgo(Date.parse(s.exportedAt)) : '')));
        li.appendChild(t);
        var b = el('button', 'ghost', 'Open'); b.type = 'button'; b.addEventListener('click', function () { open(s); }); li.appendChild(b);
        ul.appendChild(li);
      });
      box.appendChild(ul);
    }
    // His Rekordbox playlists (from the collection export): open one as a set to reorder, fix and send back.
    function renderRB() {
      var box = $('sets-rb'); box.textContent = '';
      var r = rbRec(); if (!r || !(r.playlists || []).length) return;
      box.appendChild(el('h3', 'sec-h', 'Your Rekordbox playlists'));
      var ul = el('ul', 'lib-list'); ul.style.maxHeight = 'none';
      r.playlists.forEach(function (pl) {
        var li = el('li'), t = el('span'); t.appendChild(el('b', null, pl.n)); t.appendChild(el('span', 'hint', ' · ' + pl.t.length + ' tracks')); li.appendChild(t);
        var b = el('button', 'ghost', 'Open as a set'); b.type = 'button';
        b.addEventListener('click', function () {
          var byName = {}; libTracks().forEach(function (x) { byName[x.r.slice(x.r.lastIndexOf('/') + 1).toLowerCase()] = x; });
          var tracks = pl.t.map(function (k) {
            if (k.charAt(0) === '~') { var st = (r.streaming || [])[+k.slice(1)] || {}; return { r: '', q: (st.a ? st.a + ' - ' : '') + st.t, s: st.s || 1 }; }
            var lt = byName[k]; if (lt) return { r: lt.r, q: libName(lt), b: lt.b || 0, k: lt.k || '' };
            var rt = (r.tracks || {})[k] || []; return { r: '', p: rt[5] || '', q: (rt[3] ? rt[3] + ' - ' : '') + (rt[4] || k), b: rt[1] || 0, k: rt[0] || '' };
          });
          var s = { id: 's' + newId().slice(1), kind: 'set', deleted: true, name: pl.n, tracks: tracks, from: 'rekordbox', added: Date.now() };
          commit(s); open(s);
        });
        li.appendChild(b); ul.appendChild(li);
      });
      box.appendChild(ul);
    }
    function genres() { var g = {}; libTracks().forEach(function (t) { if (t.n) g[t.n] = (g[t.n] || 0) + 1; }); return Object.keys(g).sort(function (a, b) { return g[b] - g[a]; }); }
    function renderEdit() {
      if (document.activeElement !== $('set-name')) $('set-name').value = cur.name || '';
      var sel = $('set-genre'), val = cur.genre || sel.value || '';
      sel.textContent = ''; var o = el('option', null, 'Any genre'); o.value = ''; sel.appendChild(o);
      genres().forEach(function (g) { var x = el('option', null, g); x.value = g; sel.appendChild(x); });
      sel.value = val;
      $('set-send').textContent = 'Send to ' + djName();
      var r = rows(), ul = $('set-rows'); ul.textContent = '';
      var mins = 0, low = 0;
      r.forEach(function (t, n) {
        var li = el('li');
        li.appendChild(el('span', 'num', String(n + 1)));
        var name = el('span', 'name'), line = el('span');
        if (n > 0) { var d = el('span', 'link ' + linkClass(r[n - 1], t)); d.title = 'Mix from the track before: ' + ({ ok: 'smooth', meh: 'workable', bad: 'a jump in key or tempo' })[linkClass(r[n - 1], t)]; line.appendChild(d); }
        line.appendChild(document.createTextNode(libName(t)));
        name.appendChild(line);
        var meta = el('span', 'bk', (t.b ? Math.round(t.b * 10) / 10 + ' BPM' : '—') + ' · ' + (t.e ? '≈' : '') + (camStr(camelot(t.k)) || '?'));
        if (t.g === 'low') { meta.appendChild(el('span', 'tag tag-warn', 'low quality')); low++; }
        if (t.gone) meta.appendChild(el('span', 'tag tag-bad', t.stream ? 'streaming only' : t.p ? 'outside your DJ folders' : 'not in your folders'));
        name.appendChild(meta);
        li.appendChild(name);
        var mv = el('span', 'mv');
        [['↑', -1, 'Move up'], ['↓', 1, 'Move down'], ['✕', 0, 'Remove']].forEach(function (a) {
          var b = el('button', 'ghost', a[0]); b.type = 'button'; b.setAttribute('aria-label', a[2] + ': ' + libName(t));
          b.addEventListener('click', function () {
            var list = rows();
            if (!a[1]) list.splice(n, 1);
            else { var j = n + a[1]; if (j < 0 || j >= list.length) return; var tmp = list[j]; list[j] = list[n]; list[n] = tmp; }
            store(list);
          });
          mv.appendChild(b);
        });
        li.appendChild(mv); ul.appendChild(li);
      });
      if (!r.length) { var e = el('li'); e.appendChild(el('span')); e.appendChild(el('span', 'hint', 'Empty. Tap “Build it for me”, or add tracks below.')); ul.appendChild(e); }
      var bp = r.filter(function (t) { return t.b; }).map(function (t) { return t.b; });
      $('set-sum').textContent = r.length ? r.length + ' tracks' + (bp.length ? ' · ' + Math.round(Math.min.apply(null, bp)) + '–' + Math.round(Math.max.apply(null, bp)) + ' BPM' : '') + (low ? ' · ' + low + ' low quality' : '') : '';
      $('set-status').textContent = statusText(cur);
      $('set-send').disabled = !r.length;
    }
    function open(s) { cur = s; $('sets-home').hidden = true; $('set-edit').hidden = false; $('set-find').value = ''; $('set-picks').textContent = ''; $('set-auto-note').textContent = ''; renderEdit(); window.scrollTo(0, 0); }
    function close() { cur = null; $('set-edit').hidden = true; $('sets-home').hidden = false; renderList(); }
    // Greedy path: each next track is the one that mixes best from the last (key on the wheel, BPM close,
    // never dropping back much), so the set builds.
    function autoBuild() {
      var len = Math.max(3, Math.min(80, parseInt($('set-len').value, 10) || 20));
      var g = $('set-genre').value, lo = parseFloat($('set-bmin').value) || 0, hi = parseFloat($('set-bmax').value) || 999, allowLow = $('set-low').checked;
      cur.genre = g;
      var pool = libTracks().filter(function (t) { return t.b && (!g || t.n === g) && t.b >= lo - 0.5 && t.b <= hi + 0.5 && (allowLow || t.g !== 'low'); });
      var have = rows().filter(function (t) { return !t.gone; });
      var used = {}; have.forEach(function (t) { used[t.r] = 1; });
      pool = pool.filter(function (t) { return !used[t.r]; });
      if (!have.length) {
        if (!pool.length) { $('set-auto-note').textContent = 'No tracks with a BPM match those settings.'; return; }
        pool.sort(function (a, b) { return a.b - b.b || (b.p || 0) - (a.p || 0); });
        have.push(pool.shift());
      }
      while (have.length < len && pool.length) {
        var last = have[have.length - 1], lc = camelot(last.k), best = -1, bestC = 1e9;
        pool.forEach(function (t, n) {
          var c = keyCost(lc, camelot(t.k)) * 3 + bpmGap(last.b, t.b) + (t.b < last.b - 1 ? 3 : 0) - Math.min(1, (t.p || 0) / 20) + Math.random() * 0.4;
          if (c < bestC) { bestC = c; best = n; }
        });
        have.push(pool.splice(best, 1)[0]);
      }
      $('set-auto-note').textContent = have.length < len ? 'Only ' + have.length + ' tracks fit those settings.' : '';
      store(have);
    }
    $('set-new').addEventListener('click', function () {
      var s = { id: 's' + newId().slice(1), kind: 'set', deleted: true, name: 'New set', tracks: [], added: Date.now() };
      commit(s); open(s); $('set-name').select();
    });
    $('set-back').addEventListener('click', close);
    $('set-del').addEventListener('click', function () { if (!cur) return; cur.removed = true; save(); close(); });
    $('set-name').addEventListener('change', function () { if (cur) { cur.name = this.value.trim() || 'Set'; save(); renderEdit(); } });
    $('set-genre').addEventListener('change', function () { if (cur) { cur.genre = this.value; save(); } });
    $('set-auto').addEventListener('click', function () { if (cur) autoBuild(); });
    $('set-find').addEventListener('input', function () {
      var q = this.value.toLowerCase().trim(), ul = $('set-picks'); ul.textContent = '';
      if (q.length < 2 || !cur) return;
      var inSet = {}; (cur.tracks || []).forEach(function (x) { inSet[x.r] = 1; });
      libTracks().filter(function (t) { return !inSet[t.r] && libName(t).toLowerCase().indexOf(q) >= 0; }).slice(0, 8).forEach(function (t) {
        var li = el('li'), b = el('button', 'ghost'); b.type = 'button';
        b.appendChild(el('span', null, libName(t))); b.appendChild(el('span', null, (t.b ? Math.round(t.b) + ' BPM ' : '') + camStr(camelot(t.k))));
        b.addEventListener('click', function () { var list = rows(); list.push(t); store(list); $('set-find').value = ''; ul.textContent = ''; $('set-find').focus(); });
        li.appendChild(b); ul.appendChild(li);
      });
    });
    $('set-send').addEventListener('click', function () {
      if (!cur || !(cur.tracks || []).length) return;
      if (remote.mode !== 'kv') { $('set-status').textContent = 'Turn on sync and connect your computer first (Home shows how).'; return; }
      cur.exportReq = Date.now(); save(); renderEdit();
    });
    $('set-copy').addEventListener('click', function () {
      if (!cur) return;
      var txt = rows().map(function (t, n) { return (n + 1) + '. ' + libName(t) + (t.b ? ' (' + Math.round(t.b) + ' BPM, ' + (camStr(camelot(t.k)) || '?') + ')' : ''); }).join('\n');
      (navigator.clipboard ? navigator.clipboard.writeText(txt) : Promise.reject()).then(function () { $('set-status').textContent = 'Tracklist copied.'; }, function () { $('set-status').textContent = txt; });
    });
    setInterval(function () { if (cur && !$('view-sets').hidden && !document.hidden && (cur.exportReq || 0) > (cur.exported || 0)) { var fresh = getItem(cur.id); if (fresh) cur = fresh; renderEdit(); } }, 4000);
    return { render: function () { if (cur) { var fresh = getItem(cur.id); if (fresh && !fresh.removed) { cur = fresh; renderEdit(); return; } } close(); } };
  })();

  /* =========================================================== design bits (Dec 3, 2026) */
  var SVGN = 'http://www.w3.org/2000/svg';
  function svgEl(markup, cls, label) {
    var d = document.createElementNS(SVGN, 'svg'); d.setAttribute('viewBox', '0 0 24 24'); d.setAttribute('class', cls);
    if (label) { d.setAttribute('role', 'img'); d.setAttribute('aria-label', label); } else d.setAttribute('aria-hidden', 'true');
    d.innerHTML = markup; return d;
  }
  // small record: the bullet for things that need you
  function recIcon() { return svgEl('<circle cx="12" cy="12" r="10" fill="#141618" stroke="#F2C200" stroke-width="2"/><circle cx="12" cy="12" r="6" fill="none" stroke="#3A3F44" stroke-width="1"/><circle cx="12" cy="12" r="3" fill="#F2C200"/>', 'rec'); }
  var CHAIN = '<path d="M10 13.5a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1.3 1.3"/><path d="M14 10.5a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1.3-1.3"/>';
  var BROKEN = '<path d="M13 6.1l.7-.7a4 4 0 0 1 5.7 5.7l-1.4 1.4"/><path d="M11 17.9l-.7.7a4 4 0 0 1-5.7-5.7l1.4-1.4"/><path d="M8 4v2M4 8h2M16 20v-2M20 16h-2"/>';
  function chainIcon(ok) { var e = svgEl(ok ? CHAIN : BROKEN, 'chain', ok ? 'linked' : 'not linked'); e.setAttribute('fill', 'none'); e.setAttribute('stroke', 'currentColor'); e.setAttribute('stroke-width', '2'); e.setAttribute('stroke-linecap', 'round'); return e; }
  // desktop sidebar: who you are and which accounts are linked (whole chain) or not (broken chain)
  function renderSideMe() {
    var box = $('side-me'); if (!box) return; box.textContent = '';
    var cfg = Weekly.cfg() || {}, P = prefs(), L = libRec(), m = mirrorRec(), dj = P.dj || 'rekordbox';
    var me = (P.sound && P.sound.me && P.sound.me[0]) || cfg.scUser || 'Your accounts';
    box.appendChild(el('b', null, me));
    var srcs = (L && L.sources) || [];
    [['Apple Music', !!(m && m.apple && m.apple.read)],
     ['SoundCloud', !!(cfg.soundcloud || (m && m.sc && m.sc.read) || !Weekly.cfg())],
     [DJ_NAMES[dj] || 'DJ software', dj === 'rekordbox' ? !!(L && L.sum && L.sum.rekordbox) : srcs.some(function (x) { return x.name === dj; })],
     ['Companion · computer', computerConnected()]].forEach(function (a) {
      if (a[0] === 'your DJ software') return;
      // a broken chain is a link to fix it (Dec 4)
      var fix = RELINK[a[0]] || (a[0].indexOf('Companion') === 0 ? RELINK.Companion : RELINK.dj);
      var row = el(a[1] ? 'div' : 'a', 'acct ' + (a[1] ? 'on' : 'off'));
      if (!a[1]) {
        if (fix.url) { row.href = fix.url; row.target = '_blank'; row.rel = 'noopener'; }
        else { row.href = '#'; row.addEventListener('click', function (e) { e.preventDefault(); show(fix.view); }); }
        row.title = fix.tip;
      }
      row.appendChild(chainIcon(a[1])); row.appendChild(document.createTextNode(a[0]));
      if (!a[1]) row.appendChild(el('span', 'acct-fix', 'Relink'));
      box.appendChild(row);
    });
    box.appendChild(readNowBtn());
  }
  var RELINK = {
    'Apple Music': { url: 'https://music.apple.com/library', tip: 'Open Apple Music and sign in in Chrome on the computer Clean Crate runs on' },
    'SoundCloud': { url: 'https://soundcloud.com/signin', tip: 'Sign in to SoundCloud in Chrome on the computer Clean Crate runs on' },
    dj: { view: 'home', tip: 'Connect your DJ software on Home' },
    Companion: { view: 'guide', tip: 'Start the Clean Crate companion on your computer' }
  };
  // "Read my libraries now": after cleaning a library by hand. The next idle moment reads both libraries;
  // nothing in them is changed until that fresh read is in.
  /* Read status (Dec 5): the companion posts a small note to the helper's /signal (queued, reading, done, and
     when each library was last read), so the button follows the real read within a few seconds instead of
     waiting for the whole crate to sync. */
  var liveStat = null, livePolled = 0;
  function readTimes() {
    var m = mirrorRec() || {}, ls = liveStat || {};
    if (ls.done !== undefined) return +ls.done || 0; // the computer's own word: Apple Music, SoundCloud and every DJ playlist read (Dec 5)
    var fromCrate = Math.min(m.apple && m.apple.at ? Date.parse(m.apple.at) : 0, m.sc && m.sc.at ? Date.parse(m.sc.at) : 0);
    return Math.max(fromCrate || 0, Math.min(+ls.apple || 0, +ls.sc || 0));
  }
  function readPending() {
    var P = prefs(), at = +P.readNowAt || 0;
    return !!(at && at > readTimes() && (+P.readStopAt || 0) < at);
  }
  function pollLive() {
    if (remote.mode !== 'kv' || !remote.key) return;
    livePolled = Date.now();
    var was = readPending();
    fetch(Core.HELPER + 'signal?key=' + encodeURIComponent(remote.key), { cache: 'no-store' }).then(function (r) { return r.json(); }).then(function (j) {
      liveStat = j && j.status ? j.status : null;
      var now = readPending();
      try { renderSideMe(); if (typeof renderDJLists === 'function' && !$('view-home').hidden) renderDJLists(); } catch (e) {}
      if (was && !now) kvPull().then(function () { try { renderSideMe(); } catch (e) {} }); // read finished: fetch the results
    }).catch(function () {});
  }
  setInterval(function () {
    if (document.hidden) return;
    if (Date.now() - livePolled >= (readPending() ? 3000 : 60000)) pollLive();
  }, 1000);
  setTimeout(pollLive, 800);
  function readNowBtn() {
    var P = prefs(), at = +P.readNowAt || 0, stopAt = +P.readStopAt || 0, m = mirrorRec() || {}, ls = liveStat || {};
    var readAt = readTimes(), pending = readPending();
    // the computer's note counts only when it is about this tap
    var rd = ls.reading && +ls.tap >= at - 5000 ? ls.reading : (m.reading && m.reading.since && Date.parse(m.reading.since) >= at - 5000 ? m.reading : null);
    var bad = rd && (rd.state === 'failed' || rd.state === 'offline');
    var busy = pending && !bad, reading = rd && rd.state === 'reading';
    var wrap = el('div', 'read-now' + (rd ? ' rn-' + rd.state : ''));
    var b = el('button', 'ghost scan' + (busy ? ' busy' : ''), busy ? (reading ? 'Scanning your libraries…' : 'Scan queued…') : 'Scan my libraries now'); b.type = 'button';
    if (busy) { b.disabled = true; b.setAttribute('aria-busy', 'true'); b.insertBefore(el('span', 'spin'), b.firstChild); }
    else b.addEventListener('click', function () { setPrefs({ readNowAt: Date.now() }); renderSideMe(); if (typeof renderDJLists === 'function') renderDJLists(); setTimeout(pollLive, 2500); });
    wrap.appendChild(b);
    if (busy) {
      var stop = el('button', 'linkish', 'Stop'); stop.type = 'button';
      stop.addEventListener('click', function () { setPrefs({ readStopAt: Date.now() }); renderSideMe(); if (typeof renderDJLists === 'function') renderDJLists(); setTimeout(pollLive, 2500); });
      wrap.appendChild(stop);
    }
    var age = Date.now() - at, say;
    if (pending && rd) say = rd.say;
    else if (pending && age < 20000) say = 'Sending the request to your computer…';
    else if (pending && age < 90000) say = 'Waiting for your computer to pick it up…';
    else if (pending) say = 'Your computer hasn’t picked this up. Check that the laptop is awake and Chrome is open, or tap Stop.';
    else if (stopAt && stopAt > at - 1 && stopAt > readAt) say = 'Stopped. Nothing is being scanned. Tap again whenever you like.';
    else if (readAt) { var fin = Math.max(readAt, +ls.last || 0), fd = new Date(fin); say = (at && readAt > at && Date.now() - fin < 10 * 60000 ? 'Done. ' : '') + 'Last scanned: ' + fd.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }) + ' ' + fd.toLocaleDateString() + '.'; } // when it finished (Dec 5)
    if (say) wrap.appendChild(el('p', 'hint' + (bad || (pending && !rd && age >= 90000) ? ' warn' : ''), say));
    return wrap;
  }
  setInterval(renderSideMe, 6000); setTimeout(renderSideMe, 300); setTimeout(renderSideMe, 2500);
  /* ---------- tours: the phone welcome runs once on its own; the desktop tour starts from Guide & tour ---------- */
  var TOUR_PHONE = [
    ['Every platform. One crate.', 'Find a track anywhere, keep it, and Clean Crate carries it the rest of the way: your library, your crate, the cheapest lossless copy, your DJ folder.'],
    ['Your weekly dig', 'Every Sunday, new tracks picked from your sound. Keep or skip each one while you’re out; keeping adds it to your library and your crate.'],
    ['Crate → buy', 'Your crate prices every track across the stores. Add to carts in one tap; Clean Crate files what you download.'],
    ['The desktop does the heavy lifting', 'Set prep, file checks and your DJ software live in the desktop app, where Clean Crate connects to your music folders.']];
  var TOUR_DESK = [
    ['home', 'Home', 'What needs you, your crate at a glance, and your collection health on the right.'],
    ['weekly', 'Weekly dig', 'Every Sunday, new tracks from your sound. Keep or skip; what you keep lands in your library and crate, priced.'],
    ['dig', 'Find a track', 'Search once, see every store: cheapest lossless copy, free downloads from the artist, Apple Music, vinyl.'],
    ['crate', 'Crate', 'Everything you want, priced. Upgrades and streaming-only tracks wait here until a good copy is in your folders.'],
    ['sets', 'Sets', 'Build a set that mixes (key and BPM) and send it to your DJ software.']];
  var tourState = null;
  function tourShow() {
    var T = tourState, list = T.desk ? TOUR_DESK : TOUR_PHONE, st = list[T.i];
    $('tour').hidden = false; $('tour').classList.toggle('anchored', T.desk);
    $('tour-step').textContent = (T.desk ? 'Tour' : 'Welcome') + ' · step ' + (T.i + 1) + ' of ' + list.length;
    $('tour-title').textContent = T.desk ? st[1] : st[0];
    $('tour-text').textContent = T.desk ? st[2] : st[1];
    $('tour-back').hidden = T.i === 0;
    $('tour-next').textContent = T.i === list.length - 1 ? 'Done' : 'Next';
    var dots = $('tour-dots'); dots.textContent = ''; list.forEach(function (_, n) { dots.appendChild(el('span', n === T.i ? 'on' : '')); });
    var card = $('tour-card'); card.style.left = card.style.top = '';
    if (T.desk) {
      var tab = document.querySelector('.tab[data-view="' + st[0] + '"]');
      if (tab) { var r = tab.getBoundingClientRect(); card.style.left = (r.right + 18) + 'px'; card.style.top = Math.max(30, r.top - 20) + 'px'; }
      show(st[0]);
    }
    $('tour-next').focus();
  }
  function tourStart(desk) { tourState = { desk: desk, i: 0 }; tourShow(); }
  function tourEnd() { $('tour').hidden = true; tourState = null; lsSet(desk() ? 'cc-tour-desk' : 'cc-tour-phone', '1'); }
  function desk() { return window.matchMedia('(min-width: 1024px)').matches; }
  $('tour-next').addEventListener('click', function () { var n = (tourState.desk ? TOUR_DESK : TOUR_PHONE).length; if (tourState.i >= n - 1) tourEnd(); else { tourState.i++; tourShow(); } });
  $('tour-back').addEventListener('click', function () { if (tourState.i > 0) { tourState.i--; tourShow(); } });
  $('tour-skip').addEventListener('click', tourEnd);
  $('guide-tour').addEventListener('click', function () { tourStart(true); });
  document.addEventListener('keydown', function (e) { if (e.key === 'Escape' && tourState) tourEnd(); });
  if (!desk() && !lsGet('cc-tour-phone')) setTimeout(function () { tourStart(false); }, 600);

  var startView = location.hash.slice(1);
  show(VIEWS.indexOf(startView) >= 0 ? startView : 'home', false);
  initStore();
})();
