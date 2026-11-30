package main

// Инструмент «QR-коды» (вкладка «Утилиты»). Здесь матрица кода (skip2/go-qrcode, MIT), проверка, что готовая
// картинка читается (gozxing, MIT), и запись файлов. Рисует и оформляет код страница (web/js/qr.js):
// canvas для PNG, JPG и WebP, отдельная векторная сборка для SVG.

import (
	"bytes"
	"encoding/base64"
	"encoding/json"
	"image"
	"image/color"
	stddraw "image/draw"
	_ "image/jpeg"
	"image/png"
	"net/http"
	"os"
	"path/filepath"
	"strings"

	"github.com/makiuchi-d/gozxing"
	zxqr "github.com/makiuchi-d/gozxing/qrcode"
	qrcode "github.com/skip2/go-qrcode"
	"golang.org/x/image/draw"
)

// qrMaxText: столько байт влезает в QR 40-й версии с коррекцией L; больше не пробуем
const qrMaxText = 2953

// qrMatrix: модули кода без тихой зоны, строками из '0' и '1'; ecc — L, M, Q или H
type qrMatrix struct {
	Size    int      `json:"size"`
	Version int      `json:"version"`
	Ecc     string   `json:"ecc"`
	Rows    []string `json:"rows"`
}

var qrLevels = map[string]qrcode.RecoveryLevel{"L": qrcode.Low, "M": qrcode.Medium, "Q": qrcode.High, "H": qrcode.Highest}

// qrEncode: матрица для текста. Пустой или слишком длинный текст — ошибка с понятным текстом.
func qrEncode(text, ecc string) (qrMatrix, error) {
	lvl, ok := qrLevels[ecc]
	if !ok {
		ecc, lvl = "M", qrcode.Medium
	}
	if text == "" {
		return qrMatrix{}, errT("err.qrEmpty")
	}
	if len(text) > qrMaxText {
		return qrMatrix{}, errT("err.qrLong")
	}
	q, err := qrcode.New(text, lvl)
	if err != nil {
		return qrMatrix{}, errT("err.qrLong")
	}
	q.DisableBorder = true
	bm := q.Bitmap()
	m := qrMatrix{Size: len(bm), Version: q.VersionNumber, Ecc: ecc, Rows: make([]string, len(bm))}
	row := make([]byte, len(bm))
	for y, r := range bm {
		for x, v := range r {
			row[x] = '0'
			if v {
				row[x] = '1'
			}
		}
		m.Rows[y] = string(row)
	}
	return m, nil
}

// qrDecode: текст кода на картинке (пусто — не прочиталось). Прозрачное кладётся на белое.
func qrDecode(img image.Image) string {
	bmp, err := gozxing.NewBinaryBitmapFromImage(img)
	if err != nil {
		return ""
	}
	hints := map[gozxing.DecodeHintType]interface{}{
		gozxing.DecodeHintType_TRY_HARDER:    true,
		gozxing.DecodeHintType_CHARACTER_SET: "UTF-8",
	}
	res, err := zxqr.NewQRCodeReader().Decode(bmp, hints)
	if err != nil {
		return ""
	}
	return res.GetText()
}

// qrFlat: картинка на белом фоне (прозрачные места белые, как на бумаге)
func qrFlat(src image.Image) *image.RGBA {
	b := src.Bounds()
	dst := image.NewRGBA(image.Rect(0, 0, b.Dx(), b.Dy()))
	stddraw.Draw(dst, dst.Bounds(), image.NewUniform(color.White), image.Point{}, stddraw.Src)
	stddraw.Draw(dst, dst.Bounds(), src, b.Min, stddraw.Over)
	return dst
}

// qrScale: уменьшенная копия, длинная сторона side
func qrScale(src image.Image, side int) *image.RGBA {
	b := src.Bounds()
	w, h := side, side
	if b.Dx() > b.Dy() {
		h = max(1, side*b.Dy()/b.Dx())
	} else {
		w = max(1, side*b.Dx()/b.Dy())
	}
	dst := image.NewRGBA(image.Rect(0, 0, w, h))
	draw.CatmullRom.Scale(dst, dst.Bounds(), src, b, draw.Src, nil)
	return dst
}

// qrBlur: лёгкое размытие — дважды среднее по квадрату 3×3 (близко к гауссу с сигмой около 1 точки)
func qrBlur(src *image.RGBA) *image.RGBA {
	cur := src
	for pass := 0; pass < 2; pass++ {
		b := cur.Bounds()
		out := image.NewRGBA(b)
		for y := b.Min.Y; y < b.Max.Y; y++ {
			for x := b.Min.X; x < b.Max.X; x++ {
				var r, g, bl, n int
				for dy := -1; dy <= 1; dy++ {
					for dx := -1; dx <= 1; dx++ {
						xx, yy := x+dx, y+dy
						if xx < b.Min.X || yy < b.Min.Y || xx >= b.Max.X || yy >= b.Max.Y {
							continue
						}
						o := cur.PixOffset(xx, yy)
						r += int(cur.Pix[o])
						g += int(cur.Pix[o+1])
						bl += int(cur.Pix[o+2])
						n++
					}
				}
				o := out.PixOffset(x, y)
				out.Pix[o], out.Pix[o+1], out.Pix[o+2], out.Pix[o+3] = uint8(r/n), uint8(g/n), uint8(bl/n), 255
			}
		}
		cur = out
	}
	return cur
}

