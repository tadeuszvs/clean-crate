package main

// Set prep: sets built in the app (crate records with kind "set") are sent to his DJ software.
//   - Rekordbox: the set becomes a playlist in rekordbox.xml under "Clean Crate Sets" (rekordbox xml in
//     the browser → right-click the set → Import Playlist). Tracks Rekordbox already has keep their cues.
//   - Serato: a crate "Clean Crate › <set>" in Music\_Serato_\Subcrates (shows after Serato restarts).
//   - VirtualDJ: a playlist in Documents\VirtualDJ\Playlists.
//   - Everything else (Traktor, Engine DJ, djay): _Clean Crate\Sets\<set>.m3u8, which they all import.
// Exports only add files; nothing in the DJ software's own library is changed.

import (
	"bytes"
	"encoding/binary"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"time"
	"unicode/utf16"
)

type djSet struct {
	ID, Name string
	Fulls    []string
	Names    []string
	Missing  []string
}

func setFileName(s string) string {
	s = safeName(s)
	if len(s) > 80 {
		s = strings.TrimRight(s[:80], ". ")
	}
	if s == "" {
		s = "Set"
	}
	return s
}

// liveSets: every set the app holds that hasn't been removed, with its tracks found on disk.
func liveSets(items []map[string]any) []djSet {
	var out []djSet
	for _, i := range items {
		if str(i["kind"]) != "set" || i["removed"] == true {
			continue
		}
		s := djSet{ID: str(i["id"]), Name: str(i["name"])}
		if s.Name == "" {
			s.Name = "Set"
		}
		tr, _ := i["tracks"].([]any)
		for _, x := range tr {
			m, _ := x.(map[string]any)
			full := ""
			if str(m["r"]) != "" {
				full, _ = resolveLow(str(m["r"]), nil)
			}
			if full == "" && str(m["p"]) != "" { // a Rekordbox track that lives outside the DJ folders
				if fi, err := os.Stat(filepath.FromSlash(str(m["p"]))); err == nil && !fi.IsDir() {
					full = filepath.FromSlash(str(m["p"]))
				}
			}
			if full == "" {
				s.Missing = append(s.Missing, str(m["q"]))
				continue
			}
			s.Fulls = append(s.Fulls, full)
			s.Names = append(s.Names, str(m["q"]))
		}
		out = append(out, s)
	}
	return out
}

func setsPending(items []map[string]any) bool {
	for _, i := range items {
		if str(i["kind"]) == "set" && i["removed"] != true && num(i["exportReq"]) > num(i["exported"]) {
			return true
		}
	}
	return false
}

// serato crate: "vrsn" then one "otrk" (holding "ptrk" = path without the drive letter) per track.
func seratoTag(tag string, body []byte) []byte {
	var b bytes.Buffer
	b.WriteString(tag)
	binary.Write(&b, binary.BigEndian, uint32(len(body)))
	b.Write(body)
	return b.Bytes()
}

func utf16be(s string) []byte {
	u := utf16.Encode([]rune(s))
	b := make([]byte, len(u)*2)
	for k, c := range u {
		binary.BigEndian.PutUint16(b[k*2:], c)
	}
	return b
}

func seratoCrate(fulls []string) []byte {
	var b bytes.Buffer
	b.Write(seratoTag("vrsn", utf16be("1.0/Serato ScratchLive Crate")))
	for _, f := range fulls {
		p := filepath.ToSlash(f)
		if len(p) > 2 && p[1] == ':' {
			p = p[2:]
		}
		p = strings.TrimPrefix(p, "/")
		b.Write(seratoTag("otrk", seratoTag("ptrk", utf16be(p))))
	}
	return b.Bytes()
}

func m3u(s djSet) string {
	var b strings.Builder
	b.WriteString("#EXTM3U\r\n")
	for k, f := range s.Fulls {
		fmt.Fprintf(&b, "#EXTINF:-1,%s\r\n%s\r\n", s.Names[k], f)
	}
	return b.String()
}

// setsPatch writes every set the app asked to send, and reports back what was written.
func setsPatch(items []map[string]any, patches map[string]map[string]any) {
	if cfg.Assets == "" || !setsPending(items) {
		return
	}
	h, _ := os.UserHomeDir()
	dj := prefStr(items, "dj", "rekordbox")
	byID := map[string]map[string]any{}
	for _, i := range items {
		byID[str(i["id"])] = i
	}
	for _, s := range liveSets(items) {
		i := byID[s.ID]
		if num(i["exportReq"]) <= num(i["exported"]) {
			continue
		}
		name := setFileName(s.Name)
		info := map[string]any{"tracks": len(s.Fulls), "missing": s.Missing}
		if !cfg.DryRun {
			dir := filepath.Join(cfg.Assets, "_Clean Crate", "Sets")
			os.MkdirAll(dir, 0o755)
			p := filepath.Join(dir, name+".m3u8")
			if os.WriteFile(p, []byte(m3u(s)), 0o644) == nil {
				info["m3u"] = p
			}
			if sd := filepath.Join(h, "Music", "_Serato_"); isDir(sd) {
				sub := filepath.Join(sd, "Subcrates")
				os.MkdirAll(sub, 0o755)
				parent := filepath.Join(sub, "Clean Crate.crate")
				if _, err := os.Stat(parent); err != nil {
					os.WriteFile(parent, seratoCrate(nil), 0o644)
				}
				if os.WriteFile(filepath.Join(sub, "Clean Crate%%"+name+".crate"), seratoCrate(s.Fulls), 0o644) == nil {
					info["serato"] = true
				}
			}
			if vd := filepath.Join(h, "Documents", "VirtualDJ", "Playlists"); isDir(vd) {
				if os.WriteFile(filepath.Join(vd, "Clean Crate - "+name+".m3u"), []byte(m3u(s)), 0o644) == nil {
					info["virtualdj"] = true
				}
			}
		}
		info["rekordbox"] = dj == "rekordbox"
		patches[s.ID] = map[string]any{"exported": i["exportReq"], "exportedAt": time.Now().UTC().Format(time.RFC3339), "exportInfo": info}
	}
}

func isDir(p string) bool { fi, err := os.Stat(p); return err == nil && fi.IsDir() }
