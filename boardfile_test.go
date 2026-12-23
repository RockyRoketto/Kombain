package main

import (
	"archive/zip"
	"bytes"
	"encoding/base64"
	"encoding/binary"
	"encoding/json"
	"errors"
	"fmt"
	"image/jpeg"
	"image/png"
	"io"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func boardTestHome(t *testing.T) string {
	t.Setenv("LOCALAPPDATA", t.TempDir())
	t.Setenv("XDG_CACHE_HOME", t.TempDir())
	return t.TempDir()
}

func boardTestPNG(t *testing.T, w, h int) []byte {
	var b bytes.Buffer
	if err := png.Encode(&b, boardTestImg(w, h, 200)); err != nil {
		t.Fatal(err)
	}
	return b.Bytes()
}

func boardTestThumb(t *testing.T, w, h int) []byte {
	var b bytes.Buffer
	if err := jpeg.Encode(&b, boardTestImg(w, h, 255), nil); err != nil {
		t.Fatal(err)
	}
	return b.Bytes()
}

// boardTestDoc: две картинки, первая лежит на доске дважды
func boardTestDoc(t *testing.T) boardDoc {
	a, err := boardImport(boardWrite(t, "a.jpg", boardTestJPEG(t, 600, 300)))
	if err != nil {
		t.Fatal(err)
	}
	b, err := boardImport(boardWrite(t, "Б.PNG", boardTestPNG(t, 40, 30)))
	if err != nil {
		t.Fatal(err)
	}
	return boardDoc{View: &boardView{10, -20, .5}, Items: boardItems{
		{ID: 7, Kind: "img", Path: a.Path, X: -5.5, Y: 2, W: 100, H: 200},
		{ID: 3, Kind: "img", Path: b.Path, X: 1, Y: 1, W: 40, H: 30},
		{ID: 9, Kind: "img", Path: a.Path, X: 500, Y: 2, W: 10, H: 20},
	}}
}

type boardEntry struct {
	name   string
	method uint16
	data   []byte
}

func boardTestZip(t *testing.T, list ...boardEntry) string {
	var b bytes.Buffer
	zw := zip.NewWriter(&b)
	for _, e := range list {
		w, err := zw.CreateHeader(&zip.FileHeader{Name: e.name, Method: e.method})
		if err != nil {
			t.Fatal(err)
		}
		w.Write(e.data)
	}
	zw.Close()
	return boardWrite(t, "чужая.kboard", b.Bytes())
}

func boardTestJSON(items string) []byte {
	return []byte(`{"app":"kombain-board","v":1,"items":[` + items + `]}`)
}

func boardNoTmp(t *testing.T, dir string) {
	t.Helper()
	if l, _ := filepath.Glob(filepath.Join(dir, "*.tmp")); len(l) > 0 {
		t.Error("остались временные файлы:", l)
	}
}

func TestBoardRoundTrip(t *testing.T) {
	dir := boardTestHome(t)
	p, d, thumb := filepath.Join(dir, "Афиша.kboard"), boardTestDoc(t), boardTestThumb(t, 48, 30)
	rev, err := writeBoard(p, d, thumb)
	if err != nil {
		t.Fatal(err)
	}
	boardNoTmp(t, dir)
	r, err := zip.OpenReader(p)
	if err != nil {
		t.Fatal(err)
	}
	if len(r.File) != 4 {
		t.Errorf("в файле %d записей, нужно 4: одинаковая картинка хранится один раз", len(r.File))
	}
	js, _ := r.Open("board.json")
	raw, _ := io.ReadAll(js)
	r.Close()
	if strings.Contains(string(raw), "path") || strings.Contains(string(raw), "board-src") {
		t.Errorf("в файл попали пути этого компьютера: %s", raw)
	}

	// другой компьютер: картинок в кэше нет
	os.RemoveAll(boardSrcDir())
	got, lost, err := readBoard(p)
	if err != nil || lost != 0 || got.Rev != rev || len(got.Items) != 3 || *got.View != *d.View {
		t.Fatalf("%+v, потеряно %d, %v", got, lost, err)
	}
	for i, it := range got.Items {
		w := d.Items[i]
		if it.ID != w.ID || it.Path != w.Path || it.X != w.X || it.Y != w.Y || it.W != w.W || it.H != w.H || !fileExists(it.Path) {
			t.Errorf("предмет %d: %+v, нужно %+v", i, it, w)
		}
	}
	if it := got.Items[0]; it.PW != 300 || it.PH != 600 {
		t.Errorf("размер с поворотом: %d×%d", it.PW, it.PH)
	}
	if b, err := boardThumb(p); err != nil || !bytes.Equal(b, thumb) {
		t.Error("миниатюра:", err)
	}

	// кэш пропал, пока доска открыта: картинка берётся из прежнего файла
	os.RemoveAll(boardSrcDir())
	if _, err := writeBoard(p, got, nil); err != nil {
		t.Fatal(err)
	}
	if _, lost, err := readBoard(p); err != nil || lost != 0 {
		t.Error("после записи без кэша:", lost, err)
	}
}

func TestBoardSaveKeepsForeignChanges(t *testing.T) {
	dir := filepath.Join(boardTestHome(t), "нет", "Доски")
	d := boardTestDoc(t)
	a, err := boardSave(boardSaveReq{Name: "Новая: доска?", Doc: d, Thumb: base64.StdEncoding.EncodeToString(boardTestThumb(t, 9, 9))}, dir)
	if err != nil || a.Path != filepath.Join(dir, "Новая_ доска_.kboard") {
		t.Fatal(a, err)
	}
	b, err := boardSave(boardSaveReq{Name: "Новая: доска?", Doc: d}, dir)
	if err != nil || b.Name != "Новая_ доска_ (2)" {
		t.Fatal("имя занято:", b, err)
	}
	c, err := boardSave(boardSaveReq{Path: a.Path, Rev: a.Rev, Doc: d}, dir)
	if err != nil || c.Path != a.Path || c.Fork || c.Rev == a.Rev {
		t.Fatal("обычная запись:", c, err)
	}
	// в файле уже запись c, а страница помнит a: чужое не затирать
	f, err := boardSave(boardSaveReq{Path: a.Path, Rev: a.Rev, Doc: d}, dir)
	if err != nil || !f.Fork || f.Path == a.Path {
		t.Fatal("чужие правки:", f, err)
	}
	if rev, _ := boardRev(a.Path); rev != c.Rev {
		t.Error("чужой файл затёрт")
	}
	// файл удалили: пишется заново
	os.Remove(a.Path)
	if g, err := boardSave(boardSaveReq{Path: a.Path, Rev: c.Rev, Doc: d}, dir); err != nil || g.Path != a.Path {
		t.Error("удалённый файл:", g, err)
	}
	// сбой записи не трогает прежний файл
	before, _ := os.ReadFile(a.Path)
	bad := d
	bad.Items = append(boardItems{{Kind: "img", Path: filepath.Join(boardSrcDir(), strings.Repeat("a", 32)+".png"), W: 1, H: 1}}, d.Items...)
	if _, err := writeBoard(a.Path, bad, nil); err == nil {
		t.Error("записалась доска без картинки")
	}
	bad.Items[0].Path = boardWrite(t, "secret.png", boardTestPNG(t, 4, 4))
	if _, err := writeBoard(a.Path, bad, nil); !errors.Is(err, errBoardBad) {
		t.Error("в доску попал файл не из её папки:", err)
	}
	if after, _ := os.ReadFile(a.Path); !bytes.Equal(before, after) {
		t.Error("неудачная запись испортила файл")
	}
	boardNoTmp(t, dir)

	if _, err := boardRename(a.Path, b.Name); err == nil {
		t.Error("переименование затёрло соседнюю доску")
	}
	if p, err := boardRename(a.Path, `..\..\Афиша`); err != nil || filepath.Dir(p) != dir || !fileExists(p) {
		t.Error("переименование:", p, err)
	}
	if _, err := boardRename(boardWrite(t, "x.txt", nil), "y"); err == nil {
		t.Error("переименован не файл доски")
	}
}

func TestBoardDamaged(t *testing.T) {
	dir := boardTestHome(t)
	p := filepath.Join(dir, "a.kboard")
	if _, err := writeBoard(p, boardTestDoc(t), nil); err != nil {
		t.Fatal(err)
	}
	full, _ := os.ReadFile(p)
	for name, b := range map[string][]byte{
		"пустой":    nil,
		"не ZIP":    []byte("привет"),
		"обрезан":   full[:len(full)/2],
		"без конца": full[:len(full)-1],
		"с хвостом": append(bytes.Clone(full), "лишнее"...),
	} {
		if _, _, err := readBoard(boardWrite(t, "b.kboard", b)); !errors.Is(err, errBoardBad) {
			t.Errorf("%s: %v", name, err)
		}
	}
	for n := 0; n < len(full); n += 97 { // порча в любом месте не роняет программу
		b := bytes.Clone(full)
		b[n] ^= 0xFF
		readBoard(boardWrite(t, "c.kboard", b))
	}

	// испорчена одна картинка: остальные открываются, потеря посчитана
	os.RemoveAll(boardSrcDir())
	b := bytes.Clone(full)
	b[bytes.Index(b, []byte("\x89PNG"))+20] ^= 0xFF
	d, lost, err := readBoard(boardWrite(t, "d.kboard", b))
	if err != nil || lost != 1 || len(d.Items) != 2 {
		t.Errorf("испорченная картинка: предметов %d, потеряно %d, %v", len(d.Items), lost, err)
	}
	if _, _, err := readBoard(filepath.Join(dir, "нет.kboard")); !errors.Is(err, os.ErrNotExist) {
		t.Error("нет файла:", err)
	}
	if _, _, err := readBoard(boardWrite(t, "a.zip", full)); !errors.Is(err, errBoardBad) {
		t.Error("чужое расширение:", err)
	}
}

func TestBoardHostile(t *testing.T) {
	boardTestHome(t)
	pic, name := boardTestPNG(t, 8, 8), strings.Repeat("ab", 16)+".png"
	item := func(img string) string {
		return fmt.Sprintf(`{"id":1,"kind":"img","img":%q,"x":0,"y":0,"w":10,"h":10}`, img)
	}
	secret := filepath.ToSlash(boardWrite(t, "secret.png", pic))

	// имя картинки не становится путём, готовый path из файла не принимается
	for _, img := range []string{"../../evil.png", "img/../../evil.png", `img\..\evil.png`, "C:/evil.png", "img/evil.png", "img/" + strings.Repeat("ab", 16) + ".exe", secret} {
		p := boardTestZip(t, boardEntry{"board.json", zip.Deflate, boardTestJSON(item(img) + `,{"id":2,"kind":"img","path":"` + secret + `","x":0,"y":0,"w":1,"h":1}`)}, boardEntry{img, zip.Store, pic})
		d, lost, err := readBoard(p)
		if err == nil && (len(d.Items) != 0 || lost != 2) {
			t.Errorf("%s: предметов %d, потеряно %d", img, len(d.Items), lost)
		}
	}

	// под чужим хешем картинка ложится по своему содержимому: подменить картинку другой доски нельзя
	d, lost, err := readBoard(boardTestZip(t, boardEntry{"board.json", zip.Deflate, boardTestJSON(item("img/" + name))}, boardEntry{"img/" + name, zip.Store, pic}))
	if err != nil || lost != 0 || len(d.Items) != 1 || filepath.Base(d.Items[0].Path) == name || !boardStored(d.Items[0].Path) {
		t.Errorf("подменённый хеш: %+v, %d, %v", d.Items, lost, err)
	}

	// сжатая картинка (возможная «бомба»), не картинка, плохие числа, незнакомый вид
	huge := bytes.Repeat([]byte{0}, 8<<20)
	for what, p := range map[string]string{
		"сжатая":      boardTestZip(t, boardEntry{"board.json", zip.Deflate, boardTestJSON(item("img/" + name))}, boardEntry{"img/" + name, zip.Deflate, huge}),
		"не картинка": boardTestZip(t, boardEntry{"board.json", zip.Deflate, boardTestJSON(item("img/" + name))}, boardEntry{"img/" + name, zip.Store, []byte("<script>")}),
		"числа":       boardTestZip(t, boardEntry{"board.json", zip.Deflate, boardTestJSON(`{"kind":"img","img":"img/` + name + `","x":1e300,"y":0,"w":1,"h":1},{"kind":"img","img":"img/` + name + `","x":0,"y":0,"w":-1,"h":1}`)}, boardEntry{"img/" + name, zip.Store, pic}),
		"вид":         boardTestZip(t, boardEntry{"board.json", zip.Deflate, boardTestJSON(`{"kind":"html","x":0,"y":0,"w":1,"h":1}`)}),
	} {
		if d, lost, err := readBoard(p); err != nil || len(d.Items) != 0 || lost == 0 {
			t.Errorf("%s: предметов %d, потеряно %d, %v", what, len(d.Items), lost, err)
		}
	}

	// целиком не открываются
	for what, c := range map[string]struct {
		js   []byte
		want error
	}{
		"новая версия":     {[]byte(`{"app":"kombain-board","v":99,"items":{"другой":"вид"}}`), errBoardNew},
		"чужой JSON":       {[]byte(`{"items":[]}`), errBoardBad},
		"не JSON":          {[]byte(`<html>`), errBoardBad},
		"предметов много":  {boardTestJSON(strings.Repeat("{},", boardMaxItems) + "{}"), errBoardBad},
		"JSON-бомба":       {append([]byte(`{"app":"kombain-board","v":1,"items":[]}`), bytes.Repeat([]byte(" "), boardMaxJSON)...), errBoardBad},
		"число не влезает": {boardTestJSON(`{"kind":"img","x":1e999}`), errBoardBad},
	} {
		if _, _, err := readBoard(boardTestZip(t, boardEntry{"board.json", zip.Deflate, c.js})); !errors.Is(err, c.want) {
			t.Errorf("%s: %v", what, err)
		}
	}

	// тысяча записей оглавления на одно место: распаковать можно не больше веса самого файла
	left, z := int64(len(pic))+1, &boardZip{files: map[string]*zip.File{}}
	r, _ := zip.OpenReader(boardTestZip(t, boardEntry{"img/" + name, zip.Store, pic}))
	defer r.Close()
	z.files["img/"+name] = r.File[0]
	if _, err := z.image("img/"+name, &left); err != nil {
		t.Error(err)
	}
	if _, err := z.image("img/"+name, &left); !errors.Is(err, errBoardBig) {
		t.Error("предел распаковки не сработал:", err)
	}

	// оглавление врёт о своём месте или слишком длинное
	p := boardTestZip(t, boardEntry{"board.json", zip.Store, boardTestJSON("")})
	b, _ := os.ReadFile(p)
	for _, at := range []int{12, 16} {
		c := bytes.Clone(b)
		binary.LittleEndian.PutUint32(c[len(c)-22+at:], 0xFFFFFFFF)
		if _, _, err := readBoard(boardWrite(t, "e.kboard", c)); !errors.Is(err, errBoardBad) {
			t.Errorf("оглавление, поле %d: %v", at, err)
		}
	}

	// миниатюра: только небольшой JPEG
	for what, th := range map[string][]byte{"не картинка": []byte("<svg onload=1>"), "PNG": pic, "большая": boardTestThumb(t, 2100, 4)} {
		if _, err := boardThumb(boardTestZip(t, boardEntry{"thumb.jpg", zip.Store, th})); err == nil {
			t.Error("миниатюра прошла:", what)
		}
	}
}

func TestBoardListAndRestore(t *testing.T) {
	dir := boardTestHome(t)
	d := boardTestDoc(t)
	in, out := filepath.Join(dir, "в папке.kboard"), filepath.Join(t.TempDir(), "снаружи.kboard")
	for _, p := range []string{in, out} {
		if _, err := writeBoard(p, d, nil); err != nil {
			t.Fatal(err)
		}
	}
	old := time.Now().Add(-48 * time.Hour)
	os.Chtimes(in, old, old)
	os.Chtimes(out, old, old)
	boardUsed(filepath.Join(dir, "удалили.kboard"), "")
	boardUsed(out, "")
	l := boardTiles(dir)
	if len(l) != 2 || l[0].Path != out || l[0].Name != "снаружи" || l[1].Path != in {
		t.Errorf("список: %+v", l)
	}

	// закреплённая стоит первой, переживает открытие, переименование и переполнение списка
	if err := boardPin(in, true); err != nil {
		t.Fatal(err)
	}
	boardUsed(out, "")
	for i := range boardMaxRecent + 5 {
		boardUsed(filepath.Join(dir, fmt.Sprint("нет", i, boardExt)), "")
	}
	if l = boardTiles(dir); len(l) != 1 || l[0].Path != in || !l[0].Pin {
		t.Errorf("закреплённая: %+v", l)
	}
	boardUsed(out, in)
	if l = boardTiles(dir); len(l) != 2 || l[0].Path != out || !l[0].Pin || l[1].Pin {
		t.Errorf("закрепление после переименования: %+v", l)
	}
	if boardPin(out, false) != nil || boardTiles(dir)[0].Pin {
		t.Error("не открепилась")
	}

	// удаление: файл в корзину и из списка; не доску не трогает
	was := boardTrash
	defer func() { boardTrash = was }()
	boardTrash = func(l []string) error { return os.Remove(l[0]) }
	other := boardWrite(t, "x.txt", []byte("x"))
	if boardDelete(other) == nil || !fileExists(other) {
		t.Error("удалился чужой файл")
	}
	if err := boardDelete(out); err != nil || fileExists(out) {
		t.Error("доска не удалилась:", err)
	}
	if err := boardDelete(out); err != nil {
		t.Error("файла уже нет:", err)
	}
	if l = boardTiles(dir); len(l) != 1 || l[0].Path != in {
		t.Errorf("после удаления: %+v", l)
	}

	k := boardKeep{Path: in, Name: "в папке", Dirty: true, Doc: d}
	k.Doc.Items = append(boardItems{{ID: 1, Kind: "img", Path: boardWrite(t, "x.png", boardTestPNG(t, 4, 4)), W: 1, H: 1}}, d.Items...)
	b, _ := json.Marshal(k)
	if err := writeFileAtomic(boardKeepPath(), b); err != nil {
		t.Fatal(err)
	}
	// чистка не трогает картинки несохранённой доски, даже давние
	stray, err := boardStore(strings.NewReader("лишняя"), ".png")
	if err != nil {
		t.Fatal(err)
	}
	for _, p := range []string{stray, d.Items[0].Path, d.Items[1].Path} {
		os.Chtimes(p, old, old)
	}
	boardSrcPrune(time.Now().Add(boardSrcAge))
	if fileExists(stray) || !fileExists(d.Items[0].Path) || !fileExists(d.Items[1].Path) {
		t.Error("чистка убрала не то")
	}
	// часть картинок пропала: берутся из файла доски; путь не из board-src отбрасывается
	os.Remove(d.Items[1].Path)
	got, lost, ok := boardRestore()
	if !ok || !got.Dirty || lost != 1 || len(got.Doc.Items) != 3 {
		t.Errorf("восстановление: %v, потеряно %d, предметов %d", ok, lost, len(got.Doc.Items))
	}
}

// картинка пропала или испортилась в кэше, пока доска открыта: берётся из файла доски, а не теряется
func TestBoardLostCache(t *testing.T) {
	dir := boardTestHome(t)
	d := boardTestDoc(t)
	a, err := boardSave(boardSaveReq{Name: "Афиша", Doc: d}, dir)
	if err != nil {
		t.Fatal(err)
	}
	pic := d.Items[0].Path
	good, _ := os.ReadFile(pic)

	// после отключения питания под верным именем и размером бывают одни нули
	if err := os.WriteFile(pic, make([]byte, len(good)), 0o644); err != nil {
		t.Fatal(err)
	}
	got, lost, err := readBoard(a.Path)
	if err != nil || lost != 0 || len(got.Items) != 3 {
		t.Fatalf("испорченный кэш: потеряно %d, предметов %d, %v", lost, len(got.Items), err)
	}
	if now, _ := os.ReadFile(pic); !bytes.Equal(now, good) {
		t.Error("испорченная картинка осталась в кэше")
	}
	os.WriteFile(pic, make([]byte, len(good)), 0o644)
	if p, err := boardStore(bytes.NewReader(good), filepath.Ext(pic)); err != nil || p != pic {
		t.Fatal(p, err)
	}
	if now, _ := os.ReadFile(pic); !bytes.Equal(now, good) {
		t.Error("повторное добавление оставило испорченную картинку")
	}

	// «Сохранить как» и запись рядом с чужой правкой: прежний файл — единственное место, где картинка осталась
	os.Remove(pic)
	as, err := boardSave(boardSaveReq{As: true, From: a.Path, Path: filepath.Join(dir, "Другая.kboard"), Doc: d}, dir)
	if err != nil {
		t.Fatal("сохранить как:", err)
	}
	fork, err := boardSave(boardSaveReq{Path: a.Path, Rev: "чужая", Doc: d}, dir)
	if err != nil || !fork.Fork {
		t.Fatal("запись рядом:", fork, err)
	}
	for _, p := range []string{as.Path, fork.Path} {
		os.Remove(pic)
		if got, lost, err := readBoard(p); err != nil || lost != 0 || len(got.Items) != 3 {
			t.Errorf("%s: потеряно %d, предметов %d, %v", filepath.Base(p), lost, len(got.Items), err)
		}
	}
}

// доску, которую потом не открыть, записывать нельзя
func TestBoardTooMuchText(t *testing.T) {
	dir := boardTestHome(t)
	p := filepath.Join(dir, "a.kboard")
	d := boardDoc{}
	for i := range 900 {
		d.Items = append(d.Items, boardItem{ID: i + 1, Kind: "text", Text: strings.Repeat("ж", 10000), W: 9, H: 9, FS: 9})
	}
	if _, err := writeBoard(p, d, nil); !errors.Is(err, errBoardBig) || fileExists(p) {
		t.Error("записалась доска, которая не откроется:", err)
	}
	d.Items = d.Items[:700]
	if _, err := writeBoard(p, d, nil); err != nil {
		t.Fatal(err)
	}
	if got, lost, err := readBoard(p); err != nil || lost != 0 || len(got.Items) != 700 {
		t.Error(lost, len(got.Items), err)
	}
}
