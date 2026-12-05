/* Clean Crate lookup rules shared by the page and the helper (Dec 3, 2026): turning a store search into a
   crate track (cheapest official lossless copy, free downloads only from the artist or label, Apple AAC as the
   last resort). The page runs it when it's open; the helper runs the same code for songs added while no page
   is open, so new crate songs get priced in the background. Needs Core. */
(function (root) {
  'use strict';
  var Core = root.Core;
  function nTok(x) { return String(x || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]/g, ''); }
  function officialUrl(url, i) {
    var u; try { u = new URL(url); } catch (e) { return false; }
    var host = u.hostname.replace(/^www\./, ''), seg = u.pathname.split('/').filter(Boolean)[0] || '';
    var who = /bandcamp\.com$/.test(host) ? host.split('.')[0] : /^(soundcloud\.com|hypeddit\.com|on\.soundcloud\.com|toneden\.io|backstaged\.io|droploud\.net)$/.test(host) ? seg : null;
    if (who === null) return true; // stores (Beatport, Qobuz, Apple), label smart links (lnk.to, ffm.to), label sites
    if (/unofficial|fanpage|fan-page|archive|reupload|re-upload/i.test(who)) return false;
    var w = nTok(who); if (w.length < 3) return false;
    var src = (i.artist || '') + ',' + (i.q || '').split(' - ')[0] + ',' + (i.title || '');
    var mix = (String(i.q || '').match(/\(([^)]*?)\s+(remix|edit|bootleg|dub|flip|vip|rework|refix)\)/i) || [])[1] || '';
    return (src + ',' + mix).split(/,|&| x | and | feat\.? | ft\.? |\//i).map(nTok).filter(function (a) { return a.length >= 3; })
      .some(function (a) { return w.indexOf(a) >= 0 || a.indexOf(w) >= 0; });
  }
  // Smart links (ffm.to, smarturl.it, fanlink.to…) only point to stores and streaming services: never a free file.
  var SMART_LINK = /(^|\.)(ffm\.to|smarturl\.it|fanlink\.to|lnk\.to|linktr\.ee|show\.co|found\.ee|song\.link|odesli\.co|distrokid\.com|hypeurl\.co|orcd\.co|ditto\.fm|onerpm\.link)$/i;
  function smartLink(url) { try { return SMART_LINK.test(new URL(url).hostname.replace(/^www\./, '')); } catch (e) { return false; } }
  function officialFree(i) {
    var b = i.best; if (!b || !b.free || !b.url) return false;
    if (smartLink(b.url)) return false;
    if (!(b.match === 'exact' || b.match === 'same song')) return false;
    return officialUrl(b.url, i);
  }
  function cleanQuery(q) {
    var s = String(q || '');
    s = s.replace(/https?:\/\/\S+|discord\.gg\/\S+/gi, ' ');
    s = s.replace(/[\(\[][^\)\]]*(prod|produced|official|video|audio|visualizer|lyric|cdq|hq|remaster|free ?d(own)?l(oad)?|out now|leak)[^\)\]]*[\)\]]/gi, ' ');
    s = s.replace(/\b(prod(\.|uced)?( by)?|produced by)\s+[^\-–—\(\[]*$/i, ' ');
    s = s.replace(/\(?\s*free (download|dl)\s*\)?|\bcdq\b|\bhq\b/gi, ' ');
    s = s.replace(/[*+#~|•✧･ﾟ:]+/g, ' ').replace(/[\u{1F000}-\u{1FAFF}\u{2600}-\u{27BF}]/gu, ' ');
    s = s.replace(/^\s*\d{1,2}\s*[-.]?\s+(?=\S)/, '').replace(/["“”]/g, '');
    s = s.replace(/\s+([\-–—])\s+/, ' - ').replace(/\s{2,}/g, ' ').trim();
    return s.length >= 3 ? s : String(q || '');
  }
  function simpleQuery(q) {
    var parts = String(q).split(/\s+[-–—]\s+/);
    if (parts.length < 2) return null;
    var artist = parts[0].split(/\s*,\s*|\s+&\s+|\s+x\s+|\s+and\s+|\s+feat\.?\s+|\s+ft\.?\s+|\s+vs\.?\s+|\s+with\s+/i)[0].trim();
    var title = parts.slice(1).join(' - ').replace(/[\(\[]\s*(feat|ft|with)\.?[^\)\]]*[\)\]]/gi, ' ').replace(/\s+(feat|ft)\.?\s+.*$/i, '').replace(/\s{2,}/g, ' ').trim();
    var sq = artist + ' - ' + title;
    return sq !== q && artist && title ? sq : null;
  }
  function storeHit(data) {
    var src = data && data.sources || {};
    return ['beatport', 'bandcamp'].some(function (k) { return ((src[k] && src[k].items) || []).some(function (i) { return i.match === 'exact' || i.match === 'same song'; }); });
  }
  function withSimpleRetry(q, data, fetchHelper) {
    var sq = simpleQuery(q);
    if (!data || !sq || storeHit(data)) return data;
    return fetchHelper(sq).then(function (alt) {
      if (!alt || !alt.sources) return data;
      ['beatport', 'bandcamp', 'qobuz'].forEach(function (k) {
        var mine = data.sources[k], theirs = alt.sources[k];
        if (theirs && theirs.items && theirs.items.length && !((mine && mine.items) || []).some(function (i) { return i.match === 'exact' || i.match === 'same song'; })) data.sources[k] = theirs;
      });
      return data;
    }, function () { return data; });
  }
  // SoundCloud uploads are often titled "Song - Artist" (Faneto - Chief Keef): when nothing is found,
  // try the other way round before calling it SoundCloud-only (Dec 4).
  function withSwapRetry(q, data, fetchHelper) {
    var m = /^(.+?)\s+[-–—]\s+(.+)$/.exec(q || '');
    if (!data || !m || storeHit(data)) return data;
    return fetchHelper(m[2] + ' - ' + m[1]).then(function (alt) {
      if (alt && alt.sources && storeHit(alt)) { alt.swapped = true; return alt; }
      return data;
    }, function () { return data; });
  }
  function applyLookup(item, data, apple) {
    var vm = Core.viewModel(data, apple);
    item.checkedAt = Date.now();
    if (!data) { item.found = 'error'; return vm; }
    var hasLossless = vm.rows.some(function (r) { return !r.none && r.lossless; });
    item.found = vm.best || hasLossless ? 'ok' : 'none';
    var b = data.best;
    item.best = b ? { store: Core.storeName(b.store), url: b.url, free: !!b.free, price: b.price ? b.price.display : null, priceValue: b.free ? 0 : (b.price && (!b.price.currency || b.price.currency === 'USD') ? b.price.value : null), quality: b.quality || null, match: b.match } : null;
    if (item.best && (item.best.free ? !officialFree(item) : !officialUrl(item.best.url, item))) {
      /* The pick is a re-upload or resale by someone other than the artist or label: point at the cheapest real store copy instead. */
      item.unofficialFree = item.best.url;
      var paid = vm.rows.filter(function (r) { return !r.none && !r.free && r.lossless && r.url && r.price && (r.match === 'exact' || r.match === 'same song') && officialUrl(r.url, item); })
        .map(function (r) { var v = parseFloat(String(r.price).replace(/[^0-9.]/g, '')); return { r: r, v: isNaN(v) ? 99 : v }; }).sort(function (a, c) { return a.v - c.v; })[0];
      item.best = paid ? { store: paid.r.store, url: paid.r.url, free: false, price: paid.r.price, priceValue: /^\$/.test(paid.r.price) ? paid.v : null, quality: paid.r.detail || null, match: paid.r.match } : null;
      hasLossless = !!paid;
      item.found = paid ? 'ok' : 'none';
    }
    item.freeOk = !!(item.best && item.best.free);
    if (!item.best && !hasLossless) {
      /* Best version available: no lossless anywhere, so point at the store copy (Apple AAC 256 kbps). */
      var lossy = vm.rows.filter(function (r) { return !r.none && !r.sc && !r.lossless && r.url && r.price && (r.match === 'exact' || r.match === 'same song'); })[0];
      if (lossy) {
        var pv = parseFloat(String(lossy.price).replace(/[^0-9.]/g, ''));
        item.best = { store: lossy.store, url: lossy.url, free: false, price: lossy.price, priceValue: isNaN(pv) ? null : pv, quality: 'AAC 256 kbps · best version available', match: lossy.match, lossy: true };
        item.found = 'ok';
      }
    }
    item.scOnly = item.found === 'none' && (vm.rows.some(function (r) { return r.sc && (r.match === 'exact' || r.match === 'same song'); }) || /^sc\d+$/.test(item.id));
    if (!item.best && hasLossless) {
      var r0 = vm.rows.filter(function (r) { return !r.none && r.lossless; })[0];
      item.lead = { store: r0.store, url: r0.url };
    } else item.lead = null;
    if (!vm.facts && data.best && data.best.artist && data.best.title && !item.title) { item.title = data.best.title; item.artist = data.best.artist; }
    if (vm.facts) {
      item.title = vm.facts.title || item.title; item.artist = vm.facts.artist || item.artist;
      item.bpm = vm.facts.bpm || item.bpm || null;
      if (vm.facts.key) { var kd = Core.keyFromName(vm.facts.key); if (kd) { item.keyName = kd.name; item.camelot = kd.camelot; } }
      item.year = vm.facts.year || item.year || null;
    }
    return vm;
  }
  function sourcesFrom(vm) {
    return vm.rows.filter(function (r) { return !r.none; }).map(function (r) { return { store: r.store, title: r.title, artist: r.artist, url: r.url, page: r.page || null, sc: !!r.sc, price: r.price || null, free: !!r.free, lossless: !!r.lossless, match: r.match, detail: r.detail || null }; });
  }
  function lookupItem(item, fetchHelper, fetchJSON) {
    var q = cleanQuery(item.q);
    var helper = fetchHelper(q).catch(function () { return null; }).then(function (data) { return withSimpleRetry(q, data, fetchHelper); })
      .then(function (data) { return withSwapRetry(q, data, fetchHelper); });
    var apple = fetchJSON('https://itunes.apple.com/search?entity=song&limit=10&country=US&term=' + encodeURIComponent(q.replace(/\s+[-–—]\s+/, ' ')))
      .then(function (j) { return Core.appleItems(j, q); }).catch(function () { return []; });
    return Promise.all([helper, apple]).then(function (res) {
      var vm = applyLookup(item, res[0], res[1]);
      if (vm.facts && vm.facts.album && !item.album) item.album = vm.facts.album;
      if (vm.cover && !item.cover) item.cover = vm.cover;
      item.sources = sourcesFrom(vm);
      return item;
    });
  }
  var L = { nTok: nTok, officialUrl: officialUrl, officialFree: officialFree, cleanQuery: cleanQuery, simpleQuery: simpleQuery, storeHit: storeHit,
    withSimpleRetry: withSimpleRetry, withSwapRetry: withSwapRetry, applyLookup: applyLookup, sourcesFrom: sourcesFrom, lookupItem: lookupItem };
  root.LookupItem = L;
  if (typeof module !== 'undefined' && module.exports) module.exports = L;
})(typeof window !== 'undefined' ? window : globalThis);
