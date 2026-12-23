package main

import (
	"bytes"
	"image"
	"image/jpeg"
	"image/png"
	"os"
	"path/filepath"
	"testing"
)

func TestBoardExport(t *testing.T) {
	dir := t.TempDir()
	img := image.NewRGBA(image.Rect(0, 0, 40, 30))
	var p, j bytes.Buffer
	if err := png.Encode(&p, img); err != nil {
		t.Fatal(err)
	}
	if err := jpeg.Encode(&j, img, nil); err != nil {
		t.Fatal(err)
	}

	// PNG пишется как есть, PDF собирается из JPEG, временных файлов не остаётся
	out := filepath.Join(dir, "a.png")
	if _, err := boardExportWrite(out, bytes.NewReader(p.Bytes())); err != nil {
		t.Fatal(err)
	}
	if got, _ := os.ReadFile(out); !bytes.Equal(got, p.Bytes()) {
		t.Fatal("PNG записан не так, как пришёл")
	}
	pdf := filepath.Join(dir, "b.pdf")
	if _, err := boardExportWrite(pdf, bytes.NewReader(j.Bytes())); err != nil {
		t.Fatal(err)
	}
	got, _ := os.ReadFile(pdf)
	if !bytes.HasPrefix(got, []byte("%PDF")) || !bytes.Contains(got, j.Bytes()) || !bytes.Contains(got, []byte("/Width 40 /Height 30")) {
		t.Fatal("PDF без картинки")
	}

	// мусор и чужой формат прежний файл не портят
	for _, bad := range [][]byte{[]byte("junk"), j.Bytes(), nil} {
		if _, err := boardExportWrite(out, bytes.NewReader(bad)); err == nil {
			t.Fatal("принят не PNG")
		}
	}
	if _, err := boardExportWrite(pdf, bytes.NewReader(p.Bytes())); err == nil {
		t.Fatal("в PDF принят не JPEG")
	}
	if got, _ := os.ReadFile(out); !bytes.Equal(got, p.Bytes()) {
		t.Fatal("прежний файл испорчен")
	}
	if list, _ := os.ReadDir(dir); len(list) != 2 {
		t.Fatalf("остались лишние файлы: %d", len(list))
	}

	// расширение дописываем сами и чужой файл при этом не трогаем
	if got := boardExportDest(out, "png"); got != out {
		t.Fatal(got)
	}
	os.WriteFile(filepath.Join(dir, "c.png"), nil, 0o644)
	if got := boardExportDest(filepath.Join(dir, "c"), "png"); got != filepath.Join(dir, "c (2).png") {
		t.Fatal(got)
	}
}
