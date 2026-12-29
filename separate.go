package main

// «Разделить на голос и музыку» (web/js/separate.js): нейросеть достаёт из звука голос, музыка — это исходный звук минус голос,
// поэтому вместе они дают ровно то, что было. Считает audiocpp_cli из папки ИИ (движок audio), модели вида separate
// ставятся через каталог (aisetup.go). Сначала пробуем видеокарту (Vulkan), не вышло — процессор.
// Оба файла ложатся рядом с исходным, как стоп-кадр. Задача одна за раз, страница спрашивает её состояние.

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"math"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
	"sync"
	"time"
)

const (
	sepFine  = "sep-melband"
	sepLight = "sep-htdemucs"

	sepWhole  = 600.0     // файл не длиннее этого делится целиком: края клипов потом можно тянуть
	sepMargin = 10.0      // у длинного файла — только нужный кусок с запасом по краям
	sepMax    = 3 * 3600. // WAV на 44,1 кГц не держит больше 4 ГБ, а движок держит весь звук в памяти
	sepFineGB = 4.0       // видеопамяти, с которой предлагаем точную модель

	sepHz = 44100 // с другой частотой модели не работают
)

type sepStatus struct {
	Active bool    `json:"active"`
	Stage  string  `json:"stage,omitempty"` // wait (видеокарта занята), prep, run, save
	Pct    float64 `json:"pct"`             // −1 — модель не говорит, сколько сделала
	Secs   float64 `json:"secs"`            // сколько уже идёт
	CPU    bool    `json:"cpu"`             // считает процессор
	Err    string  `json:"error,omitempty"`
	Voice  string  `json:"voice,omitempty"` // готовые файлы
	Music  string  `json:"music,omitempty"`
	Start  float64 `json:"start"` // с какой секунды исходного файла они начинаются
	id     int
	t0     time.Time
}

type sepResult struct {
	voice, music string
	start        float64
}

var (
	sepMu     sync.Mutex
	sepSt     sepStatus
	sepCancel context.CancelFunc
	sepDone   = map[string]sepResult{} // уже разделённое: после отмены и повтора считать заново не нужно
)

func sepState() sepStatus {
	sepMu.Lock()
	defer sepMu.Unlock()
	st := sepSt
	if st.Active {
		st.Secs = time.Since(st.t0).Seconds()
	}
	return st
}

func sepSet(fn func(*sepStatus)) {
	sepMu.Lock()
	fn(&sepSt)
	sepMu.Unlock()
}

func sepStop() {
	sepMu.Lock()
	defer sepMu.Unlock()
	if sepCancel != nil {
		sepCancel()
	}
}

// sepModelPath: файл установленной модели; пусто — не стоит
func sepModelPath(id string) string {
	in := aiLoadInstalled()
	m, ok := in.model(id)
	if !ok || m.Kind != "separate" {
		return ""
	}
	for _, f := range m.Files {
		if p := filepath.Join(aiModelsDir(), filepath.FromSlash(f.Path)); fileExists(p) {
			return p
		}
	}
	return ""
}

func sepEngine() (CatEngine, bool) {
	c, err := aiCatalog()
	if err != nil {
		return CatEngine{}, false
	}
	return aiEngineFor(c, "audio")
}

func sepReady(id string) bool {
	e, ok := sepEngine()
	return ok && aiEngineReady(e) && sepModelPath(id) != ""
}

// sepRange: какой кусок файла делить (from, to — что просит монтаж)
func sepRange(dur, from, to float64) (start, length float64) {
	if dur <= sepWhole {
		return 0, dur
	}
	start = math.Floor(max(from-sepMargin, 0))
	end := min(to+sepMargin, dur)
	return start, end - start
}

// sepProgress читает журнал движка: точная модель сообщает длину звука, шаг и каждый готовый кусок
type sepProgress struct{ frames, step, n float64 }