// qrInvert: светлое на тёмном → тёмное на светлом (так видит код камера, которая умеет «перевёрнутые»)
func qrInvert(src *image.RGBA) *image.RGBA {
	out := image.NewRGBA(src.Bounds())
	for i := 0; i < len(src.Pix); i += 4 {
		out.Pix[i], out.Pix[i+1], out.Pix[i+2], out.Pix[i+3] = 255-src.Pix[i], 255-src.Pix[i+1], 255-src.Pix[i+2], 255
	}
	return out
}

// qrCheckRes: что вышло на трёх проверках. Level: ok (все три), limit (читается не во всех трёх или только
// перевёрнутым), bad (не читается ни в одной или читается не тот текст).
type qrCheckRes struct {
	Full     bool   `json:"full"`
	Small    bool   `json:"small"`
	Blur     bool   `json:"blur"`
	Inverted bool   `json:"inverted"` // прочиталось только после переворота цветов
	Wrong    bool   `json:"wrong"`    // прочиталось, но не тот текст
	Level    string `json:"level"`
}

// qrSmallSide: размер «мелкой» проверки — примерно так код выглядит на экране телефона или в углу листовки
const qrSmallSide = 150

// qrCheck: прочитать готовую картинку в полный размер, уменьшенной до 150 точек и с лёгким размытием.
// want — что должно прочитаться.
func qrCheck(img image.Image, want string) qrCheckRes {
	flat := qrFlat(img)
	var res qrCheckRes
	try := func(im *image.RGBA) (ok, wrong bool) {
		got := qrDecode(im)
		return got == want, got != "" && got != want
	}
	big := flat
	if flat.Bounds().Dx() > 1200 || flat.Bounds().Dy() > 1200 {
		big = qrScale(flat, 1200) // огромные картинки читаем уменьшенными: быстрее и для сканера то же самое
	}
	small := qrScale(flat, qrSmallSide)
	blur := qrBlur(qrScale(flat, 2*qrSmallSide))
	var w1, w2, w3 bool
	res.Full, w1 = try(big)
	res.Small, w2 = try(small)
	res.Blur, w3 = try(blur)
	read := res.Full || res.Small || res.Blur
	if !read && !(w1 || w2 || w3) {
		res.Full, _ = try(qrInvert(big))
		res.Small, _ = try(qrInvert(small))
		res.Blur, _ = try(qrInvert(blur))
		read = res.Full || res.Small || res.Blur
		res.Inverted = read
	}
	res.Wrong = !read && (w1 || w2 || w3)
	switch {
	case !read:
		res.Level = "bad"
	case res.Full && res.Small && res.Blur && !res.Inverted:
		res.Level = "ok"
	default:
		res.Level = "limit"
	}
	return res
}

// qrFileBytes: файл от страницы. PNG, JPG и WebP — base64, SVG — текстом. Проверяется подпись формата.
func qrFileBytes(ext, data string) ([]byte, error) {
	if ext == "svg" {
		s := strings.TrimSpace(data)
		if !strings.HasPrefix(s, "<svg") || !strings.HasSuffix(s, "</svg>") {
			return nil, errT("err.colorFile")
		}
		return []byte(s + "\n"), nil
	}
	b, err := base64.StdEncoding.DecodeString(data)
	if err != nil {
		return nil, errT("err.colorFile")
	}
	ok := false
	switch ext {
	case "png":
		ok = bytes.HasPrefix(b, pngMagic)
	case "jpg":
		ok = bytes.HasPrefix(b, []byte{0xFF, 0xD8, 0xFF})
	case "webp":
		ok = len(b) > 12 && string(b[:4]) == "RIFF" && string(b[8:12]) == "WEBP"
	default:
		return nil, errT("err.badRequest")
	}
	if !ok {
		return nil, errT("err.colorFile")
	}
	return b, nil
}

