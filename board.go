package main

// Вкладка «Доска»: сведения о картинках и их уменьшенные копии для поля (web/js/board*.js).
// Поле рисует копии 256, 512, 1024 и 2048 по масштабу, оригинал нужен только вблизи: его режет на плитки worker страницы.
// Копии делаются по требованию страницы и лежат в кэше: пропали — сделаются заново.

import (
	"bytes"
	"crypto/sha256"
	"encoding/binary"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"image"
	"image/jpeg"
	"image/png"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"runtime"
	"slices"
	"strconv"
	"strings"
	"sync"
	"time"

	_ "golang.org/x/image/bmp"
	"golang.org/x/image/draw"
)

const (
	boardMaxPx    = 150_000_000 // больше не берём: раскодированная картинка займёт сотни мегабайт и в программе, и в окне
	boardKeepAge  = 30 * 24 * time.Hour
	boardKeepSize = 2 << 30
)

var (
	boardSizes = []int{2048, 1024, 512, 256} // по убыванию; 256 есть всегда и пишется последней: она есть — готовы все
	boardExts  = []string{".jpg", ".jpeg", ".jfif", ".png", ".webp", ".gif", ".bmp"}
	boardSem   = make(chan struct{}, min(4, max(1, runtime.NumCPU()/2))) // не занимать слабый процессор целиком
	boardMk    = struct {
		sync.Mutex
		run map[string]*boardJob
	}{run: map[string]*boardJob{}}
)

type boardJob struct {
	done chan struct{}
	err  error
}

func boardDir() string { return filepath.Join(cacheDir(), "board") }

func boardFileOK(p string) bool {
	return slices.Contains(boardExts, strings.ToLower(filepath.Ext(p)))
}

func boardFilter() string { return "*" + strings.Join(boardExts, ";*") }

// boardMemMB: сколько мегабайт раскодированных картинок держать странице. Компьютер «на 8 ГБ» показывает чуть меньше восьми.
func boardMemMB(ram uint64) int {
	switch gb := float64(ram) / (1 << 30); {
	case ram == 0:
		return 250
	case gb <= 8.5:
		return 150
	case gb <= 16.5:
		return 250
	}
	return 400
}

type boardPic struct {
	Path string `json:"path"`
	W    int    `json:"w"`
	H    int    `json:"h"`
}

// boardInfo: размер картинки на экране, то есть уже с поворотом снимка
func boardInfo(p string) (boardPic, error) {
	pic := boardPic{Path: p}
	if !boardFileOK(p) {
		return pic, image.ErrFormat
	}
	f, err := os.Open(p)
	if err != nil {
		return pic, err
	}
	defer f.Close()
	c, _, err := image.DecodeConfig(f)
	if err != nil {
		return pic, err
	}
	if c.Width < 1 || c.Height < 1 || int64(c.Width)*int64(c.Height) > boardMaxPx {
		return pic, errors.New("size")
	}
	pic.W, pic.H = c.Width, c.Height
	if _, err := f.Seek(0, io.SeekStart); err != nil {
		return pic, err
	}
	head, _ := io.ReadAll(io.LimitReader(f, 1<<20)) // поворот записан в начале файла
	if jpegOrientation(head) >= 5 {
		pic.W, pic.H = pic.H, pic.W
	}
	return pic, nil
}

func boardStem(key string) string {
	sum := sha256.Sum256([]byte(key))
	return filepath.Join(boardDir(), hex.EncodeToString(sum[:12]))
}

func boardCopyPath(stem string, size int) string { return stem + "-" + strconv.Itoa(size) }

// boardCopy: путь к копии; если копий ещё нет, делает сразу все. Одну картинку одновременно готовит одна задача.
func boardCopy(p string, size int) (string, error) {
	key, ok := fileKey(p)
	if !ok {
		return "", os.ErrNotExist
	}
	if boardStored(p) { // имя уже по содержимому: копии переживают и повторное открытие доски
		key = filepath.Base(p)
	}
	stem := boardStem(key)
	if !fileExists(boardCopyPath(stem, 256)) {
		boardMk.Lock()
		j := boardMk.run[stem]
		if j == nil {
			j = &boardJob{done: make(chan struct{})}
			boardMk.run[stem] = j
			go boardWork(j, p, stem)
		}
		boardMk.Unlock()
		if <-j.done; j.err != nil {
			return "", j.err
		}
	}
	out := boardCopyPath(stem, size)
	if !fileExists(out) {
		return "", os.ErrNotExist
	}
	return out, nil
}

