package main

// «QR-коды», вид «Нейросеть»: код с серыми модулями уходит в очередь генератора как основа (img2img), модель
// рисует по нему картинку. Варианты не попадают в галерею генератора: очередь кладёт их во временную папку
// инструмента (genSaveFor по genAddReq.Dest), страница проверяет каждый (qr-ai-check) и показывает плиткой.
// Сохраняется только выбранное, через обычную выгрузку QR (qr-save, qr-file). Временное убирается при запуске
// программы, по просьбе страницы (qr-ai-drop) и по возрасту.

import (
	"bytes"
	"encoding/json"
	"image"
	"image/png"
	"net/http"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"time"
)

// qrAIDest: метка задачи генератора «картинка для QR» (genAddReq.Dest)
const qrAIDest = "qr"

// qrAIStrength: сила по умолчанию. 0,6 — код ещё виден в композиции, а картинка уже своя
const qrAIStrength = 0.6

// qrTmpAge: столько живут забытые варианты (программа не закрывалась, страница не убрала)
const qrTmpAge = 12 * time.Hour

func qrTmpDir() string { return filepath.Join(cacheDir(), "qr") }

// qrTmpOwn: путь — PNG прямо во временной папке QR (не глубже и не снаружи)
func qrTmpOwn(p string) bool {
	if p == "" || !strings.EqualFold(filepath.Ext(p), ".png") || !filepath.IsAbs(p) {
		return false
	}
	return strings.EqualFold(filepath.Dir(filepath.Clean(p)), filepath.Clean(qrTmpDir()))
}

// qrTmpSave: вариант задачи «для QR» — просто PNG во временной папке, без .json и подписи генератора
func qrTmpSave(t GenTask, i int, b []byte) (string, error) {
	dir := qrTmpDir()
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return "", err
	}
	p, _ := genVariant(t, i)
	path := filepath.Join(dir, time.Now().Format("150405")+"-"+strconv.Itoa(t.ID)+"-"+strconv.Itoa(i)+"-"+strconv.FormatInt(p.Seed, 10)+".png")
	return path, os.WriteFile(path, b, 0o644)
}

// genSaveFor: куда очередь кладёт готовую картинку: задачи QR — во временную папку, остальное — в галерею
func genSaveFor(gallery, qr func(GenTask, int, []byte) (string, error)) func(GenTask, int, []byte) (string, error) {
	return func(t GenTask, i int, b []byte) (string, error) {
		if t.Req.Dest == qrAIDest {
			return qr(t, i, b)
		}
		return gallery(t, i, b)
	}
}

// qrTmpClean: удалить временные варианты старше age (0 — все)
func qrTmpClean(age time.Duration) {
	list, err := os.ReadDir(qrTmpDir())
	if err != nil {
		return
	}
	for _, e := range list {
		if e.IsDir() {
			continue
		}
		if age > 0 {
			if fi, err := e.Info(); err != nil || time.Since(fi.ModTime()) < age {
				continue
			}
		}
		os.Remove(filepath.Join(qrTmpDir(), e.Name()))
	}
}

var qrTmpOnce sync.Once

// qrAIReq: запрос страницы. Png — код с серыми модулями в размере модели.
type qrAIReq struct {
	Model    string  `json:"model"`
	Prompt   string  `json:"prompt"`
	Strength float64 `json:"strength"`
	Count    int     `json:"count"`
	Seed     int64   `json:"seed"`
	Png      []byte  `json:"png"`
}

// qrAIParams: параметры движка для вариантов по коду. Основа — PNG страницы (стороны кратны 8, до 2048);
// сила 0,2–0,95 (0 — по умолчанию), вариантов 1–8.
func qrAIParams(in qrAIReq, m genModelInfo) (GenParams, genAddReq, int, error) {
	in.Prompt = strings.TrimSpace(in.Prompt)
	if in.Prompt == "" {
		return GenParams{}, genAddReq{}, 0, errT("ai.noPrompt")
	}
	if !bytes.HasPrefix(in.Png, pngMagic) {
		return GenParams{}, genAddReq{}, 0, errT("err.colorFile")
	}
	cfg, err := png.DecodeConfig(bytes.NewReader(in.Png))
	if err != nil || cfg.Width < 256 || cfg.Height < 256 || cfg.Width > 2048 || cfg.Height > 2048 {
		return GenParams{}, genAddReq{}, 0, errT("err.colorFile")
	}
	seed := in.Seed
	if seed == 0 {
		seed = -1
	}
	req := genAddReq{Model: m.ID, Prompt: in.Prompt, Preset: "none", Seed: seed, Dest: qrAIDest}
	p := genBuild(req, m)
	p.Init, p.Width, p.Height = in.Png, cfg.Width&^7, cfg.Height&^7
	p.Strength = qrAIStrength
	if in.Strength > 0 {
		p.Strength = min(max(in.Strength, 0.2), 0.95)
	}
	n := min(max(in.Count, 1), 8)
	req.Count = n
	return p, req, n, nil
}

func (s *Server) qrAIRoutes(mux *http.ServeMux) {
	// варианты прошлого запуска больше никому не нужны
	qrTmpOnce.Do(func() { go qrTmpClean(0) })

	mux.HandleFunc("/api/qr-ai", s.api(func(w http.ResponseWriter, r *http.Request) {
		var body qrAIReq
		if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 32<<20)).Decode(&body); err != nil {
			writeJSON(w, map[string]any{"error": tr("err.badRequest")})
			return
		}
		m, ok := genModelByID(body.Model)
		if !ok {
			writeJSON(w, map[string]any{"error": tr("ai.noModel")})
			return
		}
		p, req, n, err := qrAIParams(body, m)
		if err != nil {
			writeJSON(w, map[string]any{"error": err.Error()})
			return
		}
		qrTmpClean(qrTmpAge)
		id := genQueueGet().Add(m.ID, p, n, req)
		writeJSON(w, map[string]any{"id": id, "width": p.Width, "height": p.Height})
	}))

	// проверить готовый вариант из временной папки
	mux.HandleFunc("/api/qr-ai-check", s.api(func(w http.ResponseWriter, r *http.Request) {
		var body struct {
			Path string `json:"path"`
			Want string `json:"want"`
		}
		json.NewDecoder(http.MaxBytesReader(w, r.Body, 1<<20)).Decode(&body)
		if !qrTmpOwn(body.Path) {
			writeJSON(w, map[string]any{"error": tr("err.noFile")})
			return
		}
		f, err := os.Open(body.Path)
		if err != nil {
			writeJSON(w, map[string]any{"error": tr("err.noFile")})
			return
		}
		img, _, err := image.Decode(f)
		f.Close()
		if err != nil {
			writeJSON(w, map[string]any{"error": tr("err.colorFile")})
			return
		}
		writeJSON(w, qrCheck(img, body.Want))
	}))

	// страница больше не показывает эти варианты (новый запуск, другой вид): удалить
	mux.HandleFunc("/api/qr-ai-drop", s.api(func(w http.ResponseWriter, r *http.Request) {
		var body struct {
			Paths []string `json:"paths"`
		}
		json.NewDecoder(http.MaxBytesReader(w, r.Body, 1<<20)).Decode(&body)
		n := 0
		for _, p := range body.Paths {
			if qrTmpOwn(p) && os.Remove(p) == nil {
				n++
			}
		}
		writeJSON(w, map[string]any{"removed": n})
	}))
}
