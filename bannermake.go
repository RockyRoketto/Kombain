package main

// «Сборка баннеров» в «Утилитах»: одна картинка ложится на все шаблоны баннеров (web/bannerbg),
// под ней может лежать фоновый элемент (web/bannershapes), у обоих тень и свечение.
// Результат — папка матча <корень>\<месяц>\<день>\<матч>\ с подпапками png, jpeg и webp.
// Страница создаёт папку (bmk-begin), потом шлёт готовые баннеры по одному (bmk-one), чтобы показывать ход.

import (
	"bytes"
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"image"
	"image/png"
	"io"
	"io/fs"
	"net/http"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"sync"
	"time"
)

// bmkSlot: шаблон и его сейв-зона X, Y, ZW×ZH: туда вписывается непрозрачная часть картинки, по центру,
// не выходя за зону ни по ширине, ни по высоте. Зоны сняты с образцов автора «сейв зоны»: где нарисованы
// красные полосы (315x250, отступ 45 px сверху и снизу), зона между ними; у остальных — по белой подложке
// картинки на образце. Цветные заливки на образцах — место фона, не картинки.
type bmkSlot struct {
	Name string `json:"name"`
	W    int    `json:"w"`
	H    int    `json:"h"`
	X    int    `json:"x"`
	Y    int    `json:"y"`
	ZW   int    `json:"zw"`
	ZH   int    `json:"zh"`
	Site bool   `json:"site"` // JPEG и WebP нужны только для баннеров сайта (bannerNames)
}

var bmkSlots = []bmkSlot{
	{"4056x496_R", 4056, 496, 3333, 21, 548, 461, false},
	{"2008x328_R", 2008, 328, 1781, 77, 218, 184, false},
	{"1380x248_R", 1380, 248, 1038, 16, 260, 219, false},
	{"1030x460_R", 1030, 460, 680, 100, 307, 253, false},
	{"925x460_R", 925, 460, 554, 114, 280, 236, false},
	{"945x370_R", 945, 370, 568, 69, 280, 236, false},
	{"800x260_R", 800, 260, 513, 56, 180, 152, false},
	{"344x157_R", 344, 157, 223, 32, 97, 80, false},
	{"344x157_C", 344, 157, 119, 34, 110, 92, false},
	{"315x250", 315, 250, 0, 45, 315, 160, false},
	{"640x640", 640, 640, 187, 146, 273, 229, false},
	{"1080x390", 1080, 390, 482, 58, 120, 100, false},
	{"180x180", 180, 180, 51, 56, 81, 68, false},
	{"105x167", 105, 167, 27, 9, 53, 44, false},
}

// Подпапки матча
var bmkSub = [3]string{"png", "jpeg", "webp"}

// Site: баннер из списка старой вкладки «Баннеры», его JPEG и WebP заказчик грузит на сайт
func init() {
	for i := range bmkSlots {
		bmkSlots[i].Site = bannerWanted(bmkSlots[i].Name+".png") != ""
	}
}

func bmkSlotOf(name string) (bmkSlot, bool) {
	for _, s := range bmkSlots {
		if s.Name == name {
			return s, true
		}
	}
	return bmkSlot{}, false
}

// bmkMatchName: имя папки матча из того, что ввёл человек. Запрещённые в Windows знаки — пробелом,
// лишние пробелы и точки по краям убираем. "" — имени нет.
func bmkMatchName(s string) string {
	s = badName.ReplaceAllString(s, " ")
	s = strings.Join(strings.Fields(s), " ")
	s = strings.Trim(s, " .")
	switch strings.ToUpper(s) {
	case "CON", "PRN", "AUX", "NUL", "COM1", "COM2", "COM3", "LPT1", "LPT2", "LPT3":
		return ""
	}
	if len([]rune(s)) > 120 {
		s = strings.TrimRight(string([]rune(s)[:120]), " .")
	}
	return s
}

