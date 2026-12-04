//go:build !windows

package main

import (
	"log"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
)

func appDataDir() string {
	if d := os.Getenv("CC_HOME"); d != "" {
		return d
	}
	h, _ := os.UserHomeDir()
	return filepath.Join(h, ".cleancrate")
}
func run(bin string, args ...string) ([]byte, error) { return exec.Command(bin, args...).Output() }
func ffmpegBin() string                              { return "ffmpeg" }
func ffprobeBin() string                             { return "ffprobe" }
func installIfNeeded() bool                          { return false }
func notify(msg string)                              { log.Println(msg) }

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
