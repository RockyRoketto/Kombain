package main

import (
	"archive/zip"
	"bytes"
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"
)

func TestBoardText(t *testing.T) {
	dir := boardTestHome(t)
	p, d := filepath.Join(dir, "a.kboard"), boardTestDoc(t)
	d.Items = append(d.Items, boardItem{ID: 7, Kind: "text", X: 1, Y: 2, W: 30, H: 40, Text: "Привет\n<b>мир</b>", FS: 20})
	if _, err := writeBoard(p, d, nil); err != nil {
		t.Fatal(err)
	}
	got, lost, err := readBoard(p)
	if err != nil || lost != 0 || len(got.Items) != 4 {
		t.Fatalf("предметов %d, потеряно %d, %v", len(got.Items), lost, err)
	}
	if it := got.Items[3]; it.Text != d.Items[3].Text || it.FS != 20 || it.W != 30 || it.Path != "" || it.ID == 7 || it.ID < 1 {
		t.Errorf("текст: %+v", it)
	}
	// плохой текст не открывается и не записывается
	for what, it := range map[string]boardItem{
		"пустой":     {Kind: "text", W: 1, H: 1, FS: 1, Text: " \n"},
		"длинный":    {Kind: "text", W: 1, H: 1, FS: 1, Text: strings.Repeat("я", boardMaxText+1)},
		"без шрифта": {Kind: "text", W: 1, H: 1, Text: "a"},
	} {
		if _, err := writeBoard(p, boardDoc{Items: boardItems{it}}, nil); err == nil {
			t.Error("записался", what)
		}
		c := boardDoc{Items: boardItems{it}}
		if boardClean(&c, nil) != 1 || len(c.Items) != 0 {
			t.Error("открылся", what)
		}
	}
	// доска прошлой версии открывается
	old := boardTestZip(t, boardEntry{"board.json", zip.Deflate, boardTestJSON("")})
	if _, _, err := readBoard(old); err != nil {
		t.Error("старая доска:", err)
	}
}

