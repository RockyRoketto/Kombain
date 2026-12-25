package main

import (
	"context"
	"fmt"
	"math"
	"testing"
)

func TestVoiceSpans(t *testing.T) {
	fill := func(n int, v float64) []float64 {
		lv := make([]float64, n)
		for i := range lv {
			lv[i] = v + float64(i%2)
		}
		return lv
	}
	put := func(lv []float64, a, b int, v float64) {
		for i := a; i < b; i++ {
			lv[i] = v
		}
	}
	lv := fill(300, -62)
	put(lv, 50, 100, -20)
	put(lv, 70, 72, -55) // провал внутри фразы
	put(lv, 200, 230, -40)
	put(lv, 260, 261, -15) // щелчок
	for sens, want := range []string{"[[5 10]]", "[[5 10] [20 23]]", "[[5 10] [20 23]]"} {
		if got := fmt.Sprint(voiceSpans(lv, sens)); got != want {
			t.Errorf("ступень %d: %s, ждали %s", sens, got, want)
		}
	}
	noisy := fill(300, -35) // громкий фон: порог выше него
	put(noisy, 100, 150, -18)
	if got := fmt.Sprint(voiceSpans(noisy, 2)); got != "[[10 15]]" {
		t.Errorf("шумная запись: %s", got)
	}
	rare := fill(3000, -120) // три секунды речи на пять минут тишины
	put(rare, 1000, 1030, -25)
	if got := fmt.Sprint(voiceSpans(rare, 1)); got != "[[100 103]]" {
		t.Errorf("редкая речь: %s", got)
	}
	for name, lv := range map[string][]float64{"пусто": nil, "тишина": fill(100, -120), "ровный шум": fill(100, -30)} {
		if got := voiceSpans(lv, 2); got == nil || len(got) != 0 {
			t.Errorf("%s: %v", name, got)
		}
	}
}

func TestVoiceLevels(t *testing.T) {
	m := newMontFixture(t)
	lv, err := voiceLevels(context.Background(), m.ffm, noisy(m, "n.mp4", true)) // тон с 2-й по 4-ю секунду
	if err != nil {
		t.Fatal(err)
	}
	got := voiceSpans(lv, 1)
	if len(got) != 1 || math.Abs(got[0][0]-2) > 0.15 || math.Abs(got[0][1]-4) > 0.15 {
		t.Errorf("голос: %v", got)
	}
	if _, err := voiceLevels(context.Background(), m.ffm, m.color("c.mp4", "black", 64, 64, 30, 1, 0)); err == nil {
		t.Error("файл без звука: ошибки нет")
	}
}

// Много ключей: выражение ffmpeg не глубже своего предела, музыка опускается и поднимается там, где стоят ключи
func TestVolumeManyKeys(t *testing.T) {
	m := newMontFixture(t)
	src := m.make("tone.wav", "-f", "lavfi", "-i", "aevalsrc='0.5*sin(2*PI*500*t)':s=48000:d=120", "-ac", "2")
	var keys []Key
	for i := range 150 { // 600 ключей
		a := float64(i) * 0.8
		keys = append(keys, Key{S: a, V: 1}, Key{S: a + 0.1, V: 0.25}, Key{S: a + 0.4, V: 0.25}, Key{S: a + 0.5, V: 1})
	}
	k := &Keys{V: keys, X: keys}
	k.fit()
	if len(k.V) != 600 || len(k.X) != kfMax {
		t.Fatalf("после проверки: громкость %d, середина %d", len(k.V), len(k.X))
	}
	pcm := m.pcm(m.render(tracks([]Clip{{Path: src, Keys: &Keys{V: keys}}}), "wav"))
	full := rms(pcm, 0.6, 0.75)
	for _, i := range []float64{0, 40, 99, 149} {
		a := i * 0.8
		nearly(t, fmt.Sprintf("внизу, %.0f", i), rms(pcm, a+0.17, a+0.37)/full, 0.25, 0.02)
		nearly(t, fmt.Sprintf("наверху, %.0f", i), rms(pcm, a+0.55, a+0.75)/full, 1, 0.02)
	}
}
