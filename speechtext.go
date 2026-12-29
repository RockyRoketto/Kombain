package main

// «Монтаж по тексту»: слова записи с границами, по которым их можно вырезать (web/js/textcut.js).
// Распознаётся не весь файл, а кусок, который занимают выбранные клипы. Готовое хранится на диске: повторно открыть панель ничего не стоит.

import (
	"bufio"
	"context"
	"crypto/sha256"
	"encoding/binary"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"math"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
)

const (
	wordStep  = 0.01 // секунд между замерами громкости
	wordSnap  = 0.07 // начало слова ищет самое тихое место не дальше этого. Дальше нельзя: глухие «с» и «т» сойдут за тишину
	wordPull  = 6.0  // дБ: на столько тише должно быть место на краю этой окрестности, чтобы уйти к нему
	wordApart = 0.04 // слова не слипаются
	speechPad = 1.0  // секунд вокруг нужного куска: слово на краю слышно целиком
	speechOne = 40   // столько файлов помнится
)

type speechWord struct {
	T string  `json:"t"`
	A float64 `json:"a"` // секунды файла
	B float64 `json:"b"` // здесь слово отзвучало; дальше до следующего — пауза
}

type speechText struct {
	Path  string       `json:"path"`
	Model string       `json:"model"`
	Lang  string       `json:"lang"`
	From  float64      `json:"from"`
	To    float64      `json:"to"`
	Words []speechWord `json:"words"`
}

func speechDir() string { return filepath.Join(cacheDir(), "speech") }

// wordLevels: громкость в дБ каждую сотую секунды, окно 30 мс вокруг неё. Вход — wav 16 бит, 16 кГц, моно.
func wordLevels(r io.Reader) ([]float64, error) {
	br := bufio.NewReaderSize(r, 1<<16)
	head := make([]byte, 12)
	if _, err := io.ReadFull(br, head); err != nil {
		return nil, err
	}
	for { // до куска data бывают другие
		h := make([]byte, 8)
		if _, err := io.ReadFull(br, h); err != nil {
			return nil, err
		}
		if string(h[:4]) == "data" {
			break
		}
		n := int64(binary.LittleEndian.Uint32(h[4:]))
		if _, err := io.CopyN(io.Discard, br, n+n&1); err != nil {
			return nil, err
		}
	}
	const half = 80 // отсчётов в 5 мс
	var e []float64
	buf := make([]byte, half*2)
	for {
		n, err := io.ReadFull(br, buf)
		sum := 0.0
		for i := 0; i+1 < n; i += 2 {
			v := float64(int16(binary.LittleEndian.Uint16(buf[i:]))) / 32768
			sum += v * v
		}
		if n > 0 {
			e = append(e, sum)
		}
		if err == io.EOF || err == io.ErrUnexpectedEOF {
			break
		}
		if err != nil {
			return nil, err
		}
	}
	lv := make([]float64, (len(e)+1)/2)
	for i := range lv {
		a, b, sum := max(2*i-3, 0), min(2*i+3, len(e)), 0.0
		for _, v := range e[a:b] {
			sum += v
		}
		lv[i] = 10 * math.Log10(sum/float64((b-a)*half)+1e-9)
	}
	return lv, nil
}

func wordLevelsFile(wav string) []float64 {
	f, err := os.Open(wav)
	if err != nil {
		return nil
	}
	defer f.Close()
	lv, err := wordLevels(f)
	if err != nil {
		return nil
	}
	return lv
}

// wordsToQuiet двигает начала слов в самое тихое место рядом
func wordsToQuiet(words []whisperWord, lv []float64) []whisperWord {
	last := 0.0
	for i := range words {
		w := &words[i]
		best, at := math.Inf(1), w.Start
		for k := max(int(math.Ceil((w.Start-wordSnap)/wordStep-1e-6)), 0); k < len(lv) && float64(k)*wordStep <= w.Start+wordSnap+1e-6; k++ {
			t := float64(k) * wordStep
			if v := lv[k] + wordPull*math.Abs(t-w.Start)/wordSnap; v < best {
				best, at = v, t
			}
		}
		if i > 0 {
			at = max(at, last+wordApart)
		}
		at = math.Round(at*1000) / 1000
		w.Start, w.End = at, max(w.End, at+wordMinDur)
		last = at
	}
	return words
}

// speechWords: слово кончается там, где начинается тишина перед следующим
func speechWords(words []whisperWord, lv []float64, shift, dur float64) []speechWord {
	db := make([]int, len(lv))
	for i, v := range lv {
		db[i] = int(math.Round(v))
	}
	th := float64(quietAuto(db))
	out := make([]speechWord, 0, len(words))
	for i, w := range words {
		next := dur
		if i+1 < len(words) {
			next = words[i+1].Start
		}
		k := min(int(math.Round(next/wordStep)), len(lv))
		for k > 0 && float64(k-1)*wordStep > w.Start+wordMinDur && lv[k-1] < th {
			k--
		}
		end := next
		if len(lv) > 0 {
			end = min(float64(k)*wordStep, next)
		}
		r := func(v float64) float64 { return math.Round((v+shift)*1000) / 1000 }
		out = append(out, speechWord{w.Text, r(w.Start), r(max(end, w.Start+wordApart))})
	}
	return out
}

var speechMu sync.Mutex

func speechFile(key string) string {
	h := sha256.Sum256([]byte(key))
	return filepath.Join(speechDir(), hex.EncodeToString(h[:12])+".json")
}

