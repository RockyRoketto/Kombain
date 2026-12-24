package main

import (
	"archive/zip"
	"math"
	"path/filepath"
	"regexp"
	"slices"
	"strings"
	"testing"
)

func boardTestStamp(id int, key string, ang float64) boardItem {
	return boardItem{ID: id, Kind: "stamp", X: 1, Y: 2, W: 88, H: 88, Stamp: key, Ang: ang}
}

// Штампы переживают запись, открытие и буфер со всеми полями.
func TestBoardStamps(t *testing.T) {
	dir := boardTestHome(t)
	var d boardDoc
	for i, k := range boardStamps {
		d.Items = append(d.Items, boardTestStamp(i+1, k, float64(i*4-14)+.5))
	}
	d.Items[0].Lock, d.Items[1].Grp, d.Items[2].Grp = true, 1, 1
	p := filepath.Join(dir, "a.kboard")
	if _, err := writeBoard(p, d, nil); err != nil {
		t.Fatal(err)
	}
	got, lost, err := readBoard(p)
	if err != nil || lost != 0 || got.V != boardVersion || !slices.Equal(got.Items, d.Items) {
		t.Fatalf("%+v, потеряно %d, %v", got, lost, err)
	}
	if n, lost := boardClipSet(d.Items); n == 0 || lost != 0 {
		t.Fatal("не скопировалось")
	}
	if items, lost, own := boardClipGet(); own && (lost != 0 || !slices.Equal(items, d.Items)) {
		t.Errorf("буфер: %+v, потеряно %d", items, lost)
	}
	var e boardDoc
	for i, c := range boardEmojis {
		e.Items = append(e.Items, boardTestStamp(i+1, c, 12.5))
	}
	if _, err := writeBoard(p, e, nil); err != nil {
		t.Fatal(err)
	}
	if got, lost, err := readBoard(p); err != nil || lost != 0 || !slices.Equal(got.Items, e.Items) {
		t.Fatalf("эмодзи: %+v, потеряно %d, %v", got, lost, err)
	}
	if boardVersion < 8 {
		t.Error("штампы появились в версии 8: прежняя программа должна отказаться открыть файл, а не потерять их")
	}
}

// Чужой файл: незнакомый значок не проходит, лишние поля уходят, угол в пределах.
func TestBoardStampHostile(t *testing.T) {
	boardTestHome(t)
	read := func(items string) boardDoc {
		t.Helper()
		d, _, err := readBoard(boardTestZip(t, boardEntry{"board.json", zip.Deflate, boardTestJSON(items)}))
		if err != nil {
			t.Fatal(err)
		}
		return d
	}
	const box = `"kind":"stamp","x":1,"y":2,"w":88,"h":88`
	for _, bad := range []string{`{"id":1,` + box + `}`, `{"id":1,` + box + `,"stamp":""}`, `{"id":1,` + box + `,"stamp":"constructor"}`,
		`{"id":1,` + box + `,"stamp":"Like"}`, `{"id":1,` + box + `,"stamp":"🐍"}`, `{"id":1,` + box + `,"stamp":"😀😀"}`, `{"id":1,` + box + `,"stamp":"⚡\ufe0f"}`, `{"id":1,"kind":"stamp","x":1,"y":2,"w":0,"h":88,"stamp":"like"}`} {
		if d := read(bad); len(d.Items) != 0 {
			t.Errorf("принят %s: %+v", bad, d.Items)
		}
	}
	d := read(`{"id":1,` + box + `,"stamp":"star","ang":-15,"text":"x","fs":9,"font":"Arial","col":"rose","path":"C:/a.png","pw":5,"ph":5,"crop":[0,0,0.5,0.5],"bw":true,"op":0.5,"fx":true,"fy":true,"rot":2,"from":2,"to":3,"pts":"AAAA","brush":"tape","print":"dots","seed":5,"shape":"oval","fill":true},` +
		`{"id":2,` + box + `,"stamp":"fire","ang":1e9},` +
		`{"id":3,"kind":"note","x":0,"y":0,"w":9,"h":9,"fs":2,"stamp":"like","ang":5},` +
		`{"id":4,"kind":"arr","x":0,"y":0,"w":9,"h":9,"fs":2,"from":1,"to":3}`)
	want := []boardItem{boardTestStamp(1, "star", -15), boardTestStamp(2, "fire", 0), {ID: 3, Kind: "note", W: 9, H: 9, FS: 2}, {ID: 4, Kind: "arr", W: 9, H: 9, FS: 2, To: 3}}
	if !slices.Equal([]boardItem(d.Items), want) {
		t.Errorf("%+v", d.Items)
	}
	for _, a := range []float64{math.NaN(), math.Inf(1), 180.5, -181} {
		if it := boardItemTrim(boardTestStamp(1, "like", a)); it.Ang != 0 {
			t.Errorf("угол %v остался", a)
		}
	}
}

// Значки на странице и на сервере одни и те же, у каждого есть название.
func TestBoardStampPage(t *testing.T) {
	js, _ := webFS.ReadFile("web/js/boardstamp.js")
	_, s, ok := strings.Cut(string(js), "const BD_STAMPS = {\n")
	s, _, ok2 := strings.Cut(s, "\n};")
	if !ok || !ok2 {
		t.Fatal("в boardstamp.js нет BD_STAMPS")
	}
	var page []string
	for _, m := range regexp.MustCompile(`(?m)^  (\w+): \[`).FindAllStringSubmatch(s, -1) {
		page = append(page, m[1])
		if pageDict()[langRU]["bd.stp."+m[1]] == "" || pageDict()[langEN]["bd.stp."+m[1]] == "" {
			t.Error("нет названия штампа", m[1])
		}
	}
	if !slices.Equal(page, boardStamps) {
		t.Errorf("на странице %v, на сервере %v", page, boardStamps)
	}
	_, s, ok = strings.Cut(string(js), "const BD_EMOJI = [")
	s, _, ok2 = strings.Cut(s, "];")
	if !ok || !ok2 {
		t.Fatal("в boardstamp.js нет BD_EMOJI")
	}
	var emo []string
	for _, m := range regexp.MustCompile(`'([^']+)'`).FindAllStringSubmatch(s, -1) {
		emo = append(emo, m[1])
	}
	if !slices.Equal(emo, boardEmojis) {
		t.Errorf("на странице %v, на сервере %v", emo, boardEmojis)
	}
	file, _ := webFS.ReadFile("web/js/boardfile.js")
	if !strings.Contains(string(file), "'stamp', 'ang'") {
		t.Error("BD_FIELDS не пишет поля штампа")
	}
}
