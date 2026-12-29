package main

// Превью файлов: кадр из видео / картинка / волна звука, и сведения о файле
// (разрешение, длительность, кодеки) для окна просмотра.

import (
	"bytes"
	"context"
	"fmt"
	"io"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"time"
)

type MediaInfo struct {
	Rotated bool `json:"rotated"` // метка поворота на 90°: w и h надо поменять местами

	Dur    float64 `json:"dur"`
	W      int     `json:"w"`
	H      int     `json:"h"`
	FPS    float64 `json:"fps"`
	VCodec string  `json:"vcodec"`
	ACodec string  `json:"acodec"`
	AHz    int     `json:"ahz"`
	ACh    string  `json:"ach"`
	Cover  bool    `json:"cover"` // «видео» — это обложка (mp3 и т.п.)
	Size   int64   `json:"size"`
	Error  string  `json:"error,omitempty"`

	Tint bool    `json:"tint"`           // метку цвета браузер прочтёт иначе, чем ffmpeg (tagMisread)
	Last float64 `json:"last,omitempty"` // на какой секунде последний кадр картинки, если его спросили (hold.go)

	late, lateA, start float64 // начало картинки и звука от начала файла и само его начало (hold.go)
	discont            bool    // MPEG-TS, MPEG-PS
}

var (
	vStreamRe = regexp.MustCompile(`Video: (\w+)`)
	sizeRe    = regexp.MustCompile(`, (\d{2,5})x(\d{2,5})[ ,\[]`)
	fpsRe     = regexp.MustCompile(`([\d.]+) fps`)
	lateRe    = regexp.MustCompile(`, start (\d+(?:\.\d+)?)`)
	discontRe = regexp.MustCompile(`Input #0, mpeg(?:ts)?,`)
	aStreamRe = regexp.MustCompile(`Audio: (\w+)[^,]*(?:, (\d+) Hz)?(?:, ([^,]+))?`)
)

func parseMediaInfo(out string) MediaInfo {
	var mi MediaInfo
	mi.Rotated = rotatedRe.MatchString(out)
	mi.discont = discontRe.MatchString(out)
	if m := startRe.FindStringSubmatch(out); m != nil {
		mi.start, _ = strconv.ParseFloat(m[1], 64)
	}
	lateOf := func(line string) float64 { // начало потока ffmpeg пишет, только когда оно не ноль
		m := lateRe.FindStringSubmatch(line)
		if m == nil {
			return 0
		}
		at, _ := strconv.ParseFloat(m[1], 64)
		return max(at-mi.start, 0)
	}
	if m := durRe.FindStringSubmatch(out); m != nil {
		h, _ := strconv.ParseFloat(m[1], 64)
		mn, _ := strconv.ParseFloat(m[2], 64)
		sec, _ := strconv.ParseFloat(m[3], 64)
		mi.Dur = h*3600 + mn*60 + sec
	}
	for _, line := range strings.Split(out, "\n") {
		if !strings.Contains(line, "Stream #") {
			continue
		}
		if mi.VCodec == "" && strings.Contains(line, "Video:") {
			if m := vStreamRe.FindStringSubmatch(line); m != nil {
				mi.VCodec = m[1]
			}
			if m := sizeRe.FindStringSubmatch(line + " "); m != nil {
				mi.W, _ = strconv.Atoi(m[1])
				mi.H, _ = strconv.Atoi(m[2])
			}
			if m := fpsRe.FindStringSubmatch(line); m != nil {
				mi.FPS, _ = strconv.ParseFloat(m[1], 64)
			}
			mi.Cover = strings.Contains(line, "attached pic")
			mi.Tint = !mi.Cover && tagMisread(line, mi.H)
			mi.late = lateOf(line)
		}
		if mi.ACodec == "" && strings.Contains(line, "Audio:") {
			if m := aStreamRe.FindStringSubmatch(line); m != nil {
				mi.ACodec = m[1]
				mi.AHz, _ = strconv.Atoi(m[2])
				mi.ACh = strings.TrimSpace(m[3])
				mi.lateA = lateOf(line)
			}
		}
	}
	return mi
}

// кэш: превью и сведения по пути + времени изменения файла
type mediaCache struct {
	mu    sync.Mutex
	info  map[string]MediaInfo
	thumb map[string][]byte
	fail  map[string]time.Time // неудачи помним недолго: вдруг файл ещё копировался или ffmpeg не успел
}

