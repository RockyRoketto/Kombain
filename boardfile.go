package main

// Файл доски (.kboard): ZIP, внутри board.json, картинки img/<хеш>.<расширение> и миниатюра thumb.jpg.
// Пока доска открыта, её картинки лежат в общей папке cache\board-src под именем по содержимому: одинаковая картинка
// хранится один раз, исходник можно удалить, а копии для поля (board.go) не делаются заново.
// Файл могли прислать, поэтому из него ничего не берётся на веру: имена внутри никогда не становятся путями на диске.

import (
	"archive/zip"
	"bufio"
	"bytes"
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/binary"
	"encoding/hex"
	"encoding/json"
	"errors"
	"image/jpeg"
	"io"
	"math"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"sync"
	"time"
	"unicode/utf8"
)

const (
	boardExt      = ".kboard"
	boardApp      = "kombain-board"
	boardVersion  = 8 // 2 — появился текст, 3 — стикеры и разделы, 4 — стрелки, правки картинок, группы и закрепление, 5 — поворот и шрифт текста, 6 — карандаш и фигуры, 7 — маркер и скотч, 8 — штампы; новый вид предметов — поднять: прежняя программа откажется открыть, а не потеряет их молча
	boardMaxJSON  = 16 << 20
	boardMaxDir   = 4 << 20 // оглавление ZIP
	boardMaxItems = 5000
	boardMaxImg   = 512 << 20
	boardMaxFile  = int64(3500) << 20 // до 4 ГБ: дальше нужен ZIP64, его не пишем и не читаем
	boardMaxThumb = 1 << 20
	boardMaxPos   = 1e8
	boardMaxName  = 100
	boardMaxText  = 20000 // знаков в одном тексте
	boardMaxTitle = 200   // в названии раздела
	boardMaxFont  = 100   // в имени шрифта
	boardMaxPts   = 4000  // точек в линии карандаша

	boardSrcAge  = 30 * 24 * time.Hour
	boardSrcSize = 4 << 30
)

var (
	boardSrcRe = regexp.MustCompile(`^[0-9a-f]{32}\.[a-z]{3,4}$`)
	boardZipMu sync.Mutex // запись, переименование и чтение досок по очереди

	// цвета стикеров, текста и разделов: BD_COLS в boardnote.js
	boardCols = []string{"sand", "clay", "rose", "plum", "blue", "teal", "moss", "gray"}
	// виды фигур: BD_SHAPES в boardink.js
	boardShapes = []string{"rect", "oval", "tri", "dia", "star"}
	// маркер и скотч: BD_INKS в boardink.js
	boardBrushes = []string{"mark", "tape"}
	// принты скотча: BD_PRINTS в boardink.js
	boardPrints = []string{"stripe", "dots", "check", "hearts", "stars", "wave", "hazard", "kombain"}
	// штампы: BD_STAMPS в boardstamp.js
	boardStamps = []string{"like", "dislike", "heart", "star", "plus", "ask", "check", "fire"}
	// эмодзи-штампы: BD_EMOJI в boardstamp.js
	boardEmojis = []string{"😀", "😂", "🥰", "😍", "😎", "🤔", "😮", "😢", "😡", "🥳", "🤯", "👀", "👏", "🙏", "💪", "🤝", "🎉", "💯", "💡", "🚀", "🏆", "💩", "⚡", "❌"}

	errBoardBad = errors.New("board: bad file")
	errBoardNew = errors.New("board: newer version")
	errBoardBig = errors.New("board: too big")
)

