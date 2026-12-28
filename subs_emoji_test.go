package main

import (
	"bytes"
	"encoding/base64"
	"fmt"
	"image"
	"image/color"
	"image/png"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"strings"
	"testing"
	"unicode/utf8"
)

func emojiTestPNG(t *testing.T, side int, c color.Color) string {
	t.Helper()
	img := image.NewNRGBA(image.Rect(0, 0, side, side))
	for y := range side {
		for x := range side {
			img.Set(x, y, c)
		}
	}
	var b bytes.Buffer
	if err := png.Encode(&b, img); err != nil {
		t.Fatal(err)
	}
	return base64.StdEncoding.EncodeToString(b.Bytes())
}

func TestSaveEmoji(t *testing.T) {
	t.Setenv("LOCALAPPDATA", t.TempDir())
	t.Setenv("XDG_CACHE_HOME", os.Getenv("LOCALAPPDATA"))
	good := emojiTestPNG(t, subsEmoPx, color.NRGBA{255, 0, 0, 255})
	if err := saveEmoji("🔥", good); err != nil || !fileExists(emojiPath("🔥")) {
		t.Fatal("картинка не сохранилась:", err)
	}
	for ch, data := range map[string]string{"": good, strings.Repeat("я", 40): good, "💰": emojiTestPNG(t, 16, color.White), "😂": "мусор"} {
		if saveEmoji(ch, data) == nil {
			t.Errorf("%q: должна быть ошибка", ch)
		}
	}
}

func TestSubsEmojiBox(t *testing.T) {
	c := SubCue{Start: 0, End: 2, Text: "раз", E: "🔥"}
	s := Subs{Size: 0.1, Emo: 2}.fit()
	// низ: кадр 1000×1000: отступ 50, строка 100, просвет 20, эмодзи 200
	if side, x, y := subsEmojiBox(c, s, 1000, 1000); side != 200 || x != 400 || y != 630 {
		t.Errorf("внизу: %d %d %d", side, x, y)
	}
	s.Pos = "top" // сверху места нет: под текстом
	if _, _, y := subsEmojiBox(c, s, 1000, 1000); y != 170 {
		t.Errorf("сверху: %d", y)
	}
	s.Pos, c.Text = "", "раз\nдва"
	if _, _, y := subsEmojiBox(c, s, 1000, 1000); y != 530 {
		t.Errorf("две строки: %d", y)
	}
}

func TestSubsEmojiPlan(t *testing.T) {
	t.Setenv("LOCALAPPDATA", t.TempDir())
	t.Setenv("XDG_CACHE_HOME", os.Getenv("LOCALAPPDATA"))
	cues := []SubCue{{Start: 1, End: 2, Text: "а", E: "🔥"}, {Start: 2, End: 3, Text: "б"}, {Start: 3, End: 4, Text: "в", E: "💰"}, {Start: 5, End: 6, Text: "г\nд", E: "🔥"}}
	si := srcInfo{graph: "[0:v]null[v]", w: 640, h: 360, dur: 10}
	if subsEmojiPlan(&si, Subs{Cues: cues}, 25, 0, 1) == nil {
		t.Fatal("без картинок должна быть ошибка")
	}
	for _, ch := range []string{"🔥", "💰"} {
		if err := saveEmoji(ch, emojiTestPNG(t, subsEmoPx, color.White)); err != nil {
			t.Fatal(err)
		}
	}
	track := si
	if err := subsEmojiPlan(&track, Subs{Cues: cues, Mode: subsModeTrk}, 25, 0, 1); err != nil || track.graph != si.graph {
		t.Error("у дорожки эмодзи нет:", err, track.graph)
	}
	if err := subsEmojiPlan(&si, Subs{Cues: cues}, 25, 0.5, 1); err != nil {
		t.Fatal(err)
	}
	// одна и две строки — два места, два входа
	if n := strings.Count(si.graph, "overlay="); n != 2 || strings.Count(si.graph, "[v]") != 1 || !strings.HasSuffix(si.graph, "[v]") {
		t.Fatal(si.graph)
	}
	b, err := os.ReadFile(si.inputs[5])
	if err != nil {
		t.Fatal(err)
	}
	var got []string
	for _, l := range strings.Split(string(b), "\n") {
		if d, ok := strings.CutPrefix(l, "duration "); ok {
			got = append(got, d)
		}
	}
	// метка вывода 0,5 с: пусто до 0,5 (13 кадров), знак до 1,5, пусто до 2,5, знак до 3,5
	if strings.Join(got, " ") != "0.520 1.000 1.000 1.000 0.040" {
		t.Error(got)
	}
}