// bmkDir: папка матча. Месяц и день всегда двумя цифрами (11, 03), чтобы папки шли по порядку.
func bmkDir(root string, month, day int, match string) (string, error) {
	root = strings.TrimSpace(root)
	switch {
	case root == "" || !filepath.IsAbs(root):
		return "", errT("bmk.noRoot")
	case month < 1 || month > 12 || day < 1 || day > bmkDays(month):
		return "", errT("bmk.badDate")
	}
	m := bmkMatchName(match)
	if m == "" {
		return "", errT("bmk.noMatch")
	}
	return filepath.Join(root, fmt.Sprintf("%02d", month), fmt.Sprintf("%02d", day), m), nil
}

// bmkDays: дней в месяце; у февраля 29, год в пути не участвует
func bmkDays(month int) int {
	switch month {
	case 2:
		return 29
	case 4, 6, 9, 11:
		return 30
	}
	return 31
}

// bmkShapes: фоновые элементы под картинкой — PNG с прозрачностью в web/bannershapes, по имени файла без .png.
// Новый элемент — просто положить файл в папку.
func bmkShapes() []string {
	ents, _ := fs.ReadDir(webFS, "web/bannershapes")
	var out []string
	for _, e := range ents {
		if n := e.Name(); !e.IsDir() && strings.EqualFold(filepath.Ext(n), ".png") {
			out = append(out, strings.TrimSuffix(n, filepath.Ext(n)))
		}
	}
	sort.Strings(out)
	return out
}

func bmkShapeOK(name string) bool {
	for _, s := range bmkShapes() {
		if s == name {
			return true
		}
	}
	return false
}

// Баннер целиком (шаблон, элемент, картинка, тени и свечение) собирает страница на холсте: так готовый файл
// ровно такой, как превью. Сюда приходят готовые пиксели размера шаблона.

// bmkBuild: идущая сборка от bmk-begin до bmk-end. Всё это время программа занята (s.work): закрытие окна спрашивает,
// обновление ждёт. Страница пропала и не прислала bmk-end — сборка снимается сама через bmkIdle без запросов.
type bmkBuild struct {
	dir   string
	timer *time.Timer
	free  func()
}

const bmkIdle = 2 * time.Minute

var bmk = struct {
	sync.Mutex
	m map[string]*bmkBuild
}{m: map[string]*bmkBuild{}}

// bmkStart заводит сборку в папке dir и отдаёт её номер. Сборок может быть несколько: новая не ломает идущую
func (s *Server) bmkStart(dir string) string {
	var b [8]byte
	rand.Read(b[:])
	id := hex.EncodeToString(b[:])
	bmk.Lock()
	defer bmk.Unlock()
	bmk.m[id] = &bmkBuild{dir: dir, free: s.work(), timer: time.AfterFunc(bmkIdle, func() { bmkEnd(id) })}
	return id
}

// bmkUse: папка сборки id; отодвигает её снятие по простою. "" — такой сборки нет
func bmkUse(id string) string {
	bmk.Lock()
	defer bmk.Unlock()
	b := bmk.m[id]
	if b == nil {
		return ""
	}
	b.timer.Reset(bmkIdle)
	return b.dir
}

func bmkEnd(id string) {
	bmk.Lock()
	b := bmk.m[id]
	delete(bmk.m, id)
	bmk.Unlock()
	if b != nil {
		b.timer.Stop()
		b.free()
	}
}

// bmkOthers: какие матчи уже лежат в папке дня
func bmkOthers(day, except string) []string {
	ents, _ := os.ReadDir(day)
	var out []string
	for _, e := range ents {
		if e.IsDir() && !strings.EqualFold(e.Name(), except) {
			out = append(out, e.Name())
		}
	}
	sort.Strings(out)
	return out
}