func (p *sepProgress) line(s string) float64 {
	f := strings.Fields(s)
	if len(f) < 2 {
		return -1
	}
	key, val := f[len(f)-2], f[len(f)-1]
	switch {
	case strings.HasSuffix(key, ".session.frames"):
		p.frames, _ = strconv.ParseFloat(val, 64)
	case strings.HasSuffix(key, ".session.step"):
		p.step, _ = strconv.ParseFloat(val, 64)
	case strings.HasSuffix(key, ".istft_ms"):
		p.n++
	}
	if p.frames <= 0 || p.step <= 0 || p.n == 0 {
		return -1
	}
	return min(p.n/math.Ceil(p.frames/p.step), 1) * 100
}

func sepArgs(model, backend, in, out string, threads int) []string {
	return []string{"--task", "sep", "--model", model, "--backend", backend, "--threads", strconv.Itoa(threads),
		"--audio", in, "--out-dir", out, "--log"}
}

func sepRunEngine(ctx context.Context, exe, model, backend, dir string) error {
	cmd := exec.CommandContext(ctx, exe, sepArgs(model, backend, "in.wav", "out", min(max(runtime.NumCPU()-1, 1), 8))...)
	cmd.Dir = dir
	hide(cmd)
	pr, pw := io.Pipe()
	cmd.Stdout, cmd.Stderr = pw, pw
	if err := startTied(cmd); err != nil {
		return err
	}
	var last string
	done := make(chan struct{})
	go func() {
		defer close(done)
		var p sepProgress
		sc := bufio.NewScanner(pr)
		sc.Buffer(make([]byte, 64<<10), 1<<20)
		for sc.Scan() {
			s := strings.TrimSpace(sc.Text())
			if strings.Contains(s, "failed") || strings.Contains(s, "error") {
				last = s
			}
			if v := p.line(s); v >= 0 {
				sepSet(func(st *sepStatus) { st.Pct = v })
			}
		}
		io.Copy(io.Discard, pr)
	}()
	err := cmd.Wait()
	pw.Close()
	<-done
	if err != nil && ctx.Err() == nil {
		if last == "" {
			last = err.Error()
		}
		return errors.New(last)
	}
	if err == nil && !fileExists(filepath.Join(dir, "out", "vocals.wav")) {
		return errors.New("no vocals.wav")
	}
	return err
}

func sepFFmpeg(ctx context.Context, ffm string, args ...string) error {
	cmd := exec.CommandContext(ctx, ffm, append([]string{"-hide_banner", "-loglevel", "error", "-nostdin", "-y"}, args...)...)
	hide(cmd)
	var stderr bytes.Buffer
	cmd.Stderr = &stderr
	err := runTied(cmd)
	if msg := strings.TrimSpace(stderr.String()); err != nil && msg != "" && ctx.Err() == nil {
		return errors.New(msg)
	}
	return err
}

func secArg(v float64) string { return strconv.FormatFloat(v, 'f', 3, 64) }

// sepInArgs: кусок файла в WAV ровно нужной длины. aresample: звук, который начинается позже картинки, остаётся на своём
// месте; apad: звук короче картинки дополняется тишиной, иначе у клипа не хватило бы файла.
func sepInArgs(mi MediaInfo, src, wav string, start, length float64) []string {
	in, af := soundCut(mi, start, length)
	return append(in, "-i", src, "-map", "0:a:0", "-vn", "-af", af+",apad",
		"-t", secArg(length), "-ar", strconv.Itoa(sepHz), "-ac", "2", "-c:a", "pcm_s16le", wav)
}

// sepOutArgs: голос как есть, музыка — исходный звук минус голос
func sepOutArgs(mix, voc, voice, music string) []string {
	return []string{"-i", mix, "-i", voc, "-filter_complex",
		"[1:a]asplit[v][w];[w]aeval=-val(0)|-val(1)[neg];[0:a][neg]amix=inputs=2:duration=first:normalize=0[m]",
		"-map", "[v]", "-c:a", "flac", "-sample_fmt", "s16", voice, "-map", "[m]", "-c:a", "flac", "-sample_fmt", "s16", music}
}

