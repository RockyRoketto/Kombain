package main

import (
	"archive/zip"
	"bytes"
	"encoding/json"
	"fmt"
	"hash/crc32"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

const boardTestPts = "AAAAAP//AAA="

func boardTestTape(id int, path string) boardItem {
	return boardItem{ID: id, Kind: "pen", X: 1, Y: 2, W: 300, H: 9, FS: 44, Pts: boardTestPts, Brush: "tape", Path: path}
}

// Скотч со своей картинкой: запись, открытие на другом компьютере, буфер, чистка кэша и восстановление.
func TestBoardOwnPrint(t *testing.T) {
	dir := boardTestHome(t)
	pic, err := boardImport(boardWrite(t, "принт.png", boardTestPNG(t, 60, 20)))
	if err != nil {
		t.Fatal(err)
	}
	src, _ := os.ReadFile(pic.Path)
	d := boardDoc{Items: boardItems{boardTestTape(1, pic.Path), boardTestTape(2, pic.Path), boardTestTape(3, "")}}
	d.Items[2].Print = "dots"
	p := filepath.Join(dir, "a.kboard")
	if _, err := writeBoard(p, d, nil); err != nil {
		t.Fatal(err)
	}
	// в файле — одна картинка в img/, путей этого компьютера нет
	z, err := zip.OpenReader(p)
	if err != nil {
		t.Fatal(err)
	}
	pics := 0
	for _, e := range z.File {
		if strings.HasPrefix(e.Name, "img/") {
			pics++
		}
	}
	z.Close()
	bz, err := openBoardZip(p)
	if err != nil {
		t.Fatal(err)
	}
	js, _ := bz.read("board.json", boardMaxJSON)
	bz.Close()
	if pics != 1 || bytes.Contains(js, []byte(`"path"`)) || !bytes.Contains(js, []byte(`"img":"img/`+filepath.Base(pic.Path))) {
		t.Errorf("картинок %d, %s", pics, js)
	}

	check := func(where string, items boardItems, lost int) {
		t.Helper()
		if lost != 0 || len(items) != 3 {
			t.Fatalf("%s: предметов %d, потеряно %d", where, len(items), lost)
		}
		for i, w := range d.Items {
			if i < 2 {
				w.PW, w.PH = 60, 20
			}
			if items[i] != w {
				t.Errorf("%s: %+v, нужно %+v", where, items[i], w)
			}
		}
		if b, _ := os.ReadFile(items[0].Path); !bytes.Equal(b, src) {
			t.Errorf("%s: картинка не та", where)
		}
	}
	os.RemoveAll(boardSrcDir()) // другой компьютер: кэша нет
	got, lost, err := readBoard(p)
	if err != nil {
		t.Fatal(err)
	}
	check("файл", got.Items, lost)

	// кэш пропал, пока доска открыта: принт берётся из прежнего файла
	os.Remove(pic.Path)
	if _, err := writeBoard(p, got, nil); err != nil {
		t.Fatal(err)
	}
	if got, lost, err = readBoard(p); err != nil {
		t.Fatal(err)
	}
	check("повторная запись", got.Items, lost)

	// чистка не трогает принт несохранённой доски, даже давний; пропавший достаётся из файла
	b, _ := json.Marshal(boardKeep{Path: p, Name: "a", Dirty: true, Doc: got})
	if err := writeFileAtomic(boardKeepPath(), b); err != nil {
		t.Fatal(err)
	}
	old := time.Now().Add(-2 * boardSrcAge)
	os.Chtimes(pic.Path, old, old)
	boardSrcPrune(time.Now())
	if !fileExists(pic.Path) {
		t.Fatal("чистка убрала принт несохранённой доски")
	}
	os.Remove(pic.Path)
	k, lost, ok := boardRestore()
	if !ok {
		t.Fatal("не восстановилась")
	}
	check("восстановление", k.Doc.Items, lost)

	// буфер: доску удалили, прошла чистка
	if n, lost := boardClipSet(got.Items); n == 0 || lost != 0 {
		t.Fatal("не скопировалось")
	}
	os.Remove(p)
	os.Remove(boardKeepPath())
	boardSrcPrune(time.Now().Add(time.Hour))
	if items, lost, own := boardClipGet(); own {
		check("буфер", items, lost)
	}
}

// Чужой файл и чужие пути: скотч остаётся, картинку не из доски он не покажет.
func TestBoardOwnPrintHostile(t *testing.T) {
	boardTestHome(t)
	png, name := boardTestPNG(t, 8, 8), "img/"+strings.Repeat("ab", 16)+".png"
	secret := filepath.ToSlash(boardWrite(t, "secret.png", png))
	plain := boardTestTape(1, "")
	item := func(more string) []byte {
		return boardTestJSON(`{"id":1,"kind":"pen","x":1,"y":2,"w":300,"h":9,"fs":44,"pts":"` + boardTestPts + `","brush":"tape",` + more + `}`)
	}
	for what, c := range map[string]struct {
		more   string
		method uint16
		data   []byte
	}{
		"картинки нет":   {`"img":"img/нет.png"`, zip.Store, png},
		"путь наружу":    {`"img":"../../evil.png"`, zip.Store, png},
		"готовый путь":   {`"path":"` + secret + `"`, zip.Store, png},
		"путь в img":     {`"img":"` + secret + `"`, zip.Store, png},
		"сжатая":         {`"img":"` + name + `"`, zip.Deflate, png},
		"не картинка":    {`"img":"` + name + `"`, zip.Store, []byte("<script>")},
		"слишком велика": {`"img":"` + name + `"`, zip.Store, boardHugePNG(png)},
	} {
		d, lost, err := readBoard(boardTestZip(t, boardEntry{"board.json", zip.Deflate, item(c.more)}, boardEntry{name, c.method, c.data}))
		if err != nil || lost != 1 || len(d.Items) != 1 || d.Items[0] != plain {
			t.Errorf("%s: %+v, потеряно %d, %v", what, d.Items, lost, err)
		}
	}
	// выдуманный размер не принимается, лишние поля и встроенный принт уходят
	d, lost, err := readBoard(boardTestZip(t, boardEntry{"board.json", zip.Deflate, item(`"img":"` + name + `","pw":999999,"ph":1,"print":"dots","bw":true,"op":0.5,"rot":2,"crop":[0,0,0.5,0.5]`)}, boardEntry{name, zip.Store, png}))
	if err != nil || lost != 0 || len(d.Items) != 1 {
		t.Fatalf("%+v, потеряно %d, %v", d.Items, lost, err)
	}
	want := boardTestTape(1, d.Items[0].Path)
	want.PW, want.PH = 8, 8
	if d.Items[0] != want || !boardStored(want.Path) {
		t.Errorf("%+v, нужно %+v", d.Items[0], want)
	}

	// картинка бывает только у скотча
	for _, brush := range []string{"", "mark", "x"} {
		it := boardTestTape(1, "C:/a.png")
		it.Brush, it.Img, it.PW, it.PH = brush, name, 5, 5
		if it = boardItemTrim(it); it.Path != "" || it.Img != "" || it.PW != 0 || it.PH != 0 {
			t.Errorf("кисть %q: %+v", brush, it)
		}
	}
	// чужой путь не записать в файл доски и не скопировать
	bad := boardItems{boardTestTape(1, secret)}
	if _, err := writeBoard(filepath.Join(t.TempDir(), "b.kboard"), boardDoc{Items: bad}, nil); err == nil {
		t.Error("записалась картинка не из папки досок")
	}
	c := boardDoc{Items: bad}
	if lost := boardClean(&c, boardOwnPic); lost != 1 || len(c.Items) != 1 || c.Items[0] != plain {
		t.Errorf("буфер: %+v, потеряно %d", c.Items, lost)
	}
	for _, k := range []string{"own", "add", "addT"} {
		for _, l := range []string{langRU, langEN} {
			if pageDict()[l]["bd.prn."+k] == "" {
				t.Error("нет текста", fmt.Sprint(l, " bd.prn.", k))
			}
		}
	}
}

// boardHugePNG: тот же PNG, но в заголовке 60000 × 60000
func boardHugePNG(b []byte) []byte {
	b = bytes.Clone(b)
	copy(b[16:], []byte{0, 0, 0xEA, 0x60, 0, 0, 0xEA, 0x60})
	c := crc32.ChecksumIEEE(b[12:29])
	b[29], b[30], b[31], b[32] = byte(c>>24), byte(c>>16), byte(c>>8), byte(c)
	return b
}