// bmkOne сохраняет баннер name из готовой картинки страницы: PNG (больше 500 КБ — в 256 цветов, как во вкладке «Баннеры»),
// у баннеров сайта ещё JPEG и WebP не больше 500 КБ. Картинка не того размера, что шаблон, — ошибка.
// Ошибка бывает вместе с ответом: часть форматов сохранилась, часть нет.
func bmkOne(ctx context.Context, ffm, dir, name string, img image.Image) (map[string]any, error) {
	sl, ok := bmkSlotOf(name)
	if !ok {
		return nil, errT("err.badRequest")
	}
	if b := img.Bounds(); b.Dx() != sl.W || b.Dy() != sl.H {
		return nil, errT("bmk.badImage")
	}
	var buf bytes.Buffer
	if err := (&png.Encoder{CompressionLevel: png.BestCompression}).Encode(&buf, img); err != nil {
		return nil, err
	}
	// ffmpeg работает во временной папке: ему не помеха ни занятый старый файл, ни сетевой диск.
	// На место кладёт placeFile: он ждёт, пока файл освободится
	work, err := os.MkdirTemp("", "konv-bmk-")
	if err != nil {
		return nil, err
	}
	defer os.RemoveAll(work)
	full := filepath.Join(work, name+".png")
	if err := os.WriteFile(full, buf.Bytes(), 0o644); err != nil {
		return nil, err
	}
	// отказ одного формата не отменяет остальные; что не получилось, перечислено в ошибке
	res := map[string]any{}
	var errs []string
	miss := func(what string, err error) { errs = append(errs, what+": "+err.Error()) }
	if sl.Site {
		for i, f := range []struct{ key, ext, bad string }{{"jpg", ".jpg", "banner.jpgFailed"}, {"webp", ".webp", "banner.webpFailed"}} {
			dst := filepath.Join(dir, bmkSub[i+1], name+f.ext)
			fits, err := bannerEnc(ctx, ffm, full, dst, work)
			if err != nil {
				miss(tr(f.bad), err)
				continue
			}
			res[f.key], res[f.key+"Big"] = fileSize(dst), !fits
		}
	}
	// PNG ужимается до 256 цветов последним: JPG и WebP кодируются из полноцветного.
	// Не ужался — сохраняем полноцветный: большой файл лучше, чем никакого
	if fileSize(full) > bannerLimit {
		if _, err := shrinkPNG(ctx, ffm, full, ""); err != nil {
			miss(tr("banner.shrinkFailed"), err)
		} else {
			res["colors"] = true
		}
	}
	pngPath := filepath.Join(dir, bmkSub[0], name+".png")
	if err := placeFile(ctx, full, pngPath); err != nil {
		miss(tr("banner.pngFailed"), err)
	} else {
		res["png"], res["path"] = fileSize(pngPath), pngPath
	}
	if len(errs) > 0 {
		return res, errors.New(strings.Join(errs, "; "))
	}
	res["ok"] = true
	return res, nil
}

// bmkFiles: какие файлы должны получиться у баннера, путь от папки матча
func bmkFiles(sl bmkSlot) []string {
	out := []string{filepath.Join(bmkSub[0], sl.Name+".png")}
	if sl.Site {
		out = append(out, filepath.Join(bmkSub[1], sl.Name+".jpg"), filepath.Join(bmkSub[2], sl.Name+".webp"))
	}
	return out
}

// bmkMissing сверяет папку матча с набором: баннер → каких файлов нет на диске (или они пустые)
func bmkMissing(dir string) map[string][]string {
	out := map[string][]string{}
	for _, sl := range bmkSlots {
		for _, f := range bmkFiles(sl) {
			if fileSize(filepath.Join(dir, f)) <= 0 {
				out[sl.Name] = append(out[sl.Name], filepath.ToSlash(f))
			}
		}
	}
	return out
}

