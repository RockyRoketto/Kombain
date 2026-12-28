package main

// Эмодзи к репликам субтитров (SubCue.E). libass цветные шрифты не красит, поэтому знак рисует страница встроенным
// шрифтом Noto Color Emoji (web/fonts/emoji.ttf, лицензия SIL OFL рядом) и отдаёт сюда картинкой, а при вжигании она ложится
// поверх кадра. Место считают subsEmojiBox и emoBox в web/js/subemoji.js: они должны совпадать.

import (
	"bytes"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"image"
	"image/draw"
	"image/png"
	"math"
	"net/http"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"unicode/utf8"
)

const (
	subsEmoSize = 2.2 // высота эмодзи от высоты строки, если не задана
	subsEmoMin  = 1.0
	subsEmoMax  = 6.0
	subsEmoGap  = 0.2 // просвет между эмодзи и текстом от высоты строки
	subsEmoPx   = 512 // сторона картинки, как EMO_PX на странице
	subsEmoLen  = 64  // самый длинный знак в байтах: семья или флаг собираются из нескольких
)

func emojiDir() string { return filepath.Join(cacheDir(), "emoji") }

// emojiPath: имя по самому знаку, поэтому в проекте путь не нужен
func emojiPath(ch string) string {
	sum := sha256.Sum256([]byte(ch))
	return filepath.Join(emojiDir(), hex.EncodeToString(sum[:12])+".png")
}

func emojiOK(ch string) bool { return ch != "" && len(ch) <= subsEmoLen && utf8.ValidString(ch) }

var emojiMu sync.Mutex

// emojiWrite: готовый файл не трогаем: имя по знаку, картинка та же, а заменить файл, который читает рендер, Windows не даёт
func emojiWrite(path string, b []byte) error {
	emojiMu.Lock()
	defer emojiMu.Unlock()
	if fileExists(path) {
		return nil
	}
	if err := os.MkdirAll(emojiDir(), 0o755); err != nil {
		return err
	}
	tmp, err := os.CreateTemp(emojiDir(), "*.part")
	if err != nil {
		return err
	}
	_, err = tmp.Write(b)
	if e := tmp.Close(); err == nil {
		err = e
	}
	if err == nil {
		err = os.Rename(tmp.Name(), path)
	}
	if err != nil {
		os.Remove(tmp.Name())
	}
	return err
}

// saveEmoji: картинка знака от страницы. Все одного размера: в ffmpeg они идут одним потоком.
func saveEmoji(ch, b64 string) error {
	if !emojiOK(ch) {
		return errors.New("bad emoji")
	}
	b, err := base64.StdEncoding.DecodeString(b64)
	if err != nil {
		return err
	}
	if c, err := png.DecodeConfig(bytes.NewReader(b)); err != nil {
		return err
	} else if c.Width != subsEmoPx || c.Height != subsEmoPx {
		return errors.New("bad emoji size")
	}
	img, err := png.Decode(bytes.NewReader(b))
	if err != nil {
		return err
	}
	flat := image.NewNRGBA(image.Rect(0, 0, subsEmoPx, subsEmoPx))
	draw.Draw(flat, flat.Rect, img, img.Bounds().Min, draw.Src)
	if b, err = emojiPNG(flat); err != nil {
		return err
	}
	return emojiWrite(emojiPath(ch), b)
}

// emojiPNG: у всех картинок списка один вид, с альфой и без меток цвета. Иначе ffmpeg на смене картинки пересобирает граф,
// и наложение пропадает. Полностью непрозрачную png.Encode записал бы без альфы, поэтому угол чуть прозрачный.
func emojiPNG(img *image.NRGBA) ([]byte, error) {
	if img.Opaque() {
		img.Pix[3] = 254
	}
	var buf bytes.Buffer
	err := png.Encode(&buf, img)
	return buf.Bytes(), err
}

// emojiBlank: прозрачная картинка для времени без эмодзи
func emojiBlank() (string, error) {
	p := filepath.Join(emojiDir(), "blank.png")
	if fileExists(p) {
		return p, nil
	}
	b, err := emojiPNG(image.NewNRGBA(image.Rect(0, 0, subsEmoPx, subsEmoPx)))
	if err != nil {
		return "", err
	}
	return p, emojiWrite(p, b)
}

func (s *Server) emojiRoutes(mux *http.ServeMux) {
	mux.HandleFunc("/fonts/emoji.ttf", func(w http.ResponseWriter, r *http.Request) {
		b, err := webFS.ReadFile("web/fonts/emoji.ttf")
		if r.Host != s.host || err != nil {
			http.NotFound(w, r)
			return
		}
		w.Header().Set("Content-Type", "font/ttf")
		w.Header().Set("Cache-Control", "max-age=86400")
		w.Write(b)
	})
	mux.HandleFunc("/api/emoji-png", s.api(func(w http.ResponseWriter, r *http.Request) {
		var body struct {
			Ch   string `json:"ch"`
			Data string `json:"data"`
		}
		json.NewDecoder(http.MaxBytesReader(w, r.Body, 8<<20)).Decode(&body)
		if err := saveEmoji(body.Ch, body.Data); err != nil {
			writeJSON(w, map[string]any{"error": err.Error()})
			return
		}
		writeJSON(w, map[string]any{"ok": true})
	}))
}