func speechKept(key string) []speechText {
	var list []speechText
	if b, err := os.ReadFile(speechFile(key)); err == nil {
		json.Unmarshal(b, &list)
	}
	return list
}

// speechFind: готовый текст, если он покрывает нужный кусок
func speechFind(q speechText) *speechText {
	key, ok := fileKey(q.Path)
	if !ok {
		return nil
	}
	speechMu.Lock()
	defer speechMu.Unlock()
	for _, x := range speechKept(key) {
		if x.Model == q.Model && x.Lang == q.Lang && x.From <= q.From+.05 && x.To >= q.To-.05 {
			return &x
		}
	}
	return nil
}

func speechKeep(key string, x speechText) error {
	speechMu.Lock()
	defer speechMu.Unlock()
	list := []speechText{x}
	for _, o := range speechKept(key) {
		if len(list) < 8 && !(o.Model == x.Model && o.Lang == x.Lang && o.From >= x.From && o.To <= x.To) {
			list = append(list, o)
		}
	}
	if err := os.MkdirAll(speechDir(), 0o755); err != nil {
		return err
	}
	speechPrune()
	b, err := json.Marshal(list)
	if err != nil {
		return err
	}
	return os.WriteFile(speechFile(key), b, 0o644)
}

// speechPrune оставляет место новому файлу, убирая самые старые
func speechPrune() {
	entries, _ := os.ReadDir(speechDir())
	for len(entries) >= speechOne {
		old := 0
		for i := range entries {
			a, e1 := entries[i].Info()
			b, e2 := entries[old].Info()
			if e1 == nil && e2 == nil && a.ModTime().Before(b.ModTime()) {
				old = i
			}
		}
		os.Remove(filepath.Join(speechDir(), entries[old].Name()))
		entries = append(entries[:old], entries[old+1:]...)
	}
}

// speechCutArgs: кусок звука файла. aresample: звук, который начинается позже картинки, остаётся на своём месте.
func speechCutArgs(mi MediaInfo, src string, from, to float64, rate, out string) []string {
	in, af := soundCut(mi, from, to-from)
	return append(append([]string{"-hide_banner", "-loglevel", "error", "-nostdin", "-y"}, in...), "-i", src, "-map", "0:a:0", "-vn",
		"-af", af, "-ac", "1", "-ar", rate, "-c:a", "pcm_s16le", "-f", "wav", out)
}

func speechRun(ctx context.Context, ffm string, q speechText) error {
	key, ok := fileKey(q.Path)
	if !ok {
		return errT("media.notFound")
	}
	mp, err := whisperReady(ctx, q.Model)
	if err != nil {
		return err
	}
	work, err := whisperWork()
	if err != nil {
		return err
	}
	defer os.RemoveAll(work)
	whisperSet("audio", 0)
	q.From = max(q.From-speechPad, 0)
	q.To += speechPad
	wav := filepath.Join(work, "audio.wav")
	cmd := exec.CommandContext(ctx, ffm, speechCutArgs(getMediaInfo(ffm, q.Path), q.Path, q.From, q.To, "16000", wav)...)
	hide(cmd)
	if err := runTied(cmd); err != nil {
		if ctx.Err() != nil {
			return ctx.Err()
		}
		return errT("mont.levelFail")
	}
	words, lv, err := whisperHear(ctx, mp, wav, filepath.Join(work, "out"), q.Lang, q.Model)
	if err != nil {
		return err
	}
	if len(words) == 0 {
		return errT("whisper.noSpeech")
	}
	q.Words = speechWords(words, lv, q.From, float64(len(lv))*wordStep)
	return speechKeep(key, q)
}

// speechQuery приводит запрос страницы к тому виду, в котором текст хранится
func speechQuery(q speechText) (speechText, error) {
	if !mediaExt[strings.ToLower(filepath.Ext(q.Path))] || !(q.From >= 0) || !(q.To > q.From) || math.IsInf(q.To, 0) {
		return q, errT("err.badRequest")
	}
	q.Model, q.Lang = whisperPick(q.Model, q.Lang)
	q.Words = nil
	return q, nil
}

func speechStart(ffm string, q speechText) error {
	return whisperBegin("text", ffm, func(ctx context.Context) (string, []SubCue, error) { return "", nil, speechRun(ctx, ffm, q) })
}

// speechWavHandler: звук вокруг выреза, чтобы стык играл без задержки на перемотку
func (s *Server) speechWavHandler(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	if r.Host != s.host || q.Get("t") != s.token {
		http.Error(w, "forbidden", http.StatusForbidden)
		return
	}
	s.mu.Lock()
	ffm := s.ffmpeg
	s.mu.Unlock()
	from, e1 := strconv.ParseFloat(q.Get("a"), 64)
	to, e2 := strconv.ParseFloat(q.Get("b"), 64)
	p := q.Get("p")
	if errors.Join(e1, e2) != nil || !(from >= 0) || !(to > from) || to-from > 120 || ffm == "" || !mediaExt[strings.ToLower(filepath.Ext(p))] {
		http.NotFound(w, r)
		return
	}
	b, _ := runQuiet(ffm, soundLevelTimeout, speechCutArgs(getMediaInfo(ffm, p), p, from, to, "48000", "-")...)
	if len(b) == 0 {
		http.NotFound(w, r)
		return
	}
	w.Header().Set("Content-Type", "audio/wav")
	w.Write(b)
}
