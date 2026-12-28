package main

import (
	"bytes"
	"crypto/sha256"
	"encoding/base64"
	"encoding/binary"
	"encoding/hex"
	"encoding/json"
	"math"
	"net/http"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"time"
)

// LUT на клип: файл .cube, таблица «цвет на входе → цвет на выходе». Файл читает только эта программа, ffmpeg и просмотр
// получают одни и те же числа: ffmpeg — готовый временный файл (lutBake), просмотр — таблицу через /api/lut (web/js/chroma.js).

const (
	lutMaxSide = 129       // точек по стороне; в ходу 17, 33 и 65
	lutMaxFile = 100 << 20 // файл больше этого не таблица цвета
	lutMaxLine = 65536     // точек в одномерной таблице
	lutBakeN   = 65        // сторона, в которую пересчитывается таблица с кривой на входе или своими пределами
	lutExt     = ".cube"
	lutHalf8   = 0.5 / 255 // lut3d отбрасывает дробную часть, просмотр округляет: полшага сравнивают их
	lutHalf16  = 0.5 / 65535
)

// colorLUT: куб n×n×n, вход 0…1 по каждой оси. Быстрее всего меняется красный, как в файле .cube.
type colorLUT struct {
	n    int
	data []float32
}

// lutParse разбирает текст .cube: трёхмерную таблицу, одномерную или обе подряд (кривая на входе и куб, так пишет Resolve).
func lutParse(raw []byte) (*colorLUT, bool) {
	raw = bytes.TrimPrefix(raw, []byte("\xef\xbb\xbf"))
	text := strings.ReplaceAll(string(raw), "\r", "\n")
	type span struct{ lo, hi [3]float64 }
	both := span{hi: [3]float64{1, 1, 1}}
	in1, in3 := both, both
	n1, n3 := 0, 0
	var vals []float64
	three := func(f []string) (v [3]float64, ok bool) {
		if len(f) < 3 {
			return v, false
		}
		for i := range v {
			x, err := strconv.ParseFloat(f[i], 64)
			if err != nil || math.IsNaN(x) || math.Abs(x) > 1e6 {
				return v, false
			}
			v[i] = x
		}
		return v, true
	}
	size := func(f []string, most int) (int, bool) {
		if len(f) < 2 {
			return 0, false
		}
		n, err := strconv.Atoi(f[1])
		return n, err == nil && n >= 2 && n <= most
	}
	for line := range strings.SplitSeq(text, "\n") {
		f := strings.Fields(line)
		if len(f) == 0 || f[0][0] == '#' {
			continue
		}
		ok := true
		switch strings.ToUpper(f[0]) {
		case "LUT_1D_SIZE":
			n1, ok = size(f, lutMaxLine)
		case "LUT_3D_SIZE":
			n3, ok = size(f, lutMaxSide)
		case "DOMAIN_MIN":
			in3.lo, ok = three(f[1:])
			in1.lo = in3.lo
		case "DOMAIN_MAX":
			in3.hi, ok = three(f[1:])
			in1.hi = in3.hi
		case "LUT_1D_INPUT_RANGE", "LUT_3D_INPUT_RANGE":
			if len(f) < 3 {
				return nil, false
			}
			var v [3]float64
			if v, ok = three([]string{f[1], f[2], f[2]}); ok {
				r := span{[3]float64{v[0], v[0], v[0]}, [3]float64{v[1], v[1], v[1]}}
				if strings.Contains(strings.ToUpper(f[0]), "1D") {
					in1 = r
				} else {
					in3 = r
				}
			}
		default:
			if c := f[0][0]; c != '-' && c != '+' && c != '.' && (c < '0' || c > '9') {
				continue // TITLE и незнакомые слова
			}
			var v [3]float64
			if v, ok = three(f); ok {
				vals = append(vals, v[:]...)
			}
		}
		if !ok {
			return nil, false
		}
	}
	if (n1 == 0 && n3 == 0) || len(vals) != 3*(n1+n3*n3*n3) {
		return nil, false
	}
	for _, s := range []span{in1, in3} {
		for i := range 3 {
			if s.hi[i] <= s.lo[i] {
				return nil, false
			}
		}
	}
	curve, cube := vals[:3*n1], vals[3*n1:]
	if n1 == 0 && in3 == both {
		l := &colorLUT{n: n3, data: make([]float32, len(cube))}
		for i, v := range cube {
			l.data[i] = float32(v)
		}
		return l, true
	}
	// остальное пересчитывается в обычный куб с входом 0…1
	unit := func(v float64, s span, i int) float64 { return min(max((v-s.lo[i])/(s.hi[i]-s.lo[i]), 0), 1) }
	n := max(lutBakeN, n3)
	l := &colorLUT{n: n, data: make([]float32, 0, 3*n*n*n)}
	for b := range n {
		for g := range n {
			for r := range n {
				c := [3]float64{float64(r) / float64(n-1), float64(g) / float64(n-1), float64(b) / float64(n-1)}
				if n1 > 0 {
					for i := range c {
						p := unit(c[i], in1, i) * float64(n1-1)
						k := min(int(p), n1-2)
						lo, hi := curve[3*k+i], curve[3*k+3+i]
						c[i] = lo + (hi-lo)*(p-float64(k))
					}
				}
				if n3 > 0 {
					for i := range c {
						c[i] = unit(c[i], in3, i)
					}
					c = lutAt(cube, n3, c)
				}
				l.data = append(l.data, float32(c[0]), float32(c[1]), float32(c[2]))
			}
		}
	}
	return l, true
}

