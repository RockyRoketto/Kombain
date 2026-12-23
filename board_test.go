package main

import (
	"bytes"
	"encoding/binary"
	"hash/crc32"
	"image"
	"image/color"
	"image/jpeg"
	"image/png"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"sync"
	"testing"
	"time"
)

func boardTestImg(w, h int, a uint8) image.Image {
	m := image.NewNRGBA(image.Rect(0, 0, w, h))
	for y := range h {
		for x := range w {
			m.SetNRGBA(x, y, color.NRGBA{uint8(x), uint8(y), 90, a})
		}
	}
	return m
}

// boardTestJPEG: JPEG с поворотом EXIF 6 и коротким «профилем» RGB
func boardTestJPEG(t *testing.T, w, h int) []byte {
	var b bytes.Buffer
	if err := jpeg.Encode(&b, boardTestImg(w, h, 255), nil); err != nil {
		t.Fatal(err)
	}
	seg := func(m byte, d []byte) []byte {
		return append(binary.BigEndian.AppendUint16([]byte{0xFF, m}, uint16(len(d)+2)), d...)
	}
	exif := []byte("Exif\x00\x00MM\x00\x2a\x00\x00\x00\x08\x00\x01\x01\x12\x00\x03\x00\x00\x00\x01\x00\x06\x00\x00\x00\x00\x00\x00")
	icc := append([]byte("ICC_PROFILE\x00\x01\x01"), make([]byte, 40)...)
	copy(icc[14+16:], "RGB ")
	out := append([]byte{0xFF, 0xD8}, seg(0xE1, exif)...)
	out = append(out, seg(0xE2, icc)...)
	return append(out, b.Bytes()[2:]...)
}

func boardWrite(t *testing.T, name string, data []byte) string {
	p := filepath.Join(t.TempDir(), name)
	if err := os.WriteFile(p, data, 0o644); err != nil {
		t.Fatal(err)
	}
	return p
}

func boardRead(t *testing.T, p string) (image.Config, string, []byte) {
	b, err := os.ReadFile(p)
	if err != nil {
		t.Fatal(err)
	}
	c, kind, err := image.DecodeConfig(bytes.NewReader(b))
	if err != nil {
		t.Fatal(err)
	}
	return c, kind, b
}

func TestBoardCopies(t *testing.T) {
	t.Setenv("LOCALAPPDATA", t.TempDir())
	t.Setenv("XDG_CACHE_HOME", t.TempDir())
	src := boardTestJPEG(t, 1400, 700)
	p := boardWrite(t, "снимок.JPG", src)
	pic, err := boardInfo(p)
	if err != nil || pic.W != 700 || pic.H != 1400 {
		t.Fatalf("размер с поворотом: %+v, %v", pic, err)
	}
	var wg sync.WaitGroup // одну картинку просят сразу несколько раз
	for range 8 {
		wg.Go(func() {
			if _, err := boardCopy(p, 256); err != nil {
				t.Error(err)
			}
		})
	}
	wg.Wait()
	for _, want := range [][3]int{{256, 128, 256}, {512, 256, 512}, {1024, 512, 1024}} {
		cp, err := boardCopy(p, want[0])
		if err != nil {
			t.Fatal(err)
		}
		c, kind, b := boardRead(t, cp)
		if c.Width != want[1] || c.Height != want[2] || kind != "jpeg" {
			t.Errorf("копия %d: %s %dx%d", want[0], kind, c.Width, c.Height)
		}
		if !bytes.Equal(jpegICC(b), jpegICC(src)) || len(jpegICC(b)) == 0 {
			t.Errorf("копия %d без цветового профиля", want[0])
		}
	}
	if _, err := boardCopy(p, 2048); err == nil {
		t.Error("копия крупнее оригинала не нужна")
	}
}

func TestBoardCopyAlphaAndSmall(t *testing.T) {
	t.Setenv("LOCALAPPDATA", t.TempDir())
	t.Setenv("XDG_CACHE_HOME", t.TempDir())
	for _, c := range []struct {
		w, h  int
		alpha uint8
		kind  string
		cw    int
	}{{600, 300, 100, "png", 256}, {600, 300, 255, "jpeg", 256}, {40, 20, 100, "png", 40}} {
		var b bytes.Buffer
		png.Encode(&b, boardTestImg(c.w, c.h, c.alpha))
		cp, err := boardCopy(boardWrite(t, "a.png", b.Bytes()), 256)
		if err != nil {
			t.Fatal(err)
		}
		if got, kind, _ := boardRead(t, cp); kind != c.kind || got.Width != c.cw {
			t.Errorf("%+v: %s, ширина %d", c, kind, got.Width)
		}
	}
}