func boardWork(j *boardJob, p, stem string) {
	boardSem <- struct{}{}
	defer func() {
		if e := recover(); e != nil { // битый файл не должен уронить программу
			j.err = fmt.Errorf("%v", e)
		}
		<-boardSem
		boardMk.Lock()
		delete(boardMk.run, stem)
		boardMk.Unlock()
		close(j.done)
	}()
	runtime.LockOSThread() // без Unlock: поток с пониженным приоритетом закончится вместе с задачей
	lowerThread()
	if !fileExists(boardCopyPath(stem, 256)) { // пока ждали очереди, копии мог сделать предыдущий запрос
		j.err = boardMake(p, stem)
	}
}

// boardMake: копии всех нужных размеров, каждая следующая из предыдущей. Прозрачные картинки в PNG, остальные в JPEG.
func boardMake(p, stem string) error {
	if _, err := boardInfo(p); err != nil {
		return err
	}
	data, err := os.ReadFile(p)
	if err != nil {
		return err
	}
	img, _, err := image.Decode(bytes.NewReader(data))
	if err != nil {
		return err
	}
	turn, icc := jpegOrientation(data), []byte(nil)
	if _, cmyk := img.(*image.CMYK); !cmyk {
		icc = jpegICC(data)
	}
	full := max(img.Bounds().Dx(), img.Bounds().Dy())
	for _, s := range boardSizes {
		if s >= full && s != 256 {
			continue
		}
		if b := img.Bounds(); max(b.Dx(), b.Dy()) > s {
			m := max(b.Dx(), b.Dy())
			d := image.NewRGBA(image.Rect(0, 0, max(1, b.Dx()*s/m), max(1, b.Dy()*s/m)))
			draw.ApproxBiLinear.Scale(d, d.Rect, img, b, draw.Src, nil)
			img = d
		}
		img, turn = orientImage(img, turn), 1 // уже уменьшенную: поворот целого снимка стоил бы лишних сотен мегабайт
		var out bytes.Buffer
		if o, ok := img.(interface{ Opaque() bool }); ok && !o.Opaque() {
			err = (&png.Encoder{CompressionLevel: png.BestSpeed}).Encode(&out, img)
		} else {
			err = jpeg.Encode(&out, img, &jpeg.Options{Quality: 85})
		}
		if err != nil {
			return err
		}
		b := out.Bytes()
		if len(icc) > 0 && b[0] == 0xFF { // тот же цвет, что у оригинала: иначе он сменится, когда вблизи загрузится оригинал
			b = slices.Concat(b[:2], icc, b[2:])
		}
		if err := writeFileAtomic(boardCopyPath(stem, s), b); err != nil {
			return err
		}
	}
	return nil
}

// jpegICC: куски цветового профиля RGB из JPEG как есть, вместе с заголовками; нет профиля — nil
func jpegICC(d []byte) []byte {
	const tag = "ICC_PROFILE\x00"
	var out []byte
	if len(d) < 4 || d[0] != 0xFF || d[1] != 0xD8 {
		return nil
	}
	for i := 2; i+4 <= len(d) && d[i] == 0xFF && d[i+1] != 0xDA && d[i+1] != 0xD9; {
		n := int(binary.BigEndian.Uint16(d[i+2:]))
		if n < 2 || i+2+n > len(d) {
			break
		}
		seg := d[i+4 : i+2+n]
		if d[i+1] == 0xE2 && len(seg) > 14 && string(seg[:12]) == tag {
			// в первом куске по смещению 16 — цветовая модель профиля
			if len(out) == 0 && (len(seg) < 14+20 || string(seg[14+16:14+20]) != "RGB ") {
				return nil
			}
			out = append(out, d[i:i+2+n]...)
		}
		i += 2 + n
	}
	return out
}

