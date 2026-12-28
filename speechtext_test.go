package main

import (
	"bytes"
	"encoding/binary"
	"math"
	"os"
	"path/filepath"
	"slices"
	"testing"
)

// Точные времена слов есть, только если выключить flash attention: иначе whisper.cpp молча пишет t_dtw = -1
func TestWhisperArgsDTW(t *testing.T) {
	if a := whisperArgs("m", "w", "o", "ru", 4, "small"); !slices.Contains(a, "-nfa") || !slices.Contains(a, "--dtw") {
		t.Errorf("%v", a)
	}
	if a := whisperArgs("m", "w", "o", "ru", 4, ""); slices.Contains(a, "-nfa") {
		t.Errorf("без времён слов замедляться незачем: %v", a)
	}
}

// звук 16 кГц: громко везде, кроме заданных мест
func speechTone(dur float64, quiet ...[2]float64) []byte {
	n := int(dur * 16000)
	b := []byte("RIFF\x00\x00\x00\x00WAVEfmt \x10\x00\x00\x00\x01\x00\x01\x00\x80\x3e\x00\x00\x00\x7d\x00\x00\x02\x00\x10\x00LIST\x03\x00\x00\x00abc\x00data\xff\xff\xff\xff")
	for i := 0; i < n; i++ {
		v := 9000 * math.Sin(float64(i)*.4)
		for _, q := range quiet {
			if s := float64(i) / 16000; s >= q[0] && s < q[1] {
				v = 0
			}
		}
		b = binary.LittleEndian.AppendUint16(b, uint16(int16(v)))
	}
	return b
}

func TestWordsToQuiet(t *testing.T) {
	lv, err := wordLevels(bytes.NewReader(speechTone(3, [2]float64{.96, 1.0}, [2]float64{1.8, 2.5})))
	if err != nil || len(lv) != 300 {
		t.Fatal(len(lv), err)
	}
	w := wordsToQuiet([]whisperWord{{0, .5, "раз"}, {1.03, 1.4, "два"}, {1.35, 1.5, "три"}, {2.46, 2.9, "четыре"}}, lv)
	if !near(w[1].Start, .98, .021) {
		t.Errorf("не подтянулось к тихому месту: %v", w[1].Start)
	}
	if !near(w[2].Start, 1.35, .011) {
		t.Errorf("тихого места рядом нет, двигать некуда: %v", w[2].Start)
	}
	s := speechWords(w, lv, 10, 3)
	if !near(s[2].B, 11.8, .03) || s[3].A < 12.38 || !near(s[3].B, 13, .011) || !near(s[0].B, s[1].A, .04) {
		t.Errorf("пауза перед словом не отделилась: %+v", s)
	}
	if got := speechWords([]whisperWord{{1, 2, "а"}}, nil, 0, 3); got[0].B != 3 {
		t.Errorf("без громкости слово тянется до следующего: %+v", got)
	}
}

func TestSpeechKeep(t *testing.T) {
	t.Setenv("LOCALAPPDATA", t.TempDir())
	t.Setenv("XDG_CACHE_HOME", t.TempDir())
	f := filepath.Join(t.TempDir(), "a.wav")
	os.WriteFile(f, []byte("x"), 0o644)
	key, _ := fileKey(f)
	x := speechText{Path: f, Model: "small", Lang: "ru", From: 4, To: 20, Words: []speechWord{{"раз", 5, 6}}}
	if err := speechKeep(key, x); err != nil {
		t.Fatal(err)
	}
	if got := speechFind(speechText{Path: f, Model: "small", Lang: "ru", From: 5, To: 10}); got == nil || len(got.Words) != 1 {
		t.Errorf("кусок внутри распознанного не нашёлся: %+v", got)
	}
	for _, q := range []speechText{{Path: f, Model: "small", Lang: "ru", From: 5, To: 30}, {Path: f, Model: "base", Lang: "ru", From: 5, To: 10}, {Path: f, Model: "small", Lang: "en", From: 5, To: 10}} {
		if speechFind(q) != nil {
			t.Errorf("нашлось чужое: %+v", q)
		}
	}
	x.To = 40
	speechKeep(key, x)
	if n := len(speechKept(key)); n != 1 {
		t.Errorf("покрытый кусок остался: %d", n)
	}
	os.WriteFile(f, []byte("xyz"), 0o644)
	if speechFind(speechText{Path: f, Model: "small", Lang: "ru", From: 5, To: 10}) != nil {
		t.Error("файл изменился, а текст прежний")
	}
	if _, err := speechQuery(speechText{Path: f, From: 5, To: 5}); err == nil {
		t.Error("пустой кусок принят")
	}
	if q, err := speechQuery(speechText{Path: f, To: 5, Model: "x", Lang: "../"}); err != nil || q.Model != "small" || q.Lang != "auto" {
		t.Errorf("%+v %v", q, err)
	}
}