// Стикеры и разделы переживают запись, открытие и копирование между досками.
func TestBoardNotes(t *testing.T) {
	dir := boardTestHome(t)
	p, d := filepath.Join(dir, "a.kboard"), boardTestDoc(t)
	add := boardItems{
		{ID: 11, Kind: "sec", X: -50, Y: -60, W: 900, H: 700, Text: "Раздел <b>", Col: "blue"},
		{ID: 12, Kind: "note", X: 1, Y: 2, W: 240, H: 180, Text: "Берём\nэтот", FS: 20, Col: "plum"},
		{ID: 13, Kind: "note", X: 1, Y: 2, W: 240, H: 180, FS: 20},
		{ID: 14, Kind: "sec", X: 0, Y: 0, W: 10, H: 10},
		{ID: 15, Kind: "text", X: 0, Y: 0, W: 10, H: 10, Text: "a", FS: 32, Col: "teal", Font: "Times New Roman"},
	}
	n := len(d.Items)
	d.Items = append(d.Items, add...)
	if _, err := writeBoard(p, d, nil); err != nil {
		t.Fatal(err)
	}
	got, lost, err := readBoard(p)
	if err != nil || lost != 0 || got.V != boardVersion || len(got.Items) != n+len(add) {
		t.Fatalf("предметов %d, потеряно %d, %v", len(got.Items), lost, err)
	}
	for i, w := range add {
		if got.Items[n+i] != w {
			t.Errorf("%+v, нужно %+v", got.Items[n+i], w)
		}
	}
	if n, _ := boardClipSet(got.Items); n == 0 {
		t.Fatal("не скопировалось")
	}
	if items, lost, own := boardClipGet(); own && (lost != 0 || len(items) != n+len(add) || items[n] != add[0] || items[n+1] != add[1]) {
		t.Errorf("из буфера: %+v, потеряно %d", items, lost)
	}

	// незнакомый цвет и лишние поля чужого файла не теряют предмет
	c := boardDoc{Items: boardItems{
		{Kind: "note", W: 1, H: 1, FS: 1, Col: "red;}", Path: "C:/x.png", PW: 5},
		{Kind: "sec", W: 1, H: 1, FS: 9, Img: "img/x.png", Font: "Arial"},
		{Kind: "note", W: 1, H: 1, FS: 1, Font: `Arial"; x`},
		{Kind: "note", W: 1, H: 1, FS: 1, Font: strings.Repeat("я", boardMaxFont+1)},
		{Kind: "note", W: 1, H: 1, FS: 1, Font: "Комик Санс"},
	}}
	if boardClean(&c, nil) != 0 || c.Items[0].Col != "" || c.Items[0].Path != "" || c.Items[0].PW != 0 || c.Items[1].FS != 0 || c.Items[1].Img != "" ||
		c.Items[1].Font != "" || c.Items[2].Font != "" || c.Items[3].Font != "" || c.Items[4].Font != "Комик Санс" {
		t.Errorf("%+v", c.Items)
	}
	for what, it := range map[string]boardItem{
		"стикер без шрифта": {Kind: "note", W: 1, H: 1},
		"длинный стикер":    {Kind: "note", W: 1, H: 1, FS: 1, Text: strings.Repeat("я", boardMaxText+1)},
		"длинное название":  {Kind: "sec", W: 1, H: 1, Text: strings.Repeat("я", boardMaxTitle+1)},
	} {
		if boardItemOK(it) {
			t.Error("принят", what)
		}
	}
	// только стикеры: для других программ это текст, пустой стикер — ничего
	for _, l := range []boardItems{add[:2], add[2:3]} {
		if put, err := boardClipData(l, nil); put == nil || err != nil {
			t.Error("текст для других программ:", err)
		}
	}

	// цвета на странице и здесь одни и те же
	js, err := webFS.ReadFile("web/js/boardnote.js")
	if err != nil {
		t.Fatal(err)
	}
	for _, k := range boardCols {
		if !strings.Contains(string(js), "\n  "+k+": [") {
			t.Error("в BD_COLS нет", k)
		}
		for _, lang := range []string{langRU, langEN} {
			if pageDict()[lang]["bd.col."+k] == "" {
				t.Error(lang, "нет названия цвета", k)
			}
		}
	}
}

// Файлы прежних версий открываются без потерь.
func TestBoardOldVersions(t *testing.T) {
	boardTestHome(t)
	text := `{"id":1,"kind":"text","x":0,"y":0,"w":30,"h":20,"text":"a","fs":20}`
	pic := boardTestPNG(t, 8, 8)
	name := "img/" + strings.Repeat("ab", 16) + ".png"
	img := `{"id":2,"kind":"img","img":"` + name + `","x":0,"y":0,"w":10,"h":10}`
	for v, items := range map[int]string{1: img, 2: img + "," + text, 3: img + "," + text + `,{"id":3,"kind":"note","x":0,"y":0,"w":30,"h":20,"fs":20}`} {
		js := fmt.Sprintf(`{"app":"kombain-board","v":%d,"items":[%s]}`, v, items)
		d, lost, err := readBoard(boardTestZip(t, boardEntry{"board.json", zip.Deflate, []byte(js)}, boardEntry{name, zip.Store, pic}))
		if err != nil || lost != 0 || len(d.Items) != v {
			t.Errorf("версия %d: предметов %d, потеряно %d, %v", v, len(d.Items), lost, err)
		}
	}
}