const failTTL = 30 * time.Second

var (
	mcache   = &mediaCache{info: map[string]MediaInfo{}, thumb: map[string][]byte{}, fail: map[string]time.Time{}}
	thumbSem = make(chan struct{}, 2) // не больше двух ffmpeg на превью одновременно
	waveSem  = make(chan struct{}, 2) // волны долгие, у них своя очередь, чтобы не задерживать превью
)

// failedRecently: по этому ключу недавно не вышло, пока не пробуем снова
func (c *mediaCache) failedRecently(key string) bool {
	c.mu.Lock()
	defer c.mu.Unlock()
	at, ok := c.fail[key]
	if ok && time.Since(at) > failTTL {
		delete(c.fail, key)
		return false
	}
	return ok
}

func (c *mediaCache) markFailed(key string) {
	c.mu.Lock()
	if len(c.fail) > 2000 {
		c.fail = map[string]time.Time{}
	}
	c.fail[key] = time.Now()
	c.mu.Unlock()
}

// putThumb: удачное превью или волна в кэш, неудача — на failTTL
func (c *mediaCache) putThumb(key string, b []byte) {
	if len(b) == 0 {
		c.markFailed(key)
		return
	}
	c.mu.Lock()
	if len(c.thumb) > 600 {
		c.thumb = map[string][]byte{}
	}
	c.thumb[key] = b
	c.mu.Unlock()
}

func fileKey(p string) (string, bool) {
	st, err := os.Stat(p)
	if err != nil || st.IsDir() {
		return "", false
	}
	return fmt.Sprintf("%s|%d|%d", p, st.ModTime().UnixNano(), st.Size()), true
}

func runQuiet(ffm string, timeout time.Duration, args ...string) ([]byte, []byte) {
	ctx, cancel := context.WithTimeout(context.Background(), timeout)
	defer cancel()
	cmd := exec.CommandContext(ctx, ffm, args...)
	hide(cmd)
	var out, errb bytes.Buffer
	cmd.Stdout = &out
	cmd.Stderr = &errb
	runTied(cmd)
	return out.Bytes(), errb.Bytes()
}

func getMediaInfo(ffm, p string) MediaInfo {
	key, ok := fileKey(p)
	if !ok {
		return MediaInfo{Error: tr("media.notFound")}
	}
	mcache.mu.Lock()
	mi, hit := mcache.info[key]
	mcache.mu.Unlock()
	if hit {
		return withMediaError(mi)
	}
	if mcache.failedRecently(key) {
		return withMediaError(MediaInfo{Size: fileSize(p)})
	}
	_, e := runQuiet(ffm, 20*time.Second, "-hide_banner", "-i", p)
	mi = parseMediaInfo(string(e))
	mi.Size = fileSize(p)
	if mi.VCodec == "" && mi.ACodec == "" {
		mcache.markFailed(key)
		return withMediaError(mi)
	}
	mcache.mu.Lock()
	if len(mcache.info) > 2000 {
		mcache.info = map[string]MediaInfo{}
	}
	mcache.info[key] = mi
	mcache.mu.Unlock()
	return withMediaError(mi)
}

// withMediaError: текст ошибки добавляется уже после кэша, чтобы после смены языка не отдать его на старом
func withMediaError(mi MediaInfo) MediaInfo {
	if mi.VCodec == "" && mi.ACodec == "" {
		mi.Error = tr("media.cantRead")
	}
	return mi
}

