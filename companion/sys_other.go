//go:build !windows

package main

import (
	"log"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"syscall"
	"time"
)

func appDataDir() string {
	if d := os.Getenv("CC_HOME"); d != "" {
		return d
	}
	h, _ := os.UserHomeDir()
	return filepath.Join(h, ".cleancrate")
}
func run(bin string, args ...string) ([]byte, error) { return exec.Command(bin, args...).Output() }

// ffmpeg: a copy next to the companion (bundled) first, then the one installed on the system
func ffmpegBin() string  { return toolBin("ffmpeg") }
func ffprobeBin() string { return toolBin("ffprobe") }
func toolBin(name string) string {
	if p := filepath.Join(dataDir, "bin", name); fileExists(p) {
		return p
	}
	for _, d := range []string{"/opt/homebrew/bin", "/usr/local/bin", "/usr/bin"} { // apps started at login don't get the shell's PATH
		if p := filepath.Join(d, name); fileExists(p) {
			return p
		}
	}
	return name
}
func fileExists(p string) bool { _, err := os.Stat(p); return err == nil }

// notify: a dialog on macOS, a desktop notification on Linux (Dec 5: Mac and Linux companions)
func notify(msg string) {
	log.Println(msg)
	if runtime.GOOS == "darwin" {
		exec.Command("osascript", "-e", `display dialog "`+strings.ReplaceAll(msg, `"`, `'`)+`" with title "Clean Crate" buttons {"OK"} default button "OK"`).Start()
		return
	}
	exec.Command("notify-send", "Clean Crate", msg).Start()
}

// installIfNeeded (Mac and Linux, Dec 5): when started from anywhere but its home folder
// (~/.cleancrate/bin), copy itself (and ffmpeg/ffprobe if they sit next to it) there, set it to
// start at login, start that copy and quit. The running copy opens the setup page.
func installIfNeeded() bool {
	exe, err := os.Executable()
	if err != nil {
		return false
	}
	exe, _ = filepath.EvalSymlinks(exe)
	bin := filepath.Join(dataDir, "bin")
	if filepath.Dir(exe) == bin {
		return false
	}
	if req, err := http.NewRequest("GET", "http://127.0.0.1:47823/quit", nil); err == nil { // stop an older running copy
		req.Header.Set("X-Clean-Crate", "quit")
		(&http.Client{Timeout: 3 * time.Second}).Do(req)
	}
	time.Sleep(1500 * time.Millisecond)
	os.MkdirAll(bin, 0o755)
	dst := filepath.Join(bin, "clean-crate-companion")
	src := filepath.Dir(exe)
	for _, f := range [][2]string{{exe, dst}, {filepath.Join(src, "ffmpeg"), filepath.Join(bin, "ffmpeg")}, {filepath.Join(src, "ffprobe"), filepath.Join(bin, "ffprobe")}} {
		if !fileExists(f[0]) {
			continue
		}
		if err := copyFile(f[0], f[1]); err != nil {
			notify("Couldn't install Clean Crate Companion: " + err.Error())
			return true
		}
		os.Chmod(f[1], 0o755)
	}
	if runtime.GOOS == "darwin" {
		exec.Command("xattr", "-dr", "com.apple.quarantine", bin).Run()
		home, _ := os.UserHomeDir()
		pl := filepath.Join(home, "Library", "LaunchAgents", "com.cleancrate.companion.plist")
		os.MkdirAll(filepath.Dir(pl), 0o755)
		os.WriteFile(pl, []byte(`<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>Label</key><string>com.cleancrate.companion</string>
<key>ProgramArguments</key><array><string>`+dst+`</string></array>
<key>RunAtLoad</key><true/>
</dict></plist>
`), 0o644)
	} else {
		cfgDir := os.Getenv("XDG_CONFIG_HOME")
		if cfgDir == "" {
			home, _ := os.UserHomeDir()
			cfgDir = filepath.Join(home, ".config")
		}
		ad := filepath.Join(cfgDir, "autostart")
		os.MkdirAll(ad, 0o755)
		os.WriteFile(filepath.Join(ad, "clean-crate-companion.desktop"), []byte("[Desktop Entry]\nType=Application\nName=Clean Crate Companion\nExec="+dst+"\nX-GNOME-Autostart-enabled=true\nNoDisplay=true\n"), 0o644)
	}
	cmd := exec.Command(dst)
	cmd.SysProcAttr = &syscall.SysProcAttr{Setsid: true} // keeps running after this window closes
	if err := cmd.Start(); err != nil {
		notify("Installed, but couldn't start: " + err.Error())
		return true
	}
	if toolBin("ffmpeg") == "ffmpeg" && !inPath("ffmpeg") {
		if runtime.GOOS == "darwin" {
			notify("Clean Crate Companion is running. One more thing: it needs ffmpeg to check audio quality. Install it with Homebrew: brew install ffmpeg")
		} else {
			notify("Clean Crate Companion is running. One more thing: it needs ffmpeg to check audio quality. Install it with your package manager, e.g. sudo apt install ffmpeg")
		}
	}
	return true
}

func inPath(name string) bool { _, err := exec.LookPath(name); return err == nil }

// recycle: outside Windows, move into the data folder's trash.
func recycle(path string) error {
	d := filepath.Join(dataDir, "trash")
	os.MkdirAll(d, 0o755)
	return os.Rename(path, filepath.Join(d, filepath.Base(path)))
}

func checkUpdate() {}

func openBrowser(u string) {
	if runtime.GOOS == "darwin" {
		exec.Command("open", u).Start()
		return
	}
	exec.Command("xdg-open", u).Start()
}