// lutAt: цвет из куба, между точками по тетраэдрам, как lut3d в ffmpeg и lutAt в шейдере (web/js/chroma.js).
func lutAt[T float32 | float64](cube []T, n int, c [3]float64) (out [3]float64) {
	step := [3]int{3, 3 * n, 3 * n * n}
	var d [3]float64
	at := 0
	for i := range c {
		p := min(max(c[i], 0), 1) * float64(n-1)
		k := min(int(p), n-2)
		d[i] = p - float64(k)
		at += k * step[i]
	}
	// от ближнего угла к дальнему: сначала по оси с большей дробной частью
	ax := [3]int{0, 1, 2}
	for _, p := range [][2]int{{0, 1}, {1, 2}, {0, 1}} {
		if d[ax[p[1]]] > d[ax[p[0]]] {
			ax[p[0]], ax[p[1]] = ax[p[1]], ax[p[0]]
		}
	}
	for i := range out {
		k := at + i
		v := float64(cube[k])
		out[i] = v
		for _, a := range ax {
			k += step[a]
			next := float64(cube[k])
			out[i] += (next - v) * d[a]
			v = next
		}
	}
	return out
}

type lutKept struct {
	mod  time.Time
	size int64
	lut  *colorLUT
}

var (
	lutMu    sync.Mutex
	lutCache = map[string]lutKept{} // прочитанные файлы: один LUT бывает на многих клипах
)

// lutLoad читает файл .cube. Изменённый файл читается заново.
func lutLoad(path string) (*colorLUT, error) {
	name := filepath.Base(path)
	st, err := os.Stat(path)
	if err != nil || st.IsDir() {
		return nil, errT("lut.missing", name)
	}
	if !strings.EqualFold(filepath.Ext(path), lutExt) || st.Size() > lutMaxFile {
		return nil, errT("lut.bad", name)
	}
	lutMu.Lock()
	defer lutMu.Unlock()
	if k, ok := lutCache[path]; ok && k.size == st.Size() && k.mod.Equal(st.ModTime()) {
		return k.lut, nil
	}
	raw, err := os.ReadFile(path)
	if err != nil {
		return nil, errT("lut.missing", name)
	}
	l, ok := lutParse(raw)
	if !ok {
		return nil, errT("lut.bad", name)
	}
	if len(lutCache) >= 8 {
		clear(lutCache)
	}
	lutCache[path] = lutKept{st.ModTime(), st.Size(), l}
	return l, nil
}

// lutBake пишет временный .cube для ffmpeg. Сила уже внутри: таблица смешана с исходным цветом, это то же самое,
// что смешать картинки. Имя по содержимому: одинаковые клипы берут один файл. Убирают его вместе с файлами субтитров.
func lutBake(path string, amount float64, deep bool) (string, error) {
	l, err := lutLoad(path)
	if err != nil {
		return "", err
	}
	half := lutHalf8
	if deep {
		half = lutHalf16
	}
	var b bytes.Buffer
	b.WriteString("LUT_3D_SIZE " + strconv.Itoa(l.n) + "\n")
	line := make([]byte, 0, 64)
	for i := 0; i < len(l.data); i += 3 {
		at := i / 3
		own := [3]int{at % l.n, at / l.n % l.n, at / l.n / l.n}
		line = line[:0]
		for ch, k := range own {
			v := float64(k) / float64(l.n-1)
			v += amount*(float64(l.data[i+ch])-v) + half
			line = append(strconv.AppendFloat(line, v, 'f', 7, 64), ' ')
		}
		line[len(line)-1] = '\n'
		b.Write(line)
	}
	sum := sha256.Sum256(b.Bytes())
	name := filepath.Join(subsDir(), "lut-"+hex.EncodeToString(sum[:8])+lutExt)
	if st, err := os.Stat(name); err == nil && st.Size() == int64(b.Len()) {
		return name, nil
	}
	tmp, err := subsTemp(lutExt, b.String())
	if err != nil {
		return "", err
	}
	if err := os.Rename(tmp, name); err != nil {
		return tmp, nil // такой файл уже открыт другим рендером: хватит и своего
	}
	return name, nil
}

// tlLuts готовит таблицы клипам, которым они нужны
func tlLuts(tracks [][]tlClip) error {
	for t := range tracks {
		for i := range tracks[t] {
			c := &tracks[t][i]
			if (!c.si.video && c.Adj == nil) || !c.hasLut() {
				continue
			}
			name, err := lutBake(c.Lut, c.lutAmount(), c.gradeDeep())
			if err != nil {
				return err
			}
			c.lut = name
		}
	}
	return nil
}

func (c Clip) lutAmount() float64 {
	if c.LutA == nil {
		return 1
	}
	return *c.LutA
}

func (c Clip) hasLut() bool { return c.Lut != "" && c.lutAmount() > 0 }

func (s *Server) lutRoutes(mux *http.ServeMux) {
	mux.HandleFunc("/api/pick-lut", s.api(func(w http.ResponseWriter, r *http.Request) {
		p, err := pickLut()
		res := map[string]any{"path": p}
		if err != nil {
			res["error"] = err.Error()
		}
		writeJSON(w, res)
	}))
	// таблица для просмотра: сторона куба и числа float32 (младший байт первый) в base64
	mux.HandleFunc("/api/lut", s.api(func(w http.ResponseWriter, r *http.Request) {
		var body struct {
			Path string `json:"path"`
		}
		json.NewDecoder(r.Body).Decode(&body)
		l, err := lutLoad(body.Path)
		if err != nil {
			writeJSON(w, map[string]any{"error": err.Error()})
			return
		}
		raw := make([]byte, 0, 4*len(l.data))
		for _, v := range l.data {
			raw = binary.LittleEndian.AppendUint32(raw, math.Float32bits(v))
		}
		writeJSON(w, map[string]any{"n": l.n, "data": base64.StdEncoding.EncodeToString(raw)})
	}))
}
