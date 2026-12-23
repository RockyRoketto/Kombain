package main

import (
	"archive/zip"
	"bytes"
	"os"
	"path/filepath"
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

// Буфер обмена компьютера тест не трогает: проверяется только то, что хранит программа.
func TestBoardClip(t *testing.T) {
	dir := boardTestHome(t)
	d := boardTestDoc(t)
	p := filepath.Join(dir, "первая.kboard")
	if _, err := writeBoard(p, d, nil); err != nil {
		t.Fatal(err)
	}
	src, _ := os.ReadFile(d.Items[0].Path)
	if _, ok := boardClipSet(d.Items); !ok {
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
	if _, ok := boardClipSet(boardItems{{Kind: "img", Path: boardWrite(t, "x.png", boardTestPNG(t, 4, 4)), W: 1, H: 1}}); ok {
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
