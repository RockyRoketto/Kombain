package main

import (
	"bytes"
	"image"
	"image/color"
	"image/png"
	"os"
	"path/filepath"
	"testing"
)

// одинаковые имена в разных месяцах — разные миниатюры; миниатюры прежнего вида убираются
func TestGenThumbPerMonth(t *testing.T) {
	t.Setenv("LOCALAPPDATA", t.TempDir())
	root := genGalleryRoot()
	old := filepath.Join(root, ".thumbs", "a.jpg")
	os.MkdirAll(filepath.Dir(old), 0o755)
	os.WriteFile(old, []byte("x"), 0o644)
	var paths []string
	for i, month := range []string{"2026-01", "2026-02"} {
		img := image.NewNRGBA(image.Rect(0, 0, 8, 8))
		for y := 0; y < 8; y++ {
			for x := 0; x < 8; x++ {
				img.Set(x, y, color.NRGBA{uint8(255 * i), 0, 0, 255})
			}
		}
		var b bytes.Buffer
		png.Encode(&b, img)
		p := filepath.Join(root, month, "a.png")
		os.MkdirAll(filepath.Dir(p), 0o755)
		os.WriteFile(p, b.Bytes(), 0o644)
		paths = append(paths, p)
	}
	first, err := genThumb(paths[0])
	if err != nil {
		t.Fatal(err)
	}
	second, err := genThumb(paths[1])
	if err != nil || bytes.Equal(first, second) || genThumbPath(paths[0]) == genThumbPath(paths[1]) {
		t.Fatal("миниатюра общая", err)
	}
	genGalleryAll(root)
	if fileExists(old) || !fileExists(genThumbPath(paths[0])) {
		t.Error("уборка миниатюр")
	}
}