func (s *Server) bmkRoutes(mux *http.ServeMux) {
	// шаблоны для просмотра на странице
	mux.HandleFunc("/bannerbg/", func(w http.ResponseWriter, r *http.Request) {
		name := strings.TrimSuffix(strings.TrimPrefix(r.URL.Path, "/bannerbg/"), ".png")
		if _, ok := bmkSlotOf(name); r.Host != s.host || !ok {
			http.NotFound(w, r)
			return
		}
		b, err := webFS.ReadFile("web/bannerbg/" + name + ".png")
		if err != nil {
			http.NotFound(w, r)
			return
		}
		w.Header().Set("Content-Type", "image/png")
		w.Header().Set("Cache-Control", "max-age=86400")
		w.Write(b)
	})

	// фоновые элементы: только из списка bmkShapes, имя в адресе закодировано (в нём бывают пробелы)
	mux.HandleFunc("/bannershapes/", func(w http.ResponseWriter, r *http.Request) {
		name := strings.TrimSuffix(strings.TrimPrefix(r.URL.Path, "/bannershapes/"), ".png")
		if r.Host != s.host || !bmkShapeOK(name) {
			http.NotFound(w, r)
			return
		}
		b, err := webFS.ReadFile("web/bannershapes/" + name + ".png")
		if err != nil {
			http.NotFound(w, r)
			return
		}
		w.Header().Set("Content-Type", "image/png")
		w.Header().Set("Cache-Control", "max-age=86400")
		w.Write(b)
	})

	mux.HandleFunc("/api/bmk-list", s.api(func(w http.ResponseWriter, r *http.Request) {
		writeJSON(w, map[string]any{"slots": bmkSlots, "shapes": bmkShapes()})
	}))

	// «Убрать фон» у картинки для баннеров: тело — PNG из окна, ответ — PNG с прозрачностью (на диск ничего не пишется)
	mux.HandleFunc("/api/bmk-cut", s.api(func(w http.ResponseWriter, r *http.Request) {
		defer s.work()()
		fail := func(msg string, need bool) {
			writeJSON(w, map[string]any{"error": msg, "needModel": need})
		}
		data, err := io.ReadAll(io.LimitReader(r.Body, 64<<20))
		if err != nil || len(data) == 0 {
			fail(tr("err.badRequest"), false)
			return
		}
		if !bgReady() {
			fail(tr("bg.notInstalled"), true)
			return
		}
		var out []byte
		err = underAIWork(r.Context(), func() (err error) {
			out, err = bgSrv.CutPNG(r.Context(), data)
			return
		})
		if err != nil {
			fail(err.Error(), false)
			return
		}
		w.Header().Set("Content-Type", "image/png")
		w.Write(out)
	}))

	// есть ли такая папка (строка пути под выбором папки сохранения, pathline.js: plDir)
	mux.HandleFunc("/api/dir-check", s.api(func(w http.ResponseWriter, r *http.Request) {
		var body struct {
			Path string `json:"path"`
		}
		json.NewDecoder(r.Body).Decode(&body)
		p := strings.TrimSpace(body.Path)
		writeJSON(w, map[string]any{"exists": p != "" && dirExists(p), "abs": filepath.IsAbs(p)})
	}))

	// куда лягут баннеры и что из папок уже есть
	mux.HandleFunc("/api/bmk-check", s.api(func(w http.ResponseWriter, r *http.Request) {
		var body struct {
			Root  string `json:"root"`
			Month int    `json:"month"`
			Day   int    `json:"day"`
			Match string `json:"match"`
		}
		json.NewDecoder(r.Body).Decode(&body)
		root := strings.TrimSpace(body.Root)
		out := map[string]any{"rootOk": root != "" && filepath.IsAbs(root) && dirExists(root)}
		if body.Month >= 1 && body.Month <= 12 && root != "" {
			mon := filepath.Join(root, fmt.Sprintf("%02d", body.Month))
			day := filepath.Join(mon, fmt.Sprintf("%02d", body.Day))
			out["monthOk"], out["dayOk"] = dirExists(mon), dirExists(day)
			m := bmkMatchName(body.Match)
			out["others"] = bmkOthers(day, m)
			out["matchName"] = m
		}
		if dir, err := bmkDir(root, body.Month, body.Day, body.Match); err == nil {
			out["dir"], out["matchOk"] = dir, dirExists(dir)
		}
		writeJSON(w, out)
	}))

	// папка: создаёт папки и запоминает их для bmk-one
	mux.HandleFunc("/api/bmk-begin", s.api(func(w http.ResponseWriter, r *http.Request) {
		var body struct {
			Root  string `json:"root"`
			Month int    `json:"month"`
			Day   int    `json:"day"`
			Match string `json:"match"`
		}
		if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
			writeJSON(w, map[string]any{"error": tr("err.badRequest")})
			return
		}
		root := strings.TrimSpace(body.Root)
		dir, err := bmkDir(root, body.Month, body.Day, body.Match)
		if err == nil && !dirExists(root) {
			err = errT("bmk.noRoot")
		}
		if err != nil {
			writeJSON(w, map[string]any{"error": err.Error()})
			return
		}
		for _, sub := range bmkSub {
			if err := os.MkdirAll(filepath.Join(dir, sub), 0o755); err != nil {
				writeJSON(w, map[string]any{"error": err.Error()})
				return
			}
		}
		writeJSON(w, map[string]any{"id": s.bmkStart(dir), "dir": dir})
	}))

	// сверка: каких файлов набора нет в папке. Сборка продолжается: недостающее страница собирает ещё раз
	mux.HandleFunc("/api/bmk-verify", s.api(func(w http.ResponseWriter, r *http.Request) {
		var body struct {
			ID string `json:"id"`
		}
		json.NewDecoder(r.Body).Decode(&body)
		dir := bmkUse(body.ID)
		if dir == "" {
			writeJSON(w, map[string]any{"error": tr("err.badRequest")})
			return
		}
		writeJSON(w, map[string]any{"missing": bmkMissing(dir)})
	}))

	mux.HandleFunc("/api/bmk-end", s.api(func(w http.ResponseWriter, r *http.Request) {
		var body struct {
			ID string `json:"id"`
		}
		json.NewDecoder(r.Body).Decode(&body)
		bmkEnd(body.ID)
		writeJSON(w, map[string]any{"ok": true})
	}))

	// готовый баннер: ?id=…&name=…, тело — пиксели RGBA без премультипликации (getImageData), ровно W×H×4 байт.
	// Сырые пиксели, а не PNG: сжимать PNG на странице долго (секунда на 4056x496), а пережимаем мы его всё равно сами.
	mux.HandleFunc("/api/bmk-one", s.api(func(w http.ResponseWriter, r *http.Request) {
		defer s.work()()
		q := r.URL.Query()
		id, name := q.Get("id"), q.Get("name")
		dir := bmkUse(id)
		sl, ok := bmkSlotOf(name)
		if dir == "" || !ok {
			io.Copy(io.Discard, r.Body) // не дочитать тело — страница увидит обрыв связи вместо ответа
			writeJSON(w, map[string]any{"error": tr("err.badRequest")})
			return
		}
		img := image.NewNRGBA(image.Rect(0, 0, sl.W, sl.H))
		if _, err := io.ReadFull(r.Body, img.Pix); err != nil {
			writeJSON(w, map[string]any{"error": tr("bmk.badImage")})
			return
		}
		s.mu.Lock()
		ffm := s.ffmpeg
		s.mu.Unlock()
		if ffm == "" {
			writeJSON(w, map[string]any{"error": tr("err.ffmpegMissing")})
			return
		}
		res, err := bmkOne(r.Context(), ffm, dir, name, img)
		bmkUse(id)
		if err != nil {
			if res == nil {
				res = map[string]any{}
			}
			res["error"] = err.Error()
		}
		writeJSON(w, res)
	}))
}
