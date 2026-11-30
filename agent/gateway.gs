/**
 * Clean Crate Drive gateway (Google Apps Script web app, runs as Tadeusz).
 * Lets the nightly cloud job put files into his synced Rekordbox folders and trash replaced copies,
 * without his Google login ever leaving Google. Every call needs the shared KEY (Script properties).
 * It only touches files under the two folders named in ROOTS.
 *
 * Setup: run setup() once (Allow), then Deploy → New deployment → Web app → Execute as: Me → Who has access: Anyone.
 * The GitHub secret GATEWAY is the web app URL with ?key=<KEY from the setup log> on the end.
 * Ops (POST JSON {key, op, ...}):
 *   ping                          -> {ok, roots:{main, bad}}
 *   session {root, path, mime}    -> {uploadUrl}  (PUT the bytes there; Google's resumable upload URL)
 *   exists  {root, path}          -> {exists, size}
 *   trash   {root, path}          -> {trashed}
 *   append  {root, path, text}    -> {ok}  (appends text to a small text file, creating it if needed)
 *   read    {root, path}          -> {text}
 *   list    {root, path}          -> {files:[names]}  (path = a folder)
 */
const ROOTS = { main: 'Rekordbox Assets', bad: 'Rekordbox Assets BADQUALITY' };

function doPost(e) {
  try {
    const b = JSON.parse(e.postData.contents);
    const props = PropertiesService.getScriptProperties();
    const key = b.key || (e.parameter && e.parameter.key);
    if (!key || key !== props.getProperty('KEY')) return out({ error: 'bad key' });
    if (b.op === 'ping') return out({ ok: true, roots: { main: rootFolder('main').getId(), bad: rootFolder('bad') ? rootFolder('bad').getId() : null } });
    const root = rootFolder(b.root || 'main');
    if (!root) return out({ error: 'folder not synced yet: ' + ROOTS[b.root || 'main'] });
    if (b.op === 'list') {
      const dir = walk(root, clean(b.path), false);
      const names = [];
      if (dir) { const fi = dir.getFiles(); while (fi.hasNext()) names.push(fi.next().getName()); }
      return out({ files: names });
    }
    const parts = clean(b.path);
    const name = parts.pop();
    if (b.op === 'session') {
      const folder = walk(root, parts, true);
      const r = UrlFetchApp.fetch('https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable&supportsAllDrives=true', {
        method: 'post', contentType: 'application/json; charset=UTF-8', muteHttpExceptions: true,
        headers: { Authorization: 'Bearer ' + ScriptApp.getOAuthToken(), 'X-Upload-Content-Type': b.mime || 'application/octet-stream' },
        payload: JSON.stringify({ name: name, parents: [folder.getId()] })
      });
      const loc = r.getHeaders()['Location'] || r.getHeaders()['location'];
      if (!loc) return out({ error: 'no upload url', status: r.getResponseCode(), body: r.getContentText().slice(0, 300) });
      return out({ uploadUrl: loc });
    }
    const folder = walk(root, parts, b.op === 'append');
    if (!folder) return out(b.op === 'exists' ? { exists: false } : { error: 'no such folder' });
    const it = folder.getFilesByName(name);
    const f = it.hasNext() ? it.next() : null;
    if (b.op === 'exists') return out({ exists: !!f, size: f ? f.getSize() : 0 });
    if (b.op === 'trash') { if (!f) return out({ trashed: false, missing: true }); f.setTrashed(true); return out({ trashed: true }); }
    if (b.op === 'read') return out({ text: f ? f.getBlob().getDataAsString() : '' });
    if (b.op === 'append') {
      if (f) f.setContent(f.getBlob().getDataAsString() + b.text); else folder.createFile(name, b.text, 'text/plain');
      return out({ ok: true });
    }
    return out({ error: 'unknown op' });
  } catch (err) {
    return out({ error: String(err && err.message || err) });
  }
}

function clean(path) {
  const parts = String(path || '').split('/').map(function (s) { return s.trim(); }).filter(Boolean);
  if (!parts.length || parts.some(function (s) { return s === '..' || s === '.'; })) throw new Error('bad path');
  return parts;
}
function walk(folder, parts, create) {
  for (var i = 0; i < parts.length; i++) {
    const it = folder.getFoldersByName(parts[i]);
    if (it.hasNext()) folder = it.next();
    else if (create) folder = folder.createFolder(parts[i]);
    else return null;
  }
  return folder;
}
function rootFolder(which) {
  const props = PropertiesService.getScriptProperties();
  const key = 'ROOT_' + which;
  const id = props.getProperty(key);
  if (id) { try { const f = DriveApp.getFolderById(id); if (!f.isTrashed()) return f; } catch (e) {} }
  const it = DriveApp.searchFolders('title = "' + ROOTS[which] + '" and trashed = false');
  while (it.hasNext()) {
    const f = it.next();
    if (f.getName() === ROOTS[which]) { props.setProperty(key, f.getId()); return f; }
  }
  return null;
}
function out(o) { return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON); }

/* Run once from the editor to see that everything is reachable (and to trigger the permission screen). */
function setup() {
  const props = PropertiesService.getScriptProperties();
  if (!props.getProperty('KEY')) props.setProperty('KEY', Utilities.getUuid().replace(/-/g, '') + Utilities.getUuid().replace(/-/g, ''));
  UrlFetchApp.fetch('https://www.googleapis.com/discovery/v1/apis/drive/v3/rest', { muteHttpExceptions: true });
  Logger.log('Folders found: ' + JSON.stringify({ 'Rekordbox Assets': !!rootFolder('main'), 'Rekordbox Assets BADQUALITY': !!rootFolder('bad') }));
  Logger.log('GATEWAY secret = <your web app URL>?key=' + props.getProperty('KEY'));
}