// makeThumb: JPEG шириной w. at — доля длительности (0..1), откуда брать кадр.
// Для звука без обложки рисуем волну.
func makeThumb(ffm, p string, at float64, w int) []byte {
	key, ok := fileKey(p)
	if !ok {
		return nil
	}
	key += fmt.Sprintf("|%.3f|%d", at, w)
	mcache.mu.Lock()
	b, hit := mcache.thumb[key]
	mcache.mu.Unlock()
	if hit {
		return b
	}
	if mcache.failedRecently(key) {
		return nil
	}

	mi := getMediaInfo(ffm, p)
	thumbSem <- struct{}{}
	defer func() { <-thumbSem }()

	scale := fmt.Sprintf("scale=%d:-2:flags=bicubic", w)
	frame := func(ss float64) []byte {
		args := []string{"-hide_banner", "-loglevel", "error", "-nostdin"}
		if ss > 0 {
			args = append(args, "-ss", strconv.FormatFloat(ss, 'f', 2, 64))
		}
		args = append(args, "-i", p, "-map", "0:v:0", "-frames:v", "1", "-vf", scale,
			"-c:v", "mjpeg", "-q:v", "4", "-f", "image2pipe", "-")
		out, _ := runQuiet(ffm, 25*time.Second, args...)
		return out
	}
	if mi.VCodec != "" && at >= 0 { // at < 0: нужна волна, даже если в файле есть картинка
		ss := 0.0
		if !mi.Cover && mi.Dur > 1 {
			ss = mi.Dur * at
			if ss > mi.Dur-0.5 {
				ss = mi.Dur - 0.5
			}
		}
		b = frame(ss)
		if len(b) == 0 && ss > 0 {
			b = frame(0)
		}
	}
	if len(b) == 0 && mi.ACodec != "" {
		h := w * 9 / 16
		b, _ = runQuiet(ffm, 25*time.Second, "-hide_banner", "-loglevel", "error", "-nostdin", "-i", p,
			"-filter_complex", fmt.Sprintf("[0:a:0]showwavespic=s=%[1]dx%[2]d:colors=0xe9b872[w];color=c=0x151518:s=%[1]dx%[2]d[bg];[bg][w]overlay=shortest=1:format=auto,format=yuvj420p", w, h),
			"-frames:v", "1", "-c:v", "mjpeg", "-q:v", "4", "-f", "image2pipe", "-")
	}
	mcache.putThumb(key, b)
	return b
}

// Отсчётов на значение при 8000 Гц: обычные пики — 100 в секунду, подробные (для крупного масштаба таймлайна) — 1000.
const waveBin, waveFineBin = 80, 8

// wavePeaks: из звука s16le, 8000 Гц, моно делает по байту на каждые bin отсчётов: самая громкая точка отрезка, 255 — самая громкая в файле.
func wavePeaks(pcm []byte) []byte {
	return wavePeaksFrom(bytes.NewReader(pcm), waveBin)
}

// wavePeaksFrom: то же, но читает звук по ходу, не держа его целиком в памяти (час звука — 57 МБ)
func wavePeaksFrom(r io.Reader, bin int) []byte {
	var peaks []int
	top, cur, k := 1, 0, 0 // cur — пик текущего отрезка, k — отсчётов в нём
	buf := make([]byte, 64<<10)
	var odd []byte // байт от отсчёта, разрезанного между чтениями
	for {
		n, err := r.Read(buf)
		chunk := buf[:n]
		if len(odd) > 0 && n > 0 {
			chunk = append(odd, chunk...)
			odd = nil
		}
		for i := 0; i+1 < len(chunk); i += 2 {
			v := int(int16(uint16(chunk[i]) | uint16(chunk[i+1])<<8))
			if v < 0 {
				v = -v
			}
			cur = max(cur, v)
			if k++; k == bin {
				peaks, top, cur, k = append(peaks, cur), max(top, cur), 0, 0
			}
		}
		if len(chunk)%2 == 1 {
			odd = []byte{chunk[len(chunk)-1]}
		}
		if err != nil {
			break
		}
	}
	if k > 0 {
		peaks, top = append(peaks, cur), max(top, cur)
	}
	if len(peaks) == 0 {
		return nil
	}
	out := make([]byte, len(peaks))
	for i, v := range peaks {
		out[i] = byte(v * 255 / top)
	}
	return out
}

// makeWave: пики первой звуковой дорожки файла для волны на таймлайне
func makeWave(ffm, p string, bin int) []byte {
	key, ok := fileKey(p)
	if !ok {
		return nil
	}
	key += "|wave" + strconv.Itoa(bin)
	mcache.mu.Lock()
	b, hit := mcache.thumb[key]
	mcache.mu.Unlock()
	if hit {
		return b
	}
	if mcache.failedRecently(key) {
		return nil
	}
	waveSem <- struct{}{}
	defer func() { <-waveSem }()
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Minute)
	defer cancel()
	cmd := exec.CommandContext(ctx, ffm, "-hide_banner", "-loglevel", "error", "-nostdin", "-i", p,
		"-map", "0:a:0", "-ac", "1", "-ar", "8000", "-c:a", "pcm_s16le", "-f", "s16le", "-")
	hide(cmd)
	if out, err := cmd.StdoutPipe(); err == nil && cmd.Start() == nil {
		b = wavePeaksFrom(out, bin)
		cmd.Wait()
	}
	if ctx.Err() != nil { // не успели — неполная волна не нужна
		b = nil
	}
	mcache.putThumb(key, b)
	return b
}

