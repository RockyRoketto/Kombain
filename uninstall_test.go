package main

import (
	"os"
	"path/filepath"
	"testing"
)

func TestUninstallFilesKeepsGallery(t *testing.T) {
	put := func(p string) string {
		os.MkdirAll(filepath.Dir(p), 0o755)
		if err := os.WriteFile(p, []byte("x"), 0o644); err != nil {
			t.Fatal(err)
		}
		return p
	}
	// папка ИИ по умолчанию внутри data; выбранная человеком — внутри папки программы
	for _, inInstall := range []bool{false, true} {
		base := t.TempDir()
		data, install := filepath.Join(base, "data"), filepath.Join(base, "install")
		ai := filepath.Join(data, "ai")
		if inInstall {
			ai = filepath.Join(install, "ai")
		}
		gallery := filepath.Join(ai, "gallery")
		keep := []string{put(filepath.Join(gallery, "2026-01", "a.png")), put(filepath.Join(gallery, "2026-01", "a.json"))}
		gone := []string{
			put(filepath.Join(gallery, ".thumbs", "t.jpg")),
			put(filepath.Join(ai, "models", "checkpoints", "m.gguf")),
			put(filepath.Join(ai, "refs", "r.png")),
			put(filepath.Join(ai, "catalog.json")),
			put(filepath.Join(data, "ffmpeg", "ffmpeg.exe")),
			put(filepath.Join(data, "settings.json")),
			put(filepath.Join(install, "Konvertor.exe")),
		}
		if kept := uninstallFiles(data, install, gallery); kept != gallery {
			t.Fatalf("kept %q", kept)
		}
		for _, p := range keep {
			if !fileExists(p) {
				t.Errorf("gallery file removed: %s", p)
			}
		}
		for _, p := range gone {
			if fileExists(p) {
				t.Errorf("left: %s", p)
			}
		}
	}
}

func TestUninstallFilesEmptyGallery(t *testing.T) {
	base := t.TempDir()
	data := filepath.Join(base, "data")
	gallery := filepath.Join(data, "ai", "gallery")
	os.MkdirAll(filepath.Join(gallery, "2026-01"), 0o755)
	if kept := uninstallFiles(data, filepath.Join(base, "install"), gallery); kept != "" || dirExists(data) {
		t.Errorf("kept %q, data exists %v", kept, dirExists(data))
	}
}