// sepPlace кладёт готовую пару рядом с исходным файлом под одним номером. Чужие файлы не трогает.
// Папка только для чтения или временная — в общую папку результатов.
func sepPlace(src, voice, music string) (string, string, error) {
	stem := strings.TrimSuffix(filepath.Base(src), filepath.Ext(src))
	try := func(dir string) (string, string, error) {
		if err := os.MkdirAll(dir, 0o755); err != nil {
			return "", "", err
		}
		for i := 1; i < 1000; i++ {
			num := ""
			if i > 1 {
				num = fmt.Sprintf(" %d", i)
			}
			name := func(key string) string { return filepath.Join(dir, stem+" ("+tr(key)+num+").flac") }
			v, m := name("sep.nameVoice"), name("sep.nameMusic")
			if fileExists(v) || fileExists(m) {
				continue
			}
			if err := sepCopy(voice, v); err != nil {
				return "", "", err
			}
			if err := sepCopy(music, m); err != nil {
				os.Remove(v)
				return "", "", err
			}
			return v, m, nil
		}
		return "", "", os.ErrExist
	}
	dir := filepath.Dir(src)
	if isTemp(src) {
		return try(defaultOut())
	}
	v, m, err := try(dir)
	if err != nil {
		return try(defaultOut())
	}
	return v, m, nil
}

func sepCopy(src, dst string) error {
	in, err := os.Open(src)
	if err != nil {
		return err
	}
	defer in.Close()
	out, err := os.OpenFile(dst, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0o644)
	if err != nil {
		return err
	}
	_, err = io.Copy(out, in)
	if e := out.Close(); err == nil {
		err = e
	}
	if err != nil {
		os.Remove(dst)
	}
	return err
}

func sepRun(ctx context.Context, ffm, src, home, model string, from, to float64) (sepResult, error) {
	var res sepResult
	_, probe := runQuiet(ffm, 20*time.Second, "-hide_banner", "-i", src)
	dur := parseMediaInfo(string(probe)).Dur
	if dur <= 0 {
		return res, errT("mont.levelFail")
	}
	start, length := sepRange(dur, from, to)
	if length > sepMax {
		return res, errT("sep.long")
	}
	key, ok := fileKey(src)
	if !ok {
		return res, errT("media.notFound")
	}
	key = fmt.Sprintf("%s|%s|%.3f|%.3f", key, model, start, length)
	sepMu.Lock()
	old, ok := sepDone[key]
	sepMu.Unlock()
	if ok && fileExists(old.voice) && fileExists(old.music) {
		return old, nil
	}
	e, _ := sepEngine()
	exe, mp := filepath.Join(aiEngineDir("audio"), e.Exe), sepModelPath(model)
	if mp == "" || !fileExists(exe) {
		return res, errT("sep.notInstalled")
	}
	if err := os.MkdirAll(cacheDir(), 0o755); err != nil {
		return res, err
	}
	dir, err := os.MkdirTemp(cacheDir(), "sep-")
	if err != nil {
		return res, err
	}
	defer os.RemoveAll(dir)
	in := func(name string) string { return filepath.Join(dir, name) }
	if err := sepFFmpeg(ctx, ffm, sepInArgs(getMediaInfo(ffm, src), src, in("in.wav"), start, length)...); err != nil {
		return res, err
	}
	sepSet(func(st *sepStatus) { st.Stage = "wait" })
	err = underAIWork(ctx, func() error {
		aiGPU.take("sep", nil) // модель картинок и помощник отдают видеопамять
		defer aiGPU.drop("sep")
		sepSet(func(st *sepStatus) { st.Stage, st.Pct = "run", -1 })
		err := sepRunEngine(ctx, exe, mp, "vulkan", dir)
		if err == nil || ctx.Err() != nil {
			return err
		}
		sepSet(func(st *sepStatus) { st.CPU, st.Pct = true, -1 })
		return sepRunEngine(ctx, exe, mp, "cpu", dir)
	})
	if err != nil {
		if ctx.Err() == nil {
			err = errT("sep.failed", err.Error())
		}
		return res, err
	}
	sepSet(func(st *sepStatus) { st.Stage, st.Pct = "save", -1 })
	if err := sepFFmpeg(ctx, ffm, sepOutArgs(in("in.wav"), in("out/vocals.wav"), in("voice.flac"), in("music.flac"))...); err != nil {
		return res, err
	}
	if err := ctx.Err(); err != nil {
		return res, err
	}
	res.start = start
	if res.voice, res.music, err = sepPlace(home, in("voice.flac"), in("music.flac")); err != nil {
		return res, err
	}
	sepMu.Lock()
	sepDone[key] = res
	sepMu.Unlock()
	return res, nil
}