func TestBoardBadFiles(t *testing.T) {
	t.Setenv("LOCALAPPDATA", t.TempDir())
	t.Setenv("XDG_CACHE_HOME", t.TempDir())
	good := boardTestJPEG(t, 900, 600)
	if _, err := boardInfo(boardWrite(t, "a.jpg", []byte("не картинка"))); err == nil {
		t.Error("мусор принят за картинку")
	}
	if _, err := boardInfo(boardWrite(t, "a.txt", good)); err == nil {
		t.Error("чужое расширение принято")
	}
	if _, err := boardCopy(boardWrite(t, "cut.jpg", good[:len(good)/3]), 256); err == nil {
		t.Error("обрезанный файл должен дать ошибку")
	}
	ihdr := []byte("IHDR\x00\x00\xff\xff\x00\x00\xff\xff\x08\x06\x00\x00\x00") // 65535×65535
	huge := append([]byte("\x89PNG\r\n\x1a\n\x00\x00\x00\r"), ihdr...)
	huge = binary.BigEndian.AppendUint32(huge, crc32.ChecksumIEEE(ihdr))
	if _, err := boardInfo(boardWrite(t, "huge.png", huge)); err == nil || err.Error() != "size" {
		t.Error("огромная картинка:", err)
	}
}

func TestBoardImgAccess(t *testing.T) {
	t.Setenv("LOCALAPPDATA", t.TempDir())
	t.Setenv("XDG_CACHE_HOME", t.TempDir())
	s := &Server{host: "h", token: "t"}
	mux := http.NewServeMux()
	s.boardRoutes(mux)
	jpg, txt := boardWrite(t, "a.jpg", boardTestJPEG(t, 600, 300)), boardWrite(t, "a.txt", []byte("тайна"))
	for _, c := range []struct {
		p, l, tok string
		code      int
	}{{jpg, "256", "t", 200}, {jpg, "0", "t", 200}, {jpg, "256", "x", 403}, {txt, "0", "t", 404}, {jpg, "300", "t", 404}, {jpg + "x.jpg", "256", "t", 404}} {
		r := httptest.NewRequest("GET", "/board-img?l="+c.l+"&t="+c.tok+"&p="+url.QueryEscape(c.p), nil)
		r.Host = "h"
		w := httptest.NewRecorder()
		mux.ServeHTTP(w, r)
		if w.Code != c.code {
			t.Errorf("%+v: ответ %d", c, w.Code)
		}
	}
}

func TestBoardMemAndPrune(t *testing.T) {
	for ram, want := range map[uint64]int{0: 250, 4 << 30: 150, 8 << 30: 150, 16 << 30: 250, 32 << 30: 400} {
		if got := boardMemMB(ram); got != want {
			t.Errorf("память %d: %d МБ, нужно %d", ram, got, want)
		}
	}
	t.Setenv("LOCALAPPDATA", t.TempDir())
	t.Setenv("XDG_CACHE_HOME", t.TempDir())
	now := time.Now()
	for name, age := range map[string]time.Duration{"old-256": boardKeepAge + time.Hour, "new-256": time.Hour} {
		p := filepath.Join(boardDir(), name)
		if err := writeFileAtomic(p, []byte("x")); err != nil {
			t.Fatal(err)
		}
		os.Chtimes(p, now.Add(-age), now.Add(-age))
	}
	// крупная копия старше предела, мелкая чуть моложе: уходят обе, иначе крупная больше не сделалась бы
	for name, age := range map[string]time.Duration{"half-2048": boardKeepAge + time.Second, "half-256": boardKeepAge - time.Minute} {
		p := filepath.Join(boardDir(), name)
		if err := writeFileAtomic(p, []byte("x")); err != nil {
			t.Fatal(err)
		}
		os.Chtimes(p, now.Add(-age), now.Add(-age))
	}
	boardPrune(now)
	if fileExists(filepath.Join(boardDir(), "old-256")) || !fileExists(filepath.Join(boardDir(), "new-256")) {
		t.Error("чистка убрала не то")
	}
	if fileExists(filepath.Join(boardDir(), "half-2048")) || fileExists(filepath.Join(boardDir(), "half-256")) {
		t.Error("от набора копий осталась часть")
	}
}
