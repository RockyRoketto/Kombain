package main

import (
	"bytes"
	"context"
	"testing"
)

func TestQuietAuto(t *testing.T) {
	mix := func(parts ...[2]int) []int { // {сколько замеров, дБ}
		var lv []int
		for _, p := range parts {
			for i := 0; i < p[0]; i++ {
				lv = append(lv, p[1]+i%3)
			}
		}
		return lv
	}
	for _, c := range []struct {
		name   string
		lv     []int
		lo, hi int
	}{
		{"обычная запись", mix([2]int{700, -14}, [2]int{300, -55}), -50, -30},
		{"шумная запись", mix([2]int{700, -14}, [2]int{300, -34}), -32, -20},
		{"тихая запись", mix([2]int{700, -40}, [2]int{300, -66}), -64, -50},
		{"между фразами цифровая тишина", mix([2]int{500, -14}, [2]int{500, -100}), -60, -35},
		{"ровный шум", mix([2]int{1000, -30}), -40, -31}, // ниже самого тихого
		{"тишина", mix([2]int{1000, -100}), -70, -70},
		{"пусто", nil, -70, -70},
	} {
		if got := quietAuto(c.lv); got < c.lo || got > c.hi {
			t.Errorf("%s: порог %d, ждали от %d до %d", c.name, got, c.lo, c.hi)
		}
	}
}

func TestQuietFrames(t *testing.T) {
	lv, err := quietFrames(bytes.NewReader(make([]byte, quietHz/quietRate*2*3+10)))
	if err != nil || len(lv) != 4 || lv[0] != int(quietLow) {
		t.Errorf("три замера и хвост: %v %v", lv, err)
	}
}

// Настоящим ffmpeg: тон с 2-й по 4-ю секунду на тихом фоне
func TestQuietLevels(t *testing.T) {
	m := newMontFixture(t)
	q, err := quietLevels(context.Background(), m.ffm, noisy(m, "q.mp4", true))
	if err != nil {
		t.Fatal(err)
	}
	first, last := -1, -1
	for i, v := range q.Lv {
		if v >= q.Auto {
			if first < 0 {
				first = i
			}
			last = i + 1
		}
	}
	if a, b := float64(first)/quietRate, float64(last)/quietRate; a < 1.9 || a > 2.1 || b < 3.9 || b > 4.1 {
		t.Errorf("громко с %.2f по %.2f, порог %d", a, b, q.Auto)
	}
	if _, err := quietLevels(context.Background(), m.ffm, m.color("c.mp4", "black", 64, 64, 30, 1, 0)); err == nil {
		t.Error("у файла без звука должна быть ошибка")
	}
}
