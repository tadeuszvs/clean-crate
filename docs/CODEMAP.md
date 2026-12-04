# Clean Crate code map

Where to look when something goes wrong. Five parts run together:

| Part | Where it runs | Files |
|---|---|---|
| **App** (what he sees) | GitHub Pages, phone + desktop | `app.js`, `index.src.html` → `node build.js` → `index.html` |
| **Worker** (server, runs without the app open) | Cloudflare | `worker/lookup.js` + `core.js` + `lookup-item.js` → `worker/dist.js` |
| **Companion** (the brain on his PC) | Windows, `CleanCrateCompanion.exe` | `companion/*.go` |
| **Extension** (the hands in Chrome) | Laptop Chrome | `extension/background.js` (scheduling), `extension/actions.js` (what happens on each site) |
| **Shared lookup** | app + worker | `lookup-item.js` (finding the exact song in stores, free-link rules) |

## Symptom → where to look

| Symptom | Look at |
|---|---|
| A song was added / liked / playlisted somewhere it shouldn't be | `companion/todo.go` `buildTodo` — **the gatekeeper** (`inPreferred`) decides every library action. Log: `_Clean Crate/library-actions.csv` |
| A song showed up in the crate that shouldn't be there | Where it came from is the record's `from`: `soundcloud like` / `apple music playlist` / `soundcloud playlist` → `worker/lookup.js` (syncLikes, syncApple, syncScPlaylists); `DJ playlist` records (`djList`) → `companion/djlists.go`; `upgrade` / `streaming` → `companion/streaming.go`; `library check` → `companion/mirror.go` |
| A window or tab popped up | `extension/background.js` — `openWindow` (only when he's away: `idleState`) and `openTab` (Clean Crate's own minimized window) |
| An action on a site failed or did the wrong thing | `extension/actions.js` (one function per site action); results in `_Clean Crate/extension-log.json` |
| Which songs are where | `_Clean Crate/cross-reference.txt` (written by `companion/mirror.go` `writeCrossref`) |
| Library reads (Apple library, SC likes, DJ playlists) | `extension/actions.js` `ccReadAppleLibrary` / `ccReadScLikes` / `ccReadApplePlaylist`; scheduled in `companion/todo.go` `fullTodo`; stored as `library-*.json` in the companion data folder |
| Undoing a mistake | `_Clean Crate/undo.json` → `companion/undo.go` |
| Prices, free downloads, store matches | `lookup-item.js`, `worker/lookup.js` (`searchAll`, `crateLookup`); free downloads in `extension/background.js` `freeDownload` |
| Weekly dig picks | `worker/lookup.js` (`soundOf`, `scoreCand`) |
| Rekordbox / Serato / Traktor / VirtualDJ | `companion/rekordbox.go`, `djsources.go`, `sets.go`, `playlists.go` |
| Files, quality, strays, keys | `companion/scan.go`, `quality.go`, `strays.go`, `keydetect.go`, `library.go` |
| Home screen, Collection health, crate view, budget | `app.js`: `renderStart`, `renderHealth`, `renderCrate`, `budgetCard`, `renderDJLists`, `renderSound` |

## Settings (the `__prefs` record, edited in the app)

`order` (preferred library first), `djLists` {picked, apple: [playlist names], scLikes}, `budget`, `sound`, `dj`, `playlists`, `mirror`.

## Deploying

- App: `node build.js && npm test`, push → GitHub Pages.
- Worker: paste `worker/dist.js` in the Cloudflare editor (see the to-do doc for the steps).
- Companion: build the .exe, copy it over the old one; it restarts itself.
- Extension: copy the files into the extension folder; it reloads itself.
