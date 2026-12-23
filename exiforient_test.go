package main

import (
	"image"
	"image/color"
	"os"
	"path/filepath"
	"testing"
)

// Все восемь положений: размеры и куда уезжает левый верхний угол исходника.
func TestDecodeOriented(t *testing.T) {
	const w, h = 48, 32
	dir := t.TempDir()
	// угол исходника (0,0) после поворота: 0 — левый верхний, 1 — правый верхний, 2 — правый нижний, 3 — левый нижний
	corner := []int{1: 0, 2: 1, 3: 2, 4: 3, 5: 0, 6: 1, 7: 2, 8: 3}
	for o := 1; o <= 8; o++ {
		p := filepath.Join(dir, "a.jpg")
		src := image.NewRGBA(image.Rect(0, 0, w, h))
		for y := 0; y < h; y++ {
			for x := 0; x < w; x++ {
				c := color.RGBA{0, 0, 0, 255}
				if x < 16 && y < 16 {
					c = color.RGBA{255, 255, 255, 255}
				}
				src.Set(x, y, c)
			}
		}
		writeOrientedJPEG(t, p, src, o)
		data, _ := os.ReadFile(p)
		img, err := decodeOriented(data)
		if err != nil {
			t.Fatal(err)
		}
		dw, dh := w, h
		if o >= 5 {
			dw, dh = h, w
		}
		if img.Bounds().Dx() != dw || img.Bounds().Dy() != dh {
			t.Errorf("orientation %d: %v, want %dx%d", o, img.Bounds(), dw, dh)
			continue
		}
		pts := [4]image.Point{{4, 4}, {dw - 5, 4}, {dw - 5, dh - 5}, {4, dh - 5}}
		for i, pt := range pts {
			r, _, _, _ := img.At(pt.X, pt.Y).RGBA()
			if white := r > 0x8000; white != (i == corner[o]) {
				t.Errorf("orientation %d: corner %d white=%v", o, i, white)
			}
		}
	}
}

// Увеличение, «Убрать фон» и референс получают уже повёрнутую картинку.
func TestOrientedUsers(t *testing.T) {
	aiTestEnv(t)
	p := filepath.Join(t.TempDir(), "a.jpg")
	testJPEG(t, p, 64, 48, 6)
	data, _ := os.ReadFile(p)

	out, err := upImage(t.Context(), data, 2, "pixel")
	if err != nil {
		t.Fatal(err)
	}
	if img, _ := decodeOriented(out); img.Bounds().Dx() != 96 || img.Bounds().Dy() != 128 {
		t.Errorf("upscale %v", img.Bounds())
	}

	id, w, h, err := genRefSave(data)
	if err != nil || w != 48 || h != 64 {
		t.Fatalf("ref %dx%d, %v", w, h, err)
	}
	testJPEG(t, p, 64, 48, 1)
	plain, _ := os.ReadFile(p)
	if id2, _, _, _ := genRefSave(plain); id2 == id {
		t.Error("rotated and plain sources share a ref id")
	}

	res := filepath.Join(t.TempDir(), "cut.png")
	testJPEG(t, p, 64, 48, 6)
	err = bgFile(p, res, func(x []float32, shape []int64) ([]float32, []int64, error) {
		n := int(shape[2] * shape[3])
		return make([]float32, n), []int64{1, 1, shape[2], shape[3]}, nil
	})
	if err != nil {
		t.Fatal(err)
	}
	cut, _ := os.ReadFile(res)
	if img, _ := decodeOriented(cut); img.Bounds().Dx() != 48 || img.Bounds().Dy() != 64 {
		t.Errorf("cut %v", img.Bounds())
	}
}