// boardPrune убирает давние копии и самые старые сверх предела
func boardPrune(now time.Time) {
	entries, err := os.ReadDir(boardDir())
	if err != nil {
		return
	}
	var list []os.FileInfo
	for _, e := range entries {
		if st, err := e.Info(); err == nil && !e.IsDir() {
			list = append(list, st)
		}
	}
	slices.SortFunc(list, func(a, b os.FileInfo) int { return b.ModTime().Compare(a.ModTime()) })
	var sum int64
	for _, st := range list {
		if sum += st.Size(); sum > boardKeepSize || now.Sub(st.ModTime()) > boardKeepAge {
			os.Remove(filepath.Join(boardDir(), st.Name()))
			// без крупной копии убираем и мелкую: по ней boardCopy судит, что готовы все, и крупная не появилась бы снова
			if i := strings.LastIndexByte(st.Name(), '-'); i > 0 {
				os.Remove(boardCopyPath(filepath.Join(boardDir(), st.Name()[:i]), 256))
			}
		}
	}
}

func (s *Server) boardRoutes(mux *http.ServeMux) {
	s.boardFileRoutes(mux)
	s.boardExportRoutes(mux)
	// презентация: окно на весь монитор и обратно; ok=false — своего окна нет (браузер)
	mux.HandleFunc("/api/window-full", s.api(func(w http.ResponseWriter, r *http.Request) {
		var body struct {
			On bool `json:"on"`
		}
		json.NewDecoder(r.Body).Decode(&body)
		writeJSON(w, map[string]any{"ok": windowFull(body.On)})
	}))
	// картинка с доски для другой вкладки: тело — сам файл
	mux.HandleFunc("/api/board-give", s.api(func(w http.ResponseWriter, r *http.Request) {
		f, err := boardGive(boardOutDir(), r.URL.Query().Get("name"), r.Body)
		if err != nil {
			writeJSON(w, map[string]any{"error": err.Error()})
			return
		}
		writeJSON(w, f)
	}))
	mux.HandleFunc("/api/pick-images", s.api(func(w http.ResponseWriter, r *http.Request) {
		paths, err := pickImages()
		res := map[string]any{"files": infos(paths)}
		if err != nil {
			res["error"] = err.Error()
		}
		writeJSON(w, res)
	}))

	// добавить картинки: копии исходников в board-src, их размеры и предел памяти страницы; bad — имена файлов, которые прочитать не вышло
	mux.HandleFunc("/api/board-info", s.api(func(w http.ResponseWriter, r *http.Request) {
		var body struct {
			Paths []string `json:"paths"`
		}
		json.NewDecoder(http.MaxBytesReader(w, r.Body, 16<<20)).Decode(&body)
		pics, bad := []boardPic{}, []string{}
		for _, p := range body.Paths {
			if pic, err := boardImport(p); err == nil {
				pics = append(pics, pic)
			} else {
				bad = append(bad, filepath.Base(p))
			}
		}
		writeJSON(w, map[string]any{"pics": pics, "bad": bad, "mem": boardMemMB(totalRAM())})
	}))

	// l=256…2048 — копия, l=0 — оригинал
	mux.HandleFunc("/board-img", func(w http.ResponseWriter, r *http.Request) {
		q := r.URL.Query()
		if r.Host != s.host || q.Get("t") != s.token {
			http.Error(w, "forbidden", http.StatusForbidden)
			return
		}
		p := q.Get("p")
		size, err := strconv.Atoi(q.Get("l"))
		if err != nil || !boardFileOK(p) || size != 0 && !slices.Contains(boardSizes, size) {
			http.NotFound(w, r)
			return
		}
		if size != 0 {
			if p, err = boardCopy(p, size); err != nil {
				http.NotFound(w, r)
				return
			}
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
		w.Header().Set("Cache-Control", "no-store") // копии уже на диске, вторые в кэше окна не нужны
		http.ServeContent(w, r, filepath.Base(p), st.ModTime(), f)
	})
}
