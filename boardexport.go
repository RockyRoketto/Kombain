package main

// «Выгрузить» доску в PNG или PDF (web/js/boardexport.js). Саму картинку рисует страница: там те же стикеры, текст
// и стрелки, что на поле, а картинки берутся из оригиналов. Программа спрашивает, куда сохранить, принимает готовое
// и пишет файл. PDF — одна страница с одной картинкой (pdf_images.go).

import (
	"context"
	"encoding/json"
	"image"
	"image/color"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
)

const (
	boardExportMax  = 1 << 30 // тело запроса: PNG на 100 Мп в разы меньше
	boardExportSide = 16384   // больше страница не рисует (BD_EXP_SIDE), и PDF такую сторону ещё принимает
)

var boardExports struct {
	sync.Mutex
	n    int
	dest map[int]string // куда выбрали сохранить: страница своих путей не присылает
}

// boardExportDest дописывает расширение, если его не дописал диалог; про такой файл он не спрашивал, чужой не затираем
func boardExportDest(p, ext string) string {
	if strings.EqualFold(filepath.Ext(p), "."+ext) {
		return p
	}
	out := p + "." + ext
	for n := 2; n < 1000; n++ {
		if _, err := os.Lstat(out); err != nil {
			break
		}
		out = p + " (" + strconv.Itoa(n) + ")." + ext
	}
	return out
}

func boardExportTicket(path string) int {
	boardExports.Lock()
	defer boardExports.Unlock()
	if boardExports.dest == nil {
		boardExports.dest = map[int]string{}
	}
	boardExports.n++
	boardExports.dest[boardExports.n] = path
	return boardExports.n
}

// boardExportWrite пишет присланное в path: png — как есть, pdf — из присланного JPEG. Прежний файл цел, пока новый не готов.
func boardExportWrite(path string, r io.Reader) (size int64, err error) {
	part := path + ".part"
	f, err := os.Create(part)
	if err != nil {
		return 0, err
	}
	defer os.Remove(part) // после переименования удалять уже нечего
	_, err = io.Copy(f, r)
	if e := f.Close(); err == nil {
		err = e
	}
	if err != nil {
		return 0, err
	}
	pdf := strings.EqualFold(filepath.Ext(path), ".pdf")
	cfg, format, err := boardExportCheck(part)
	if err != nil || pdf && format != "jpeg" || !pdf && format != "png" {
		return 0, errBoardBad
	}
	if !pdf {
		if err := replaceFile(context.Background(), part, path); err != nil {
			return 0, err
		}
		return fileSize(path), nil
	}
	data, err := os.ReadFile(part)
	if err != nil {
		return 0, err
	}
	// свой временный файл: openImgPDF пишет в имя + ".part", а он занят присланным JPEG
	job, err := openImgPDF(path + ".pdf-tmp")
	if err != nil {
		return 0, err
	}
	job.dst = path
	job.pw.addPage(&pdfImg{data: data, filter: "DCTDecode", gray: cfg.ColorModel == color.GrayModel, w: cfg.Width, h: cfg.Height, orient: 1}, ImgPDFOpts{Page: "fit"})
	if err := job.pw.finish(); err != nil {
		job.f.Close()
		os.Remove(path + ".pdf-tmp.part")
		return 0, err
	}
	if err := job.f.Close(); err != nil {
		os.Remove(path + ".pdf-tmp.part")
		return 0, err
	}
	if err := replaceFile(context.Background(), path+".pdf-tmp.part", path); err != nil {
		os.Remove(path + ".pdf-tmp.part")
		return 0, err
	}
	return fileSize(path), nil
}

func boardExportCheck(p string) (image.Config, string, error) {
	f, err := os.Open(p)
	if err != nil {
		return image.Config{}, "", err
	}
	defer f.Close()
	cfg, format, err := image.DecodeConfig(f)
	if err == nil && (cfg.Width < 1 || cfg.Height < 1 || cfg.Width > boardExportSide || cfg.Height > boardExportSide) {
		err = errBoardBad
	}
	return cfg, format, err
}

func (s *Server) boardExportRoutes(mux *http.ServeMux) {
	// спросить, куда сохранить, до рисования: большая доска рисуется долго
	mux.HandleFunc("/api/board-export-pick", s.api(func(w http.ResponseWriter, r *http.Request) {
		var b struct {
			Format string `json:"format"`
			Name   string `json:"name"`
		}
		if json.NewDecoder(http.MaxBytesReader(w, r.Body, 1<<20)).Decode(&b) != nil || b.Format != "png" && b.Format != "pdf" {
			writeJSON(w, map[string]any{"error": tr("err.badRequest")})
			return
		}
		p, err := pickBoardExport(b.Format, boardFileName(b.Name)+"."+b.Format)
		if err != nil {
			writeJSON(w, map[string]any{"error": err.Error()})
			return
		}
		if p == "" {
			writeJSON(w, map[string]any{})
			return
		}
		p = boardExportDest(p, b.Format)
		writeJSON(w, map[string]any{"id": boardExportTicket(p), "path": p, "name": filepath.Base(p)})
	}))

	// тело — PNG, а для PDF — JPEG
	mux.HandleFunc("/api/board-export", s.api(func(w http.ResponseWriter, r *http.Request) {
		id, _ := strconv.Atoi(r.URL.Query().Get("id"))
		boardExports.Lock()
		p := boardExports.dest[id]
		delete(boardExports.dest, id)
		boardExports.Unlock()
		if p == "" {
			writeJSON(w, map[string]any{"error": tr("err.badRequest")})
			return
		}
		size, err := boardExportWrite(p, http.MaxBytesReader(w, r.Body, boardExportMax))
		if err != nil {
			writeJSON(w, map[string]any{"error": boardErr(err, p)})
			return
		}
		writeJSON(w, map[string]any{"path": p, "size": size})
	}))
}