// boardItem: предмет доски: картинка (img), текст (text), стикер (note), раздел (sec, в Text название), стрелка (arr, boardarrow.js), линия карандаша (pen) или фигура (shp, boardink.js), штамп (stamp, boardstamp.js). В файле картинка названа в Img, странице вместо него уходят Path, PW и PH. У скотча так же хранится свой принт.
type boardItem struct {
	ID   int     `json:"id"`
	Kind string  `json:"kind"`
	Img  string  `json:"img,omitempty"`
	Path string  `json:"path,omitempty"`
	PW   int     `json:"pw,omitempty"`
	PH   int     `json:"ph,omitempty"`
	X    float64 `json:"x"`
	Y    float64 `json:"y"`
	W    float64 `json:"w"`
	H    float64 `json:"h"`
	Text string  `json:"text,omitempty"`
	FS   float64 `json:"fs,omitempty"`   // высота шрифта
	Font string  `json:"font,omitempty"` // шрифт Windows у текста и стикера; пусто — обычный, Segoe UI
	Col  string  `json:"col,omitempty"`  // цвет из boardCols; пусто — обычный

	// правки картинки, сам файл не меняется: видимая часть (x, y, ширина, высота в долях оригинала), ч/б, непрозрачность (0 — полная)
	Crop [4]float64 `json:"crop,omitzero"`
	BW   bool       `json:"bw,omitempty"`
	Op   float64    `json:"op,omitempty"`
	// картинка отражена; у стрелки — начало справа и снизу
	FX bool `json:"fx,omitempty"`
	FY bool `json:"fy,omitempty"`
	// картинка повёрнута на столько четвертей по часовой, после отражения; W и H — уже как видно
	Rot int `json:"rot,omitempty"`
	// к каким предметам прилипли начало и конец стрелки
	From int `json:"from,omitempty"`
	To   int `json:"to,omitempty"`

	// карандаш: точки в долях прямоугольника, base64 от пар uint16. Строка, а не массив: короче, и предметы можно сравнивать
	Pts string `json:"pts,omitempty"`
	// чем проведена линия: из boardBrushes, пусто — карандаш
	Brush string `json:"brush,omitempty"`
	Print string `json:"print,omitempty"` // принт скотча из boardPrints; пусто — без рисунка
	Seed  int    `json:"seed,omitempty"`  // скос концов маркера, 1…255
	// фигура: вид из boardShapes, закрашена ли
	Shape string `json:"shape,omitempty"`
	Fill  bool   `json:"fill,omitempty"`
	// штамп: вид из boardStamps или эмодзи из boardEmojis, наклон рисунка в градусах по часовой; прямоугольник не наклоняется
	Stamp string  `json:"stamp,omitempty"`
	Ang   float64 `json:"ang,omitempty"`
	// поворот всего предмета вокруг середины, градусы по часовой (boardturn.js); разделы и стрелки не крутятся
	Turn float64 `json:"turn,omitempty"`

	Grp  int  `json:"grp,omitempty"`  // номер группы
	Lock bool `json:"lock,omitempty"` // закреплён
	Ord  int  `json:"ord,omitempty"`  // место раздела в презентации, с 1; 0 — по порядку чтения
}

func boardCropOK(c [4]float64) bool {
	const e = 1e-6
	return c[0] >= 0 && c[1] >= 0 && c[2] >= .0001 && c[3] >= .0001 && c[0]+c[2] <= 1+e && c[1]+c[3] <= 1+e
}

// boardPtsOK: точек от двух до boardMaxPts, по четыре байта
func boardPtsOK(s string) bool {
	if len(s) > base64.StdEncoding.EncodedLen(boardMaxPts*4) {
		return false
	}
	b, err := base64.StdEncoding.DecodeString(s)
	return err == nil && len(b) >= 8 && len(b)%4 == 0
}

// boardItemOK: вид известен, числа и текст в пределах
func boardItemOK(it boardItem) bool {
	if !boardNum(it.X) || !boardNum(it.Y) || !boardNum(it.W) || !boardNum(it.H) || it.W < .01 || it.H < .01 {
		return false
	}
	switch it.Kind {
	case "img":
		return true
	case "text", "note": // стикер бывает и пустой
		return boardNum(it.FS) && it.FS >= .01 && (it.Kind == "note" || strings.TrimSpace(it.Text) != "") && utf8.RuneCountInString(it.Text) <= boardMaxText
	case "arr", "shp": // FS — толщина
		return boardNum(it.FS) && it.FS >= .01
	case "pen":
		return boardNum(it.FS) && it.FS >= .01 && boardPtsOK(it.Pts)
	case "stamp": // чужой значок показать нечем
		return slices.Contains(boardStamps, it.Stamp) || slices.Contains(boardEmojis, it.Stamp)
	case "sec":
		return utf8.RuneCountInString(it.Text) <= boardMaxTitle
	}
	return false
}