func (s *Server) waveHandler(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	if r.Host != s.host || q.Get("t") != s.token {
		http.Error(w, "forbidden", http.StatusForbidden)
		return
	}
	s.mu.Lock()
	ffm := s.ffmpeg
	s.mu.Unlock()
	p := q.Get("p")
	if ffm == "" || !mediaExt[strings.ToLower(filepath.Ext(p))] {
		http.NotFound(w, r)
		return
	}
	bin := waveBin
	if q.Get("fine") == "1" {
		bin = waveFineBin
	}
	if dn, _ := strconv.Atoi(q.Get("dn")); noiseLevel(dn) > 0 { // волна очищенного звука: по его копии (soundfix.go)
		out, ok := proxyPiecePath(p, proxyPiece{Dn: dn, Snd: true})
		if !ok || !fileExists(out) {
			http.NotFound(w, r)
			return
		}
		p = out
	}
	b := makeWave(ffm, p, bin)
	if len(b) == 0 {
		http.NotFound(w, r)
		return
	}
	w.Header().Set("Content-Type", "application/octet-stream")
	w.Write(b)
}

// mediaHandler отдаёт файл целиком для просмотра, а с proxy=1 его копию для просмотра (proxy.go);
// ServeContent сам умеет перемотку (Range)
func (s *Server) mediaHandler(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	if r.Host != s.host || q.Get("t") != s.token {
		http.Error(w, "forbidden", http.StatusForbidden)
		return
	}
	p := q.Get("p")
	if key := q.Get("copy"); compCopyKey(key) { // копия композиции (compcopy.go)
		p, _ = proxyReady(filepath.Join(proxyDir(), key))
	} else if !mediaExt[strings.ToLower(filepath.Ext(p))] {
		http.NotFound(w, r)
		return
	}
	if q.Get("proxy") == "1" {
		var piece proxyPiece
		if q.Get("rev") == "1" {
			piece.Rev = true
			piece.From, _ = strconv.ParseFloat(q.Get("from"), 64)
			piece.Len, _ = strconv.ParseFloat(q.Get("len"), 64)
		}
		piece.Scale, _ = strconv.Atoi(q.Get("scale"))
		piece.Dn, _ = strconv.Atoi(q.Get("dn"))
		piece.Snd = q.Get("snd") == "1"
		out, ok := proxyPiecePath(p, piece)
		if !ok {
			http.NotFound(w, r)
			return
		}
		p = out
	}
	f, err := os.Open(p)
	if err != nil {
		http.NotFound(w, r)
		return
	}
	defer f.Close()
	st, err := f.Stat()
	if err != nil || st.IsDir() {
		http.NotFound(w, r)
		return
	}
	http.ServeContent(w, r, filepath.Base(p), st.ModTime(), f)
}

func (s *Server) thumbHandler(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	if r.Host != s.host || q.Get("t") != s.token {
		http.Error(w, "forbidden", http.StatusForbidden)
		return
	}
	s.mu.Lock()
	ffm := s.ffmpeg
	s.mu.Unlock()
	if ffm == "" {
		http.NotFound(w, r)
		return
	}
	at, _ := strconv.ParseFloat(q.Get("at"), 64)
	if (at < 0 && at != -1) || at > 1 { // -1: волна вместо кадра
		at = 0.1
	}
	width, _ := strconv.Atoi(q.Get("w"))
	if width < 32 || width > 1280 {
		width = 160
	}
	b := makeThumb(ffm, q.Get("p"), at, width)
	if len(b) == 0 {
		http.NotFound(w, r)
		return
	}
	w.Header().Set("Content-Type", "image/jpeg")
	w.Header().Set("Cache-Control", "private, max-age=3600")
	w.Write(b)
}
