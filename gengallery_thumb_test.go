package main

import (
	"bytes"
	"image"
	"image/color"
	"image/draw"
	"image/png"
	"os"
	"path/filepath"
	"testing"
	"time"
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

// slowImg прячет настоящий тип, чтобы genDIB пошёл медленным путём
type slowImg struct{ image.Image }

// быстрый путь genDIB даёт те же байты, что и поточечный, в том числе у вырезки с ненулевым началом
func TestGenDIBFast(t *testing.T) {
	n := image.NewNRGBA(image.Rect(0, 0, 9, 7))
	for i := range n.Pix {
		n.Pix[i] = uint8(i*37 + i/5)
	}
	solid := image.NewRGBA(n.Rect)
	draw.Draw(solid, solid.Rect, image.White, image.Point{}, draw.Src)
	draw.Draw(solid, solid.Rect, n, image.Point{}, draw.Over)
	semi := image.NewRGBA(n.Rect)
	draw.Draw(semi, semi.Rect, n, image.Point{}, draw.Src)
	r := image.Rect(2, 1, 8, 6)
	for i, m := range []image.Image{n, solid, semi, n.SubImage(r), solid.SubImage(r), image.NewGray(n.Rect)} {
		if !bytes.Equal(genDIB(m), genDIB(slowImg{m})) {
			t.Errorf("картинка %d: байты разошлись", i)
		}
	}
	big := image.NewNRGBA(image.Rect(0, 0, 3000, 2000))
	t0 := time.Now()
	genDIB(big)
	fast := time.Since(t0)
	t0 = time.Now()
	genDIB(slowImg{big})
	t.Logf("6 Мп: %v вместо %v", fast, time.Since(t0))
}