// subsEmojiBox: сторона эмодзи и его левый верхний угол в пикселях кадра. Стоит над текстом по центру рамки; не влезает
// сверху — под текстом. Строк берётся больше всего из кусков реплики («Слов на экране»), чтобы эмодзи не прыгал между ними.
func subsEmojiBox(c SubCue, s Subs, w, h int) (side, x, y int) {
	lines := 1
	for _, k := range subsChunks([]SubCue{c}, s.Chunk) {
		text := strings.TrimSpace(k.Text)
		if s.Join {
			text = subsBreak.ReplaceAllString(text, " ")
		}
		lines = max(lines, strings.Count(subsFxWrap(text, s, w, h), "\n")+1)
	}
	size := s.Size * float64(h)
	cx, top := subsKarTop(s, w, h, lines)
	block := float64(lines) * size
	if s.Fx.K == "word" { // у «по слову» строки выше на долю отскока
		extra := block * s.Fx.Bounce
		block += extra
		switch {
		case s.H > 0 || s.Y <= 0 && s.Pos == "center":
			top -= extra / 2
		case s.Y > 0 || s.Pos != "top":
			top -= extra
		}
	}
	e, gap := s.Emo*size, subsEmoGap*size
	at := top - gap - e
	if at < 0 {
		at = top + block + gap
	}
	at = max(min(at, float64(h)-e), 0)
	return max(int(e+0.5), 2), int(math.Round(cx - e/2)), int(math.Round(at))
}

// subsEmojiPlan накладывает эмодзи последним шагом графа. Все знаки на одном месте идут одним входом: список ffconcat
// с прозрачной картинкой в промежутках, поэтому входов столько, сколько разных мест, а не реплик.
func subsEmojiPlan(si *srcInfo, sub Subs, fps, offset float64, inputs int) error {
	sub = sub.fit()
	if sub.Mode == subsModeTrk {
		return nil
	}
	type show struct {
		a, b int // кадры
		ch   string
	}
	type spot struct{ side, x, y int }
	spots, order := map[spot][]show{}, []spot(nil)
	frame := func(v float64) int { return int(math.Ceil(math.Round(v*100)/100*fps - 1e-3)) }
	for _, c := range sub.Cues {
		a, b := max(frame(c.Start-offset), 0), frame(min(c.End-offset, si.dur))
		if !emojiOK(c.E) || b <= a {
			continue
		}
		if !fileExists(emojiPath(c.E)) {
			return errT("mont.emoji")
		}
		var k spot
		k.side, k.x, k.y = subsEmojiBox(c, sub, si.w, si.h)
		if spots[k] == nil {
			order = append(order, k)
		}
		spots[k] = append(spots[k], show{a, b, c.E})
	}
	if len(order) == 0 {
		return nil
	}
	if !strings.Contains(si.graph, "[v]") {
		return errors.New("emoji: no video output")
	}
	blank, err := emojiBlank()
	if err != nil {
		return err
	}
	for i, k := range order {
		list := spots[k]
		slices.SortStableFunc(list, func(a, b show) int { return a.a - b.a })
		var sb strings.Builder
		sb.WriteString("ffconcat version 1.0\n")
		put := func(path string, from, to int) { // без framerate 1000 время округлялось бы до 1/25 с
			ms := func(f int) int { return int(math.Round(float64(f) * 1000 / fps)) }
			fmt.Fprintf(&sb, "file '%s'\noption framerate 1000\nduration %.3f\n", strings.ReplaceAll(filepath.ToSlash(path), "'", `'\''`), float64(ms(to)-ms(from))/1000)
		}
		at := 0
		for _, v := range list {
			v.a = max(v.a, at) // реплики не должны накладываться, но в проекте может быть что угодно
			if v.b <= v.a {
				continue
			}
			if v.a > at {
				put(blank, at, v.a)
			}
			put(emojiPath(v.ch), v.a, v.b)
			at = v.b
		}
		put(blank, at, at+1)
		name, err := subsTemp(".txt", sb.String())
		if err != nil {
			return err
		}
		si.inputs = append(si.inputs, "-f", "concat", "-safe", "0", "-i", name)
		si.graph = strings.Replace(si.graph, "[v]", fmt.Sprintf("[ve%d]", i), 1) +
			fmt.Sprintf(";[%d:v]scale=%d:%d:flags=lanczos,format=rgba[em%d];[ve%d][em%d]overlay=%d:%d:format=auto:eof_action=pass[v]", inputs+i, k.side, k.side, i, i, i, k.x, k.y)
	}
	return nil
}