// boardFontOK: имя шрифта уходит в CSS в кавычках, поэтому без кавычек, косых черт и управляющих знаков
func boardFontOK(s string) bool {
	return utf8.ValidString(s) && utf8.RuneCountInString(s) <= boardMaxFont && !strings.ContainsFunc(s, func(r rune) bool { return r < ' ' || r == 0x7f || r == '"' || r == '\\' })
}

// boardHasPic: у предмета есть картинка: он сам картинка или это скотч со своим принтом. Звать после boardItemTrim
func boardHasPic(it boardItem) bool {
	return it.Kind == "img" || it.Brush == "tape" && (it.Img != "" || it.Path != "")
}

// boardItemTrim убирает поля, которых у этого вида не бывает
func boardItemTrim(it boardItem) boardItem {
	if it.Grp < 0 || it.Grp > 1e9 {
		it.Grp = 0
	}
	if it.Kind != "arr" {
		it.From, it.To = 0, 0
	}
	if it.Kind != "sec" || it.Ord < 0 || it.Ord > 1e9 {
		it.Ord = 0
	}
	if it.Kind != "text" && it.Kind != "note" || !boardFontOK(it.Font) {
		it.Font = "" // чужое имя — не повод терять предмет: останется обычный шрифт
	}
	if it.Kind != "pen" {
		it.Pts = ""
	}
	if it.Kind != "pen" || !slices.Contains(boardBrushes, it.Brush) {
		it.Brush = "" // незнакомая кисть — останется линия карандаша
	}
	if it.Brush != "tape" || !slices.Contains(boardPrints, it.Print) {
		it.Print = ""
	}
	if it.Brush != "mark" || it.Seed < 0 || it.Seed > 255 {
		it.Seed = 0
	}
	if it.Kind != "shp" {
		it.Shape, it.Fill = "", false
	} else if !slices.Contains(boardShapes, it.Shape) {
		it.Shape = boardShapes[0]
	}
	if it.Kind != "stamp" {
		it.Stamp, it.Ang = "", 0
	} else if !(math.Abs(it.Ang) <= 180) { // так отсеивается и NaN
		it.Ang = 0
	}
	if it.Kind == "sec" || it.Kind == "arr" || !(math.Abs(it.Turn) <= 180) { // так отсеивается и NaN
		it.Turn = 0
	}
	if it.Kind == "img" {
		it.Text, it.FS, it.Col = "", 0, ""
		if !boardCropOK(it.Crop) {
			it.Crop = [4]float64{}
		}
		if it.Op < .05 || it.Op >= 1 {
			it.Op = 0
		}
		if it.Rot < 0 || it.Rot > 3 {
			it.Rot = 0
		}
		return it
	}
	if boardHasPic(it) {
		it.Print = "" // своя картинка вместо встроенного принта
	} else {
		it.Img, it.Path, it.PW, it.PH = "", "", 0, 0
	}
	it.Crop, it.BW, it.Op, it.Rot = [4]float64{}, false, 0, 0
	switch it.Kind {
	case "sec":
		it.FS, it.FX, it.FY = 0, false, false
	case "arr":
		it.Text = ""
	case "stamp":
		it.Text, it.FS, it.Col, it.FX, it.FY = "", 0, "", false, false
	case "pen", "shp":
		it.Text, it.FX, it.FY = "", false, false
	default:
		it.FX, it.FY = false, false
	}
	if !slices.Contains(boardCols, it.Col) {
		it.Col = "" // незнакомый цвет — не повод терять предмет
	}
	return it
}

// boardItems читается с пределом числа: иначе пара мегабайт «{},{},…» заняла бы гигабайты памяти
type boardItems []boardItem

func (l *boardItems) UnmarshalJSON(b []byte) error {
	*l = nil
	if string(b) == "null" { // пустая доска: Go пишет пустой список как null
		return nil
	}
	d := json.NewDecoder(bytes.NewReader(b))
	if tok, err := d.Token(); err != nil || tok != json.Delim('[') {
		return errBoardBad
	}
	for d.More() {
		if len(*l) >= boardMaxItems {
			return errBoardBad
		}
		var it boardItem
		if err := d.Decode(&it); err != nil {
			return err
		}
		*l = append(*l, it)
	}
	return nil
}

// boardView: середина экрана на поле и масштаб
type boardView struct {
	X float64 `json:"x"`
	Y float64 `json:"y"`
	Z float64 `json:"z"`
}