// Буфер обмена компьютера тест не трогает: проверяется только то, что хранит программа.
func TestBoardClip(t *testing.T) {
	dir := boardTestHome(t)
	d := boardTestDoc(t)
	p := filepath.Join(dir, "первая.kboard")
	if _, err := writeBoard(p, d, nil); err != nil {
		t.Fatal(err)
	}
	src, _ := os.ReadFile(d.Items[0].Path)
	if n, lost := boardClipSet(append(slices.Clone(d.Items), boardItem{ID: 99, Kind: "img", Path: boardSrcDir() + "/нет.png", W: 1, H: 1})); n == 0 || lost != 1 {
		t.Error("пропавшая картинка в буфере не замечена:", n, lost)
	}
	if n, lost := boardClipSet(d.Items); n == 0 || lost != 0 {
		t.Fatal("не скопировалось")
	}
	os.Remove(p) // первую доску удалили, прошло время, прошла чистка
	boardSrcPrune(time.Now().Add(time.Hour))
	items, lost, own := boardClipGet()
	if !own {
		t.Skip("буфер обмена в это время занял кто-то другой")
	}
	if lost != 0 || len(items) != 3 || items[0].X != -5.5 || items[0].PW != 300 {
		t.Fatalf("%+v, потеряно %d", items, lost)
	}
	if b, _ := os.ReadFile(items[0].Path); !bytes.Equal(b, src) {
		t.Error("вставляется не оригинал")
	}
	// дальше копировали в другой программе
	boardClip.seq--
	if _, _, own := boardClipGet(); own {
		t.Error("чужой буфер приняли за свой")
	}
	// чужой файл через копирование не прочитать
	if n, _ := boardClipSet(boardItems{{Kind: "img", Path: boardWrite(t, "x.png", boardTestPNG(t, 4, 4)), W: 1, H: 1}}); n != 0 {
		t.Error("скопировался файл не из папки досок")
	}

	put, err := boardClipData(d.Items[:1], nil)
	if put == nil || err != nil {
		t.Error("картинка для других программ:", err)
	}
	if _, err := boardClipData(d.Items, []byte("не PNG")); err == nil {
		t.Error("вместо снимка принят мусор")
	}
}