// Настоящий ролик: знак в цвете, на своей реплике и на своём месте. Кавычка в пути не ломает список ffconcat.
func TestTimelineSubsEmoji(t *testing.T) {
	m := newMontFixture(t)
	base := filepath.Join(t.TempDir(), "O'Brien, [a]; b")
	t.Setenv("LOCALAPPDATA", base)
	t.Setenv("XDG_CACHE_HOME", base)
	if err := saveEmoji("🔥", emojiTestPNG(t, subsEmoPx, color.NRGBA{255, 0, 0, 255})); err != nil {
		t.Fatal(err)
	}
	p := tracks([]Clip{{Path: m.color("src.mp4", "black", 320, 240, 30, 3, 0)}})
	cues := []SubCue{{Start: 0, End: 1, Text: "Первая"}, {Start: 1, End: 2, Text: "Вторая", E: "🔥"}, {Start: 2, End: 3, Text: "Третья"}}
	p.Subs = &Subs{Path: "a.srt", Mode: subsModeBurn, Size: 0.1, Cues: cues}
	red := func(file string, at float64) bool {
		t.Helper()
		_, x, y := subsEmojiBox(cues[1], p.Subs.fit(), 320, 240)
		out, err := exec.Command(m.ffm, "-v", "error", "-ss", secs(at), "-i", file, "-frames:v", "1",
			"-vf", fmt.Sprintf("crop=8:8:%d:%d,scale=1:1,format=rgb24", x+20, y+20), "-f", "rawvideo", "-").Output()
		if err != nil || len(out) != 3 {
			t.Fatal(err, out)
		}
		return out[0] > 150 && out[1] < 90
	}
	for _, mode := range []string{subsModeBurn, subsModeBoth} {
		p.Subs.Mode = mode
		out := m.render(p, "mp4")
		for at, want := range map[float64]bool{0.5: false, 1.5: true, 2.5: false} {
			if red(out, at) != want {
				t.Errorf("%s, %.1f с: эмодзи ожидался: %v", mode, at, want)
			}
		}
	}
	p.In = 1.5 // метка посреди реплики
	if out := m.render(p, "mp4"); !red(out, 0.2) || red(out, 0.8) {
		t.Error("после метки начала эмодзи не на месте")
	}
}

// Несколько рендеров разом пишут и читают одну картинку: готовый файл не заменяется, иначе Windows отказала бы читающему
func TestEmojiParallel(t *testing.T) {
	t.Setenv("LOCALAPPDATA", t.TempDir())
	t.Setenv("XDG_CACHE_HOME", os.Getenv("LOCALAPPDATA"))
	data := emojiTestPNG(t, subsEmoPx, color.White)
	errs := make(chan error, 16)
	for range 8 {
		go func() { errs <- saveEmoji("🔥", data) }()
		go func() {
			p, err := emojiBlank()
			if err == nil {
				_, err = os.ReadFile(p)
			}
			errs <- err
		}()
	}
	for range 16 {
		if err := <-errs; err != nil {
			t.Error(err)
		}
	}
}

// Словарь «Расставить»: каждый знак есть в списке выбора и встречается один раз, основы записаны так, как их ищет страница
func TestEmojiDict(t *testing.T) {
	key := regexp.MustCompile(`^[\p{L}\p{N}']+\*?(_[\p{L}\p{N}']+\*?)*$`)
	for _, lang := range []string{langRU, langEN} {
		d := pageDict()[lang]
		known, seen, words := map[string]bool{}, map[string]bool{}, map[string]string{}
		for _, s := range strings.Split(d["emo.list"], "|") {
			known[strings.Fields(s)[0]] = true
		}
		for _, s := range strings.Split(d["emo.dict"], "|") {
			f := strings.Fields(s)
			if !known[f[0]] || seen[f[0]] || len(f) < 2 {
				t.Errorf("%s: %s нет в списке, повторяется или без слов", lang, f[0])
			}
			seen[f[0]] = true
			for _, w := range f[1:] {
				if !key.MatchString(w) || w != strings.ToLower(w) || strings.Contains(w, "ё") {
					t.Errorf("%s: %s: плохая основа %q", lang, f[0], w)
				}
				for _, p := range strings.Split(w, "_") {
					if stem, ok := strings.CutSuffix(p, "*"); ok && utf8.RuneCountInString(stem) < 3 {
						t.Errorf("%s: %s: слишком короткая основа %q", lang, f[0], w)
					}
				}
				if was := words[w]; was != "" {
					t.Errorf("%s: %q у двух знаков: %s и %s", lang, w, was, f[0])
				}
				words[w] = f[0]
			}
		}
		if len(seen) < 100 {
			t.Errorf("%s: в словаре только %d знаков", lang, len(seen))
		}
	}
}