// sepStart запускает разделение в фоне. home: рядом с каким файлом и под каким именем класть результат; у звука композиции это не src
func sepStart(ffm, src, home, model string, from, to float64) error {
	sepMu.Lock()
	defer sepMu.Unlock()
	if sepSt.Active {
		return errT("sep.busy")
	}
	ctx, cancel := context.WithCancel(context.Background())
	sepCancel = cancel
	sepSt = sepStatus{Active: true, Stage: "prep", Pct: -1, id: sepSt.id + 1, t0: time.Now()}
	go func() {
		defer cancel()
		res, err := sepRun(ctx, ffm, src, home, model, from, to)
		sepSet(func(st *sepStatus) {
			sepCancel = nil
			*st = sepStatus{id: st.id, Voice: res.voice, Music: res.music, Start: res.start}
			if err != nil {
				*st = sepStatus{id: st.id}
				if ctx.Err() == nil {
					st.Err = err.Error()
				}
			}
		})
	}()
	return nil
}

// sepPick: какую модель предложить: точную, если хватает видеопамяти (без видеокарты она в разы медленнее самого звука)
func sepPick(vramMB float64) string {
	if vramMB >= sepFineGB*1024-512 {
		return sepFine
	}
	return sepLight
}

func (s *Server) sepRoutes(mux *http.ServeMux) {
	mux.HandleFunc("/api/sep-info", s.api(func(w http.ResponseWriter, r *http.Request) {
		c, _ := aiCatalog()
		in := aiLoadInstalled()
		models := []map[string]any{}
		for _, id := range []string{sepFine, sepLight} {
			steps, _ := aiSteps(c, in, []string{id})
			models = append(models, map[string]any{"id": id, "ready": sepReady(id), "size": aiStepsSize(steps)})
		}
		writeJSON(w, map[string]any{"models": models, "pick": sepPick(hwVRAMTotal()), "install": aiInstaller.state(), "job": sepState()})
	}))
	mux.HandleFunc("/api/sep-state", s.api(func(w http.ResponseWriter, r *http.Request) {
		writeJSON(w, map[string]any{"install": aiInstaller.state(), "job": sepState()})
	}))
	mux.HandleFunc("/api/sep-start", s.api(func(w http.ResponseWriter, r *http.Request) {
		var body struct {
			Path  string  `json:"path"`
			Model string  `json:"model"`
			From  float64 `json:"from"`
			To    float64 `json:"to"`
			// у композиции: файл, рядом с которым класть голос и музыку, и её имя
			Near string `json:"near"`
			Name string `json:"name"`
		}
		json.NewDecoder(r.Body).Decode(&body)
		s.mu.Lock()
		ffm := s.ffmpeg
		s.mu.Unlock()
		if ffm == "" || !mediaExt[strings.ToLower(filepath.Ext(body.Path))] || !fileExists(body.Path) {
			writeJSON(w, map[string]any{"error": tr("media.notFound")})
			return
		}
		if !sepReady(body.Model) {
			writeJSON(w, map[string]any{"error": tr("sep.notInstalled")})
			return
		}
		home := body.Path
		if body.Near != "" {
			home = filepath.Join(filepath.Dir(body.Near), safeName(body.Name)+".flac")
		}
		if err := sepStart(ffm, body.Path, home, body.Model, max(body.From, 0), max(body.To, 0)); err != nil {
			writeJSON(w, map[string]any{"error": err.Error()})
			return
		}
		writeJSON(w, map[string]any{"ok": true})
	}))
	mux.HandleFunc("/api/sep-stop", s.api(func(w http.ResponseWriter, r *http.Request) {
		sepStop()
		writeJSON(w, map[string]any{"ok": true})
	}))
}
