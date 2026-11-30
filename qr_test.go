package main

import (
	"bytes"
	"encoding/base64"
	"image"
	"image/color"
	"image/png"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// qrTestImage: код как его нарисует страница: px точек на модуль, тихая зона 4 модуля
func qrTestImage(t *testing.T, text, ecc string, px int, dark, light color.Color) image.Image {
	t.Helper()
	m, err := qrEncode(text, ecc)
	if err != nil {
		t.Fatal(err)
	}
	side := (m.Size + 8) * px
	img := image.NewRGBA(image.Rect(0, 0, side, side))
	for y := 0; y < side; y++ {
		for x := 0; x < side; x++ {
			img.Set(x, y, light)
		}
	}
	for y, row := range m.Rows {
		for x, c := range row {
			if c != '1' {
				continue
			}
			for dy := 0; dy < px; dy++ {
				for dx := 0; dx < px; dx++ {
					img.Set((x+4)*px+dx, (y+4)*px+dy, dark)
				}
			}
		}
	}
	return img
}

func TestQREncode(t *testing.T) {
	m, err := qrEncode("https://example.com", "M")
	if err != nil {
		t.Fatal(err)
	}
	if m.Size != 17+4*m.Version || len(m.Rows) != m.Size || len(m.Rows[0]) != m.Size || m.Ecc != "M" {
		t.Fatalf("bad matrix: size %d, version %d, rows %d", m.Size, m.Version, len(m.Rows))
	}
	// угол «глаза»: верхняя строка — 7 тёмных модулей и светлый разделитель
	if !strings.HasPrefix(m.Rows[0], "11111110") {
		t.Fatalf("no finder pattern: %s", m.Rows[0][:8])
	}
	if h, _ := qrEncode("https://example.com", "H"); h.Version <= m.Version && h.Size == m.Size && h.Rows[8] == m.Rows[8] {
		t.Fatal("level H gave the same code as M")
	}
	if m, _ := qrEncode("x", "zz"); m.Ecc != "M" {
		t.Fatalf("unknown level must fall back to M, got %q", m.Ecc)
	}
	if _, err := qrEncode("", "M"); err == nil {
		t.Fatal("empty text must fail")
	}
	if _, err := qrEncode(strings.Repeat("я", 2000), "H"); err == nil {
		t.Fatal("too long text must fail")
	}
}

func TestQRCheck(t *testing.T) {
	black, white := color.RGBA{0, 0, 0, 255}, color.RGBA{255, 255, 255, 255}

	url := "https://example.com/promo"
	r := qrCheck(qrTestImage(t, url, "M", 10, black, white), url)
	if r.Level != "ok" || !r.Full || !r.Small || !r.Blur || r.Inverted {
		t.Fatalf("plain code: %+v", r)
	}

	ru := "Привет, это проверка кириллицы"
	if r := qrCheck(qrTestImage(t, ru, "Q", 8, black, white), ru); !r.Full {
		t.Fatalf("cyrillic: %+v", r)
	}

	// светлые точки на тёмном: читается только перевёрнутым — «на пределе»
	r = qrCheck(qrTestImage(t, url, "M", 10, white, black), url)
	if r.Level != "limit" || !r.Inverted {
		t.Fatalf("inverted code: %+v", r)
	}

	// длинный текст: большой код в 150 точек уже не читается
	long := "https://example.com/?" + strings.Repeat("abcdefghij", 40)
	r = qrCheck(qrTestImage(t, long, "H", 6, black, white), long)
	if r.Level != "limit" || !r.Full || r.Small {
		t.Fatalf("dense code: %+v", r)
	}

	// низкий контраст: светло-серые точки на белом
	r = qrCheck(qrTestImage(t, url, "M", 10, color.RGBA{235, 235, 235, 255}, white), url)
	if r.Level == "ok" {
		t.Fatalf("low contrast must not be ok: %+v", r)
	}

	// прозрачный фон кладётся на белое
	r = qrCheck(qrTestImage(t, url, "M", 10, black, color.RGBA{}), url)
	if r.Level != "ok" {
		t.Fatalf("transparent background: %+v", r)
	}

	// чужой текст
	if r := qrCheck(qrTestImage(t, url, "M", 10, black, white), "другое"); r.Full || !r.Wrong || r.Level != "bad" {
		t.Fatalf("wrong text: %+v", r)
	}

	blank := image.NewRGBA(image.Rect(0, 0, 300, 300))
	if r := qrCheck(blank, url); r.Level != "bad" || r.Wrong {
		t.Fatalf("blank: %+v", r)
	}
}

func TestQRFileBytes(t *testing.T) {
	var buf bytes.Buffer
	png.Encode(&buf, image.NewRGBA(image.Rect(0, 0, 2, 2)))
	b64 := base64.StdEncoding.EncodeToString
	ok := map[string]string{
		"png":  b64(buf.Bytes()),
		"jpg":  b64([]byte{0xFF, 0xD8, 0xFF, 0xE0, 1, 2}),
		"webp": b64([]byte("RIFF\x10\x00\x00\x00WEBPVP8 ")),
		"svg":  ` <svg xmlns="http://www.w3.org/2000/svg"></svg> `,
	}
	for ext, data := range ok {
		if _, err := qrFileBytes(ext, data); err != nil {
			t.Fatalf("%s: %v", ext, err)
		}
	}
	bad := [][2]string{{"png", ok["jpg"]}, {"jpg", ok["png"]}, {"webp", ok["png"]}, {"svg", "<html></html>"}, {"gif", ok["png"]}, {"png", "!!!"}}
	for _, c := range bad {
		if _, err := qrFileBytes(c[0], c[1]); err == nil {
			t.Fatalf("%s must fail", c[0])
		}
	}
}

func TestQRFileName(t *testing.T) {
	cases := map[string]string{
		"https://example.com/promo/": "example.com-promo",
		"WIFI:T:WPA;S:Офис;P:1;;":    "T_WPA;S_Офис;P_1;;",
		"":                           "qr",
		"  ..  ":                     "qr",
		"tel:+79990001122":           "+79990001122",
		"Купон <осень>":              "Купон _осень_",
	}
	for in, want := range cases {
		if got := qrFileName(in); got != want {
			t.Errorf("qrFileName(%q) = %q, want %q", in, got, want)
		}
	}
	if n := []rune(qrFileName(strings.Repeat("я", 200))); len(n) != 60 {
		t.Fatalf("long name not cut: %d", len(n))
	}
}

func TestQRWriteInto(t *testing.T) {
	dir := filepath.Join(t.TempDir(), "новая папка")
	svg := `<svg xmlns="http://www.w3.org/2000/svg"></svg>`
	p1, err := qrWriteInto(dir, "https://example.com", "svg", svg)
	if err != nil {
		t.Fatal(err)
	}
	p2, err := qrWriteInto(dir, "https://example.com", "svg", svg)
	if err != nil {
		t.Fatal(err)
	}
	if filepath.Base(p1) != "example.com.svg" || filepath.Base(p2) != "example.com (2).svg" {
		t.Fatalf("names: %s, %s", p1, p2)
	}
	if b, _ := os.ReadFile(p2); !strings.HasPrefix(string(b), "<svg") {
		t.Fatal("file not written")
	}
	if _, err := qrWriteInto(dir, "x", "png", "bm90IGEgcG5n"); err == nil {
		t.Fatal("bad png must fail")
	}
	if _, err := qrWriteInto("", "x", "svg", svg); err == nil {
		t.Fatal("empty dir must fail")
	}
}