// qrFileName: основа имени файла из подписи или содержимого: без схемы ссылки, запрещённых знаков и лишней длины
func qrFileName(name string) string {
	name = strings.TrimSpace(name)
	for _, p := range []string{"https://", "http://", "mailto:", "tel:", "WIFI:", "BEGIN:VCARD", "BEGIN:VEVENT", "SMSTO:", "geo:"} {
		if len(name) >= len(p) && strings.EqualFold(name[:len(p)], p) {
			name = name[len(p):]
		}
	}
	name = strings.TrimSuffix(name, "/")
	name = strings.NewReplacer("/", "-", "\\", "-", "?", "-", "&", "-", "=", "-", ":", "_", "\n", " ", "\r", "").Replace(name)
	if r := []rune(name); len(r) > 60 {
		name = strings.TrimSpace(string(r[:60]))
	}
	name = safeName(name)
	if name == "file" {
		name = "qr"
	}
	return name
}

// qrWriteInto: записать файл в папку под свободным именем (как «имя (2).png»); вернуть путь
func qrWriteInto(dir, name, ext, data string) (string, error) {
	b, err := qrFileBytes(ext, data)
	if err != nil {
		return "", err
	}
	if dir == "" {
		return "", errT("err.badRequest")
	}
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return "", err
	}
	path := favFreePath(dir, qrFileName(name), "."+ext)
	return path, os.WriteFile(path, b, 0o644)
}

func (s *Server) qrRoutes(mux *http.ServeMux) {
	// матрица кода для текста
	mux.HandleFunc("/api/qr-make", s.api(func(w http.ResponseWriter, r *http.Request) {
		var body struct {
			Text string `json:"text"`
			Ecc  string `json:"ecc"`
		}
		json.NewDecoder(http.MaxBytesReader(w, r.Body, 1<<20)).Decode(&body)
		m, err := qrEncode(body.Text, body.Ecc)
		if err != nil {
			writeJSON(w, map[string]any{"error": err.Error()})
			return
		}
		writeJSON(w, m)
	}))

	// проверка готовой картинки (PNG из canvas)
	mux.HandleFunc("/api/qr-check", s.api(func(w http.ResponseWriter, r *http.Request) {
		var body struct {
			Png  []byte `json:"png"`
			Want string `json:"want"`
		}
		if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 32<<20)).Decode(&body); err != nil {
			writeJSON(w, map[string]any{"error": tr("err.badRequest")})
			return
		}
		img, _, err := image.Decode(bytes.NewReader(body.Png))
		if err != nil {
			writeJSON(w, map[string]any{"error": tr("err.colorFile")})
			return
		}
		writeJSON(w, qrCheck(img, body.Want))
	}))

	// один код: спросить, куда сохранить
	mux.HandleFunc("/api/qr-save", s.api(func(w http.ResponseWriter, r *http.Request) {
		var body struct {
			Ext  string `json:"ext"`
			Name string `json:"name"`
			Data string `json:"data"`
		}
		if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 64<<20)).Decode(&body); err != nil {
			writeJSON(w, map[string]any{"error": tr("err.badRequest")})
			return
		}
		b, err := qrFileBytes(body.Ext, body.Data)
		if err != nil {
			writeJSON(w, map[string]any{"error": err.Error()})
			return
		}
		path, err := pickQRSave(body.Ext, qrFileName(body.Name)+"."+body.Ext)
		if err == nil && path != "" {
			err = os.WriteFile(path, b, 0o644)
		}
		if err != nil {
			writeJSON(w, map[string]any{"error": err.Error()})
			return
		}
		writeJSON(w, map[string]any{"path": path})
	}))

	// копировать картинку в буфер обмена (PNG и CF_DIB, как в галерее генератора)
	mux.HandleFunc("/api/qr-copy", s.api(func(w http.ResponseWriter, r *http.Request) {
		var body struct {
			Png []byte `json:"png"`
		}
		if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 64<<20)).Decode(&body); err != nil || !bytes.HasPrefix(body.Png, pngMagic) {
			writeJSON(w, map[string]any{"error": tr("err.colorFile")})
			return
		}
		img, err := png.Decode(bytes.NewReader(body.Png))
		if err == nil {
			err = copyImage(body.Png, genDIB(img))
		}
		if err != nil {
			writeJSON(w, map[string]any{"error": err.Error()})
			return
		}
		writeJSON(w, map[string]any{"ok": true})
	}))

	// пакет: файл за файлом в выбранную папку
	mux.HandleFunc("/api/qr-file", s.api(func(w http.ResponseWriter, r *http.Request) {
		var body struct {
			Dir  string `json:"dir"`
			Ext  string `json:"ext"`
			Name string `json:"name"`
			Data string `json:"data"`
		}
		if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 64<<20)).Decode(&body); err != nil {
			writeJSON(w, map[string]any{"error": tr("err.badRequest")})
			return
		}
		if !filepath.IsAbs(body.Dir) {
			writeJSON(w, map[string]any{"error": tr("err.qrDir")})
			return
		}
		path, err := qrWriteInto(body.Dir, body.Name, body.Ext, body.Data)
		if err != nil {
			writeJSON(w, map[string]any{"error": err.Error()})
			return
		}
		writeJSON(w, map[string]any{"path": path})
	}))
}