type boardDoc struct {
	App   string     `json:"app"`
	V     int        `json:"v"`
	Rev   string     `json:"rev"` // меняется при каждой записи: по нему видно, что файл поменял кто-то другой
	View  *boardView `json:"view,omitempty"`
	Items boardItems `json:"items"`
}

func isBoardFile(p string) bool { return strings.EqualFold(filepath.Ext(p), boardExt) }

func boardName(p string) string { return strings.TrimSuffix(filepath.Base(p), filepath.Ext(p)) }

// boardFileName: имя доски, каким его можно назвать файл
func boardFileName(name string) string {
	name = strings.TrimSpace(name)
	if name == "" {
		name = tr("board.new")
	}
	if utf8.RuneCountInString(name) > boardMaxName {
		name = string([]rune(name)[:boardMaxName])
	}
	return safeName(strings.NewReplacer("/", "_", `\`, "_").Replace(name)) // safeName отрезала бы всё до косой черты
}

// boardFree: свободный путь «имя», «имя (2)», «имя (3)»…
func boardFree(dir, name string) string {
	p := filepath.Join(dir, name+boardExt)
	for n := 2; ; n++ {
		if _, err := os.Lstat(p); err != nil {
			return p
		}
		p = filepath.Join(dir, name+" ("+strconv.Itoa(n)+")"+boardExt)
	}
}

// ---------- картинки открытых досок ----------

func boardSrcDir() string { return filepath.Join(cacheDir(), "board-src") }

// boardStored: это наша картинка из board-src, а не произвольный путь
func boardStored(p string) bool {
	return filepath.Dir(p) == boardSrcDir() && boardSrcRe.MatchString(filepath.Base(p)) && boardFileOK(p)
}

func boardTouch(p string) {
	now := time.Now()
	os.Chtimes(p, now, now) // дата означает последнее использование, см. boardSrcPrune
}

// boardWhole: картинка уже лежит в board-src и читается. Испорченную берём заново, а не считаем готовой
func boardWhole(p string, size int64) bool {
	if !fileExists(p) || fileSize(p) != size {
		return false
	}
	_, err := boardInfo(p)
	return err == nil
}

// boardStore кладёт картинку в board-src под именем по содержимому
func boardStore(r io.Reader, ext string) (string, error) {
	if err := os.MkdirAll(boardSrcDir(), 0o755); err != nil {
		return "", err
	}
	f, err := os.CreateTemp(boardSrcDir(), "in-*.part")
	if err != nil {
		return "", err
	}
	defer os.Remove(f.Name())
	h := sha256.New()
	n, err := io.Copy(io.MultiWriter(f, h), io.LimitReader(r, boardMaxImg+1))
	if err == nil {
		err = f.Sync() // иначе после отключения питания под верным именем может остаться файл из нулей
	}
	if e := f.Close(); err == nil {
		err = e
	}
	if err != nil {
		return "", err
	}
	if n > boardMaxImg {
		return "", errBoardBig
	}
	p := filepath.Join(boardSrcDir(), hex.EncodeToString(h.Sum(nil)[:16])+strings.ToLower(ext))
	if boardWhole(p, n) {
		boardTouch(p)
		return p, nil
	}
	return p, replaceFile(context.Background(), f.Name(), p)
}

// boardImport: картинка с диска → её копия в board-src и размер
func boardImport(p string) (boardPic, error) {
	pic, err := boardInfo(p)
	if err != nil || boardStored(p) {
		return pic, err
	}
	f, err := os.Open(p)
	if err != nil {
		return pic, err
	}
	defer f.Close()
	pic.Path, err = boardStore(f, filepath.Ext(p))
	return pic, err
}

// boardSrcPrune убирает давно не нужные картинки. Картинки несохранённой доски остаются: без них её не вернуть после сбоя.
func boardSrcPrune(now time.Time) {
	keep := map[string]bool{}
	if k, err := boardKeepRead(); err == nil {
		for _, it := range k.Doc.Items {
			keep[filepath.Base(it.Path)] = true
		}
	}
	entries, _ := os.ReadDir(boardSrcDir())
	var list []os.FileInfo
	for _, e := range entries {
		st, err := e.Info()
		if err != nil || e.IsDir() || keep[e.Name()] {
			continue
		}
		if strings.HasSuffix(e.Name(), ".part") {
			os.Remove(filepath.Join(boardSrcDir(), e.Name()))
			continue
		}
		list = append(list, st)
	}
	slices.SortFunc(list, func(a, b os.FileInfo) int { return b.ModTime().Compare(a.ModTime()) })
	var sum int64
	for _, st := range list {
		if sum += st.Size(); sum > boardSrcSize || now.Sub(st.ModTime()) > boardSrcAge {
			os.Remove(filepath.Join(boardSrcDir(), st.Name()))
		}
	}
}

// ---------- чтение ----------

type boardZip struct {
	f     *os.File
	size  int64
	files map[string]*zip.File
	fail  error // не читается диск или некуда писать: файл доски тут ни при чём
}

func (z *boardZip) Close() { z.f.Close() }

// openBoardZip проверяет оглавление до того, как отдать файл archive/zip: тот читает его целиком, каким бы оно ни было
func openBoardZip(path string) (*boardZip, error) {
	if !isBoardFile(path) {
		return nil, errBoardBad
	}
	st, err := os.Stat(path)
	if err != nil {
		return nil, err
	}
	if !st.Mode().IsRegular() {
		return nil, errBoardBad
	}
	f, err := os.Open(path)
	if err != nil {
		return nil, err
	}
	z := &boardZip{f: f, size: st.Size(), files: map[string]*zip.File{}}
	r, err := boardZipReader(f, z.size)
	if err != nil {
		f.Close()
		return nil, err
	}
	for _, e := range r.File {
		if z.files[e.Name] == nil {
			z.files[e.Name] = e
		}
	}
	return z, nil
}

func boardZipReader(f *os.File, size int64) (*zip.Reader, error) {
	if size > boardMaxFile {
		return nil, errBoardBig
	}
	const end = 22 // длина записи о конце оглавления
	tail := make([]byte, min(size, end+0xFFFF))
	if _, err := f.ReadAt(tail, size-int64(len(tail))); err != nil && err != io.EOF {
		return nil, err
	}
	i := bytes.LastIndex(tail, []byte("PK\x05\x06"))
	if i < 0 || len(tail)-i < end || i+end+int(binary.LittleEndian.Uint16(tail[i+20:])) != len(tail) {
		return nil, errBoardBad
	}
	dir, off := int64(binary.LittleEndian.Uint32(tail[i+12:])), int64(binary.LittleEndian.Uint32(tail[i+16:]))
	if dir > boardMaxDir || off+dir != size-int64(len(tail)-i) {
		return nil, errBoardBad
	}
	r, err := zip.NewReader(f, size)
	if err != nil {
		return nil, errBoardBad
	}
	return r, nil
}

func (z *boardZip) read(name string, limit int64) ([]byte, error) {
	e := z.files[name]
	if e == nil {
		return nil, errBoardBad
	}
	r, err := e.Open()
	if err != nil {
		return nil, errBoardBad
	}
	defer r.Close()
	b, err := io.ReadAll(io.LimitReader(r, limit+1)) // размер в оглавлении может врать
	if err != nil || int64(len(b)) > limit {
		return nil, errBoardBad
	}
	return b, nil
}

func (z *boardZip) doc() (boardDoc, error) {
	var d boardDoc
	b, err := z.read("board.json", boardMaxJSON)
	if err != nil {
		return d, err
	}
	var head struct {
		App string `json:"app"`
		V   int    `json:"v"`
	}
	if json.Unmarshal(b, &head) != nil || head.App != boardApp || head.V < 1 {
		return d, errBoardBad
	}
	if head.V > boardVersion {
		return d, errBoardNew
	}
	if json.Unmarshal(b, &d) != nil {
		return d, errBoardBad
	}
	return d, nil
}

// image достаёт картинку в board-src. left — сколько байт ещё можно распаковать.
func (z *boardZip) image(name string, left *int64) (string, error) {
	e := z.files[name]
	base, ok := strings.CutPrefix(name, "img/")
	if e == nil || !ok || !boardSrcRe.MatchString(base) || !boardFileOK(base) || e.Method != zip.Store { // сжатыми картинки не пишем: сжатая может оказаться «бомбой»
		return "", errBoardBad
	}
	n := e.UncompressedSize64
	if n > boardMaxImg || int64(n) > *left {
		return "", errBoardBig
	}
	*left -= int64(n)
	if p := filepath.Join(boardSrcDir(), base); boardWhole(p, int64(n)) {
		boardTouch(p)
		return p, nil
	}
	r, err := e.Open()
	if err != nil {
		return "", err
	}
	defer r.Close()
	p, err := boardStore(r, filepath.Ext(base)) // имя по настоящему содержимому, а не по тому, что написано в файле
	if pe := (*os.PathError)(nil); errors.As(err, &pe) {
		z.fail = err
	}
	return p, err
}

func boardNum(v float64) bool { return math.Abs(v) <= boardMaxPos } // NaN не пройдёт

// boardClean проверяет предметы. lost — сколько из них прочитать не вышло, вместе со скотчем, потерявшим свой принт. pic отдаёт путь картинки предмета.
func boardClean(d *boardDoc, pic func(boardItem) (string, error)) (lost int) {
	type got struct {
		pic boardPic
		err error
	}
	seen, ids, out := map[string]got{}, map[int]bool{}, boardItems{}
	for _, it := range d.Items {
		if !boardItemOK(it) {
			lost++
			continue
		}
		if it = boardItemTrim(it); !boardHasPic(it) {
			out = append(out, it)
			continue
		}
		key := it.Img + "|" + it.Path
		g, ok := seen[key]
		if !ok {
			var p string
			if p, g.err = pic(it); g.err == nil {
				g.pic, g.err = boardInfo(p)
			}
			seen[key] = g
		}
		if g.err != nil {
			lost++
			if it.Kind != "img" { // скотч без своей картинки остаётся на доске, просто без рисунка
				it.Img, it.Path, it.PW, it.PH = "", "", 0, 0
				out = append(out, it)
			}
			continue
		}
		it.Img, it.Path, it.PW, it.PH = "", g.pic.Path, g.pic.W, g.pic.H
		out = append(out, it)
	}
	for i := range out {
		if id := out[i].ID; id < 1 || id > 1e9 || ids[id] {
			out[i].ID = 0
		} else {
			ids[id] = true
		}
	}
	next := 1
	for i := range out {
		if out[i].ID == 0 {
			for ids[next] {
				next++
			}
			out[i].ID, ids[next] = next, true
		}
	}
	boardLinks(out)
	d.Items = out
	if v := d.View; v != nil && !(boardNum(v.X) && boardNum(v.Y) && v.Z >= .02 && v.Z <= 8) {
		d.View = nil
	}
	return lost
}

// boardLinks отцепляет стрелки от того, чего на доске нет, от других стрелок, линий и штампов и от одного предмета с двух концов
func boardLinks(items boardItems) {
	ok := map[int]bool{0: true}
	for _, it := range items {
		ok[it.ID] = it.Kind != "arr" && it.Kind != "pen" && it.Kind != "stamp"
	}
	for i := range items {
		it := &items[i]
		if !ok[it.From] {
			it.From = 0
		}
		if !ok[it.To] || it.To == it.From {
			it.To = 0
		}
	}
}

// readBoard открывает доску: картинки в board-src, предметы с путями к ним
func readBoard(path string) (d boardDoc, lost int, err error) {
	z, err := openBoardZip(path)
	if err != nil {
		return d, 0, err
	}
	defer z.Close()
	if d, err = z.doc(); err != nil {
		return d, 0, err
	}
	left := z.size // без сжатия картинки не могут весить больше самого файла: защита от записей, ссылающихся на одно место
	lost = boardClean(&d, func(it boardItem) (string, error) { return z.image(it.Img, &left) })
	return d, lost, z.fail
}

func boardRev(path string) (string, error) {
	z, err := openBoardZip(path)
	if err != nil {
		return "", err
	}
	defer z.Close()
	d, err := z.doc()
	return d.Rev, err
}

// boardThumb: миниатюра из файла; чужую отдаём странице, только если это правда небольшой JPEG
func boardThumb(path string) ([]byte, error) {
	z, err := openBoardZip(path)
	if err != nil {
		return nil, err
	}
	defer z.Close()
	b, err := z.read("thumb.jpg", boardMaxThumb)
	if err != nil {
		return nil, err
	}
	return b, boardThumbOK(b)
}

func boardThumbOK(b []byte) error {
	if c, err := jpeg.DecodeConfig(bytes.NewReader(b)); err != nil || c.Width > 2048 || c.Height > 2048 {
		return errBoardBad
	}
	return nil
}

// ---------- запись ----------

// writeBoard пишет доску целиком во временный файл рядом и потом подменяет: сбой на середине не испортит прежний.
// Возвращает метку записи (Rev). from — прежний файл этой доски, если пишем в другой: из него берутся картинки, пропавшие из кэша.
func writeBoard(path string, d boardDoc, thumb []byte, from ...string) (string, error) {
	var rnd [8]byte
	rand.Read(rnd[:])
	d.App, d.V, d.Rev = boardApp, boardVersion, hex.EncodeToString(rnd[:])
	if len(d.Items) > boardMaxItems {
		return "", errBoardBig
	}
	items, use := make(boardItems, len(d.Items)), []string(nil)
	var sum int64
	for i, it := range d.Items {
		if !boardItemOK(it) {
			return "", errBoardBad
		}
		if it = boardItemTrim(it); !boardHasPic(it) {
			items[i] = it
			continue
		}
		if !boardStored(it.Path) {
			return "", errBoardBad
		}
		if !slices.Contains(use, it.Path) {
			use = append(use, it.Path)
			sum += fileSize(it.Path)
		}
		it.Img, it.Path, it.PW, it.PH = "img/"+filepath.Base(it.Path), "", 0, 0
		items[i] = it
	}
	d.Items = items
	if sum > boardMaxFile-boardMaxJSON-boardMaxDir-boardMaxThumb {
		return "", errBoardBig
	}
	js, err := json.Marshal(d)
	if err != nil {
		return "", err
	}
	if len(js) > boardMaxJSON { // такой файл потом не открылся бы
		return "", errBoardBig
	}
	old := path
	if len(from) > 0 && from[0] != "" {
		old = from[0]
	}

	f, err := os.CreateTemp(filepath.Dir(path), "kombain-board-*.tmp")
	if err != nil {
		return "", err
	}
	defer os.Remove(f.Name())
	err = boardPack(f, old, js, thumb, use)
	if err == nil {
		err = f.Sync()
	}
	if e := f.Close(); err == nil {
		err = e
	}
	if err == nil {
		err = replaceFile(context.Background(), f.Name(), path)
	}
	return d.Rev, err
}

func boardPack(f *os.File, old string, js, thumb []byte, use []string) error {
	buf := bufio.NewWriterSize(f, 1<<20)
	zw := zip.NewWriter(buf)
	add := func(name string, method uint16, r io.Reader) error {
		w, err := zw.CreateHeader(&zip.FileHeader{Name: name, Method: method, Modified: time.Now()})
		if err == nil {
			_, err = io.Copy(w, r)
		}
		return err
	}
	if err := add("board.json", zip.Deflate, bytes.NewReader(js)); err != nil {
		return err
	}
	if boardThumbOK(thumb) == nil {
		if err := add("thumb.jpg", zip.Store, bytes.NewReader(thumb)); err != nil {
			return err
		}
	}
	for _, p := range use {
		name := "img/" + filepath.Base(p)
		src, err := os.Open(p)
		if err != nil { // кэш почистили, пока доска открыта: картинка ещё есть в прежнем файле
			if err := boardPackOld(zw, old, name); err != nil {
				return err
			}
			continue
		}
		err = add(name, zip.Store, src)
		src.Close()
		if err != nil {
			return err
		}
	}
	if err := zw.Close(); err != nil {
		return err
	}
	return buf.Flush()
}

func boardPackOld(zw *zip.Writer, old, name string) error {
	z, err := openBoardZip(old)
	if err != nil {
		return err
	}
	defer z.Close()
	e := z.files[name]
	if e == nil {
		return os.ErrNotExist
	}
	return zw.Copy(e)
}

// boardErr: ошибка понятными словами
func boardErr(err error, path string) string {
	name := filepath.Base(path)
	switch {
	case errors.Is(err, errBoardNew):
		return tr("board.newer", name)
	case errors.Is(err, errBoardBig):
		return tr("board.big", name)
	case errors.Is(err, errBoardBad):
		return tr("board.bad", name)
	case errors.Is(err, os.ErrNotExist):
		return tr("board.gone", name)
	}
	return err.Error()
}
