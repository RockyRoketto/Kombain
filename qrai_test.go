package main

import (
	"bytes"
	"image"
	"image/png"
	"os"
	"path/filepath"
	"testing"
	"time"
)

// Временная папка вариантов «Нейросети»: свои файлы узнаются, чужие и вложенные — нет; уборка по возрасту.
func TestQRTmpSaveClean(t *testing.T) {
	t.Setenv("LOCALAPPDATA", t.TempDir())
	dir := qrTmpDir()
	task := GenTask{ID: 5, Params: GenParams{Seed: 40}, Req: genAddReq{Dest: qrAIDest}}
	p, err := qrTmpSave(task, 2, []byte("png"))
	if err != nil {
		t.Fatal(err)
	}
	if filepath.Dir(p) != dir || !qrTmpOwn(p) {
		t.Fatalf("вариант не во временной папке: %s", p)
	}
	if b, _ := os.ReadFile(p); string(b) != "png" {
		t.Fatalf("содержимое: %q", b)
	}
	for _, bad := range []string{"", filepath.Join(dir, "a.jpg"), filepath.Join(dir, "sub", "a.png"), filepath.Join(filepath.Dir(dir), "a.png"),
		filepath.Join(dir, "..", "a.png"), "a.png", filepath.Join(aiRoot(), "gallery", "a.png")} {
		if qrTmpOwn(bad) {
			t.Errorf("чужой путь принят: %q", bad)
		}
	}
	qrTmpClean(time.Hour)
	if _, err := os.Stat(p); err != nil {
		t.Fatal("свежий вариант удалён раньше времени")
	}
	old := time.Now().Add(-2 * time.Hour)
	os.Chtimes(p, old, old)
	qrTmpClean(time.Hour)
	if _, err := os.Stat(p); err == nil {
		t.Fatal("старый вариант не удалён")
	}
	p2, _ := qrTmpSave(task, 0, []byte("x"))
	qrTmpClean(0)
	if _, err := os.Stat(p2); err == nil {
		t.Fatal("уборка при запуске оставила вариант")
	}
}

// Очередь кладёт картинки задач QR во временную папку, остальные — в галерею
func TestGenSaveFor(t *testing.T) {
	var got string
	gal := func(GenTask, int, []byte) (string, error) { got = "gallery"; return "", nil }
	tmp := func(GenTask, int, []byte) (string, error) { got = "qr"; return "", nil }
	save := genSaveFor(gal, tmp)
	save(GenTask{}, 0, nil)
	if got != "gallery" {
		t.Fatalf("обычная задача ушла в %s", got)
	}
	save(GenTask{Req: genAddReq{Dest: qrAIDest}}, 0, nil)
	if got != "qr" {
		t.Fatalf("задача QR ушла в %s", got)
	}
}

func qrTestPNG(t *testing.T, w, h int) []byte {
	var b bytes.Buffer
	if err := png.Encode(&b, image.NewGray(image.Rect(0, 0, w, h))); err != nil {
		t.Fatal(err)
	}
	return b.Bytes()
}

// Запрос «Нейросети»: основа — PNG страницы в её размере (кратно 8), сила по умолчанию 0,6 и в пределах,
// вариантов 1–8, без стиля, метка Dest; плохая основа и пустой промт — ошибки.
func TestQRAIParams(t *testing.T) {
	m := genModelInfo{ID: "zimage-turbo", Arch: "zimage", Def: GenDefaults{Steps: 8, CFG: 1, Width: 1024, Height: 1024}}
	base := qrTestPNG(t, 1004, 1004)
	p, req, n, err := qrAIParams(qrAIReq{Prompt: " сад ", Count: 4, Png: base}, m)
	if err != nil {
		t.Fatal(err)
	}
	if n != 4 || req.Count != 4 || req.Dest != qrAIDest || req.Preset != "none" || req.Model != m.ID || req.Prompt != "сад" {
		t.Fatalf("запрос: n=%d %+v", n, req)
	}
	if !bytes.Equal(p.Init, base) || p.Width != 1000 || p.Height != 1000 || p.Strength != qrAIStrength || p.Steps != 8 || p.Seed != -1 {
		t.Fatalf("параметры: %dx%d сила %v шаги %d зерно %d", p.Width, p.Height, p.Strength, p.Steps, p.Seed)
	}
	for _, c := range []struct {
		in, want float64
	}{{0.1, 0.2}, {0.75, 0.75}, {3, 0.95}} {
		p, _, _, _ := qrAIParams(qrAIReq{Prompt: "a", Strength: c.in, Png: base}, m)
		if p.Strength != c.want {
			t.Errorf("сила %v → %v, ждали %v", c.in, p.Strength, c.want)
		}
	}
	for _, c := range []struct{ in, want int }{{0, 1}, {8, 8}, {20, 8}} {
		if _, _, n, _ := qrAIParams(qrAIReq{Prompt: "a", Count: c.in, Png: base}, m); n != c.want {
			t.Errorf("вариантов %d → %d, ждали %d", c.in, n, c.want)
		}
	}
	for name, in := range map[string]qrAIReq{
		"пустой промт": {Prompt: "  ", Png: base},
		"не PNG":       {Prompt: "a", Png: []byte("GIF89a")},
		"мелкая":       {Prompt: "a", Png: qrTestPNG(t, 100, 100)},
		"огромная":     {Prompt: "a", Png: qrTestPNG(t, 2100, 1024)},
	} {
		if _, _, _, err := qrAIParams(in, m); err == nil {
			t.Errorf("%s: нет ошибки", name)
		}
	}
}