// Стрелки, правки картинок, группы и закрепление переживают запись, открытие и буфер доски.
func TestBoardArrowsAndEdits(t *testing.T) {
	dir := boardTestHome(t)
	p, d := filepath.Join(dir, "a.kboard"), boardTestDoc(t)
	src, _ := os.ReadFile(d.Items[0].Path)
	pic := &d.Items[0] // ID 7
	pic.Crop, pic.BW, pic.Op, pic.FX, pic.FY, pic.Grp, pic.Lock = [4]float64{.25, 0, .5, 1}, true, .4, true, true, 2, true
	d.Items[1].Grp = 2
	d.Items = append(d.Items,
		boardItem{ID: 20, Kind: "arr", X: 1, Y: 2, W: 300, H: .01, FS: 3, Col: "rose", FX: true, From: 7, To: 3},
		boardItem{ID: 21, Kind: "arr", X: 1, Y: 2, W: 30, H: 40, FS: 3, FY: true, Lock: true},
		boardItem{ID: 22, Kind: "pen", X: 1, Y: 2, W: 30, H: .01, FS: 6, Col: "blue", Pts: "AAAAAP//AAA="},
		boardItem{ID: 29, Kind: "pen", X: 1, Y: 2, W: 30, H: 9, FS: 28, Col: "sand", Pts: "AAAAAP//AAA=", Brush: "tape", Print: "dots"},
		boardItem{ID: 30, Kind: "pen", X: 1, Y: 2, W: 30, H: 9, FS: 28, Col: "teal", Pts: "AAAAAP//AAA=", Brush: "mark", Seed: 77},
		boardItem{ID: 23, Kind: "shp", X: 1, Y: 2, W: 30, H: 40, FS: 3, Shape: "star", Fill: true},
		boardItem{ID: 24, Kind: "arr", X: 1, Y: 2, W: 30, H: 40, FS: 3, From: 23},
	)
	if _, err := writeBoard(p, d, nil); err != nil {
		t.Fatal(err)
	}
	got, lost, err := readBoard(p)
	if err != nil || lost != 0 || len(got.Items) != len(d.Items) {
		t.Fatalf("предметов %d, потеряно %d, %v", len(got.Items), lost, err)
	}
	check := func(where string, items boardItems) {
		t.Helper()
		for i, w := range d.Items {
			g := items[i]
			g.PW, g.PH = w.PW, w.PH
			if g != w {
				t.Errorf("%s: %+v, нужно %+v", where, g, w)
			}
		}
	}
	check("файл", got.Items)
	if n, _ := boardClipSet(got.Items); n == 0 {
		t.Fatal("не скопировалось")
	}
	if items, _, own := boardClipGet(); own {
		check("буфер", items)
	}
	if now, _ := os.ReadFile(d.Items[0].Path); !bytes.Equal(now, src) {
		t.Error("файл картинки изменился")
	}

	// чужой файл: лишнее отбрасывается, предмет остаётся
	c := boardDoc{Items: boardItems{
		{ID: 1, Kind: "note", W: 1, H: 1, FS: 1, FX: true, BW: true, Op: .5, Crop: [4]float64{0, 0, .5, .5}, From: 2, Grp: -5},
		{ID: 2, Kind: "arr", W: 1, H: 1, FS: 1, From: 99, To: 3, Text: "x"},
		{ID: 3, Kind: "arr", W: 1, H: 1, FS: 1, From: 1, To: 1},
	}}
	if boardClean(&c, nil) != 0 || c.Items[0] != (boardItem{ID: 1, Kind: "note", W: 1, H: 1, FS: 1}) ||
		c.Items[1] != (boardItem{ID: 2, Kind: "arr", W: 1, H: 1, FS: 1}) || c.Items[2].From != 1 || c.Items[2].To != 0 {
		t.Errorf("%+v", c.Items)
	}
	for _, crop := range [][4]float64{{-.1, 0, 1, 1}, {0, 0, 0, 1}, {.6, 0, .5, 1}, {0, 0, 1e9, 1}} {
		if it := boardItemTrim(boardItem{Kind: "img", Crop: crop, Op: 7}); it.Crop != [4]float64{} || it.Op != 0 {
			t.Errorf("обрезка %v: %+v", crop, it)
		}
	}
	for _, pts := range []string{"", "AAAA", "AAAAAP//AA==", "не base64", strings.Repeat("A", boardMaxPts*6)} {
		if boardItemOK(boardItem{Kind: "pen", W: 1, H: 1, FS: 1, Pts: pts}) {
			t.Errorf("принята линия с точками %.20q", pts)
		}
	}
	c = boardDoc{Items: boardItems{
		{ID: 1, Kind: "shp", W: 1, H: 1, FS: 1, Shape: "x", Text: "x", FX: true, Pts: "x", Brush: "mark"},
		{ID: 2, Kind: "pen", W: 1, H: 1, FS: 1, Pts: "AAAAAP//AAA=", Brush: "x", Print: "dots", Seed: 5, Shape: "oval", Fill: true},
		{ID: 3, Kind: "arr", W: 1, H: 1, FS: 1, From: 1, To: 2},
	}}
	if boardClean(&c, nil) != 0 || c.Items[0] != (boardItem{ID: 1, Kind: "shp", W: 1, H: 1, FS: 1, Shape: "rect"}) ||
		c.Items[1] != (boardItem{ID: 2, Kind: "pen", W: 1, H: 1, FS: 1, Pts: "AAAAAP//AAA="}) || c.Items[2].From != 1 || c.Items[2].To != 0 {
		t.Errorf("%+v", c.Items)
	}
	js, _ := webFS.ReadFile("web/js/boardink.js")
	for _, k := range boardShapes {
		if !strings.Contains(string(js), "\n  "+k+": ") || pageDict()[langRU]["bd.shp."+k] == "" || pageDict()[langEN]["bd.shp."+k] == "" {
			t.Error("на странице нет фигуры", k)
		}
	}
	for _, k := range boardPrints {
		if !strings.Contains(string(js), "\n  "+k+": [") || pageDict()[langRU]["bd.prn."+k] == "" || pageDict()[langEN]["bd.prn."+k] == "" {
			t.Error("на странице нет принта", k)
		}
	}
	for _, k := range boardBrushes {
		if !strings.Contains(string(js), ", "+k+": [") || pageDict()[langRU]["bd.pens."+k] == "" || pageDict()[langEN]["bd.pens."+k] == "" {
			t.Error("на странице нет кисти", k)
		}
	}
	if boardItemOK(boardItem{Kind: "arr", W: 1, H: 1}) {
		t.Error("принята стрелка без толщины")
	}
}
