# Clean Crate Companion (Windows)

A free background helper for the computer that holds the music library. Every minute it looks in
Downloads for new crate tracks (Beatport/Bandcamp purchases, free downloads), checks quality,
converts WAV/AIFF to FLAC, files them by genre into `Rekordbox Assets`, sends the low-quality copy
they replace to the Recycle Bin, marks the track as in the library, and queues it for Rekordbox.
Files that aren't crate tracks are never touched. Status: http://127.0.0.1:47823 and
`Rekordbox Assets/_Clean Crate/companion-status.json`.

Install: put `CleanCrateCompanion.exe`, `ffmpeg.exe`, `ffprobe.exe` and `pair.txt` (your Clean Crate
sync link) in one folder and double-click the exe. It installs to `%LOCALAPPDATA%\CleanCrate` and
starts with Windows.

Build: `GOOS=windows GOARCH=amd64 go build -trimpath -ldflags "-H windowsgui -s -w" -o CleanCrateCompanion.exe .`
Test: `go test ./...` (needs ffmpeg).
