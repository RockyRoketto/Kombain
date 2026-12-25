package main

import (
	"context"
	"math"
	"os/exec"
	"path/filepath"
	"testing"
)

// noisy: 6 секунд шипения, с 2-й по 4-ю секунду поверх него тон. pic добавляет картинку.
func noisy(m *montFixture, name string, pic bool) string {
	m.t.Helper()
	p := filepath.Join(m.dir, name)
	args := []string{"-v", "error", "-y",
		"-f", "lavfi", "-i", "anoisesrc=c=pink:a=0.03:r=48000:d=6:seed=7",
		"-f", "lavfi", "-i", "aevalsrc='if(between(t,2,4),0.1*sin(2*PI*700*t),0)':s=48000:d=6"}
	graph := "[0][1]amix=inputs=2:normalize=0,aformat=channel_layouts=stereo[a]"
	if pic {
		args = append(args, "-f", "lavfi", "-i", "color=c=gray:s=320x240:r=30:d=6")
	}
	args = append(args, "-filter_complex", graph, "-map", "[a]")
	if pic {
		args = append(args, "-map", "2:v", "-c:v", "libx264", "-preset", "ultrafast", "-c:a", "aac", "-b:a", "256k")
	}
	if out, err := exec.Command(m.ffm, append(args, p)...).CombinedOutput(); err != nil {
		m.t.Fatalf("%v: %s", err, out)
	}
	return p
}

func toDB(v float64) float64 { return 20 * math.Log10(v+1e-9) }

// checkClean: шум упал примерно на cut, тон остался той же громкости и на том же месте
func checkClean(t *testing.T, was, now []float64, cut float64) {
	t.Helper()
	if d := len(was) - len(now); d < -3000 || d > 3000 {
		t.Errorf("длина изменилась: %d и %d отсчётов", len(was), len(now))
	}
	if d := toDB(rms(was, 0.5, 1.5)) - toDB(rms(now, 0.5, 1.5)); math.Abs(d-cut) > 3 {
		t.Errorf("шум упал на %.1f дБ, ждали %.0f", d, cut)
	}
	if d := toDB(rms(now, 2.5, 3.5)) - toDB(rms(was, 2.5, 3.5)); math.Abs(d) > 1.5 {
		t.Errorf("тон изменился на %.1f дБ", d)
	}
	// сдвиг: где совпадение тона с исходным лучше всего. Период тона 68 отсчётов, а ищется сдвиг в 1200, поэтому смотрим на границы тона
	if a, b := rms(now, 1.9, 1.98), rms(now, 2.02, 2.1); toDB(b)-toDB(a) < 15 {
		t.Errorf("тон начинается не на своём месте: до %.1f дБ, после %.1f дБ", toDB(a), toDB(b))
	}
	if a, b := rms(now, 3.9, 3.98), rms(now, 4.03, 4.1); toDB(a)-toDB(b) < 10 {
		t.Errorf("тон кончается не на своём месте: до %.1f дБ, после %.1f дБ", toDB(a), toDB(b))
	}
}

func TestDenoiseRender(t *testing.T) {
	m := newMontFixture(t)
	src := noisy(m, "n.wav", false)
	was := m.pcm(m.render(tracks([]Clip{{Path: src}}), "wav"))
	for n, cut := range noiseCut {
		if n > 0 {
			checkClean(t, was, m.pcm(m.render(tracks([]Clip{{Path: src, Denoise: n}}), "wav")), float64(cut))
		}
	}
	// половина клипа, реверс и скорость: обработка не ломает место и длину
	half := m.pcm(m.render(tracks([]Clip{{Path: src, From: 3, Len: 2, Reverse: true, Denoise: 2}}), "wav"))
	if d := toDB(rms(half, 1.2, 1.9)) - toDB(rms(half, 0.1, 0.8)); d < 20 {
		t.Errorf("реверс: тон громче шума только на %.1f дБ", d)
	}
	nearly(t, "длина", float64(len(half))/48000, 2, 0.05)
}

func TestDenoiseSilence(t *testing.T) {
	m := newMontFixture(t)
	p := filepath.Join(m.dir, "s.wav")
	if out, err := exec.Command(m.ffm, "-v", "error", "-f", "lavfi", "-i", "anullsrc=r=48000:cl=stereo", "-t", "2", p).CombinedOutput(); err != nil {
		t.Fatalf("%v: %s", err, out)
	}
	m.render(tracks([]Clip{{Path: p, Denoise: 3}}), "wav") // убирать нечего, но ролик собирается
	if _, err := soundLevel(context.Background(), m.ffm, p, 0, 2, 0); err == nil || err.Error() != tr("mont.levelQuiet") {
		t.Errorf("тишина: %v", err)
	}
}

// Копия для просмотра звучит как результат
func TestDenoisePreview(t *testing.T) {
	m := newMontFixture(t)
	t.Setenv("LOCALAPPDATA", t.TempDir())
	src := noisy(m, "n.mp4", true)
	was := m.pcm(src)
	for _, snd := range []bool{true, false} {
		piece := proxyPiece{Dn: 2, Snd: snd}
		if st := waitPiece(t, m.ffm, src, piece); !st.Ready {
			t.Fatalf("копия не готова: %+v", st)
		}
		out, _ := proxyPiecePath(src, piece)
		if si := m.info(out); si.video == snd {
			t.Errorf("snd=%v, а картинка в копии: %v", snd, si.video)
		}
		checkClean(t, was, m.pcm(out), 20)
	}
}

func TestSoundLevel(t *testing.T) {
	m := newMontFixture(t)
	src := noisy(m, "n.wav", false)
	gain, err := soundLevel(context.Background(), m.ffm, src, 2, 2, 0)
	if err != nil || gain < 3 || gain > 15 {
		t.Fatalf("прибавка %.1f, %v", gain, err)
	}
	out := m.render(tracks([]Clip{{Path: src, From: 2, Len: 2, Level: gain}}), "wav")
	left, err := soundLevel(context.Background(), m.ffm, out, 0, 2, 0)
	if err != nil || math.Abs(left) > 0.7 {
		t.Errorf("после выравнивания осталось прибавить %.1f дБ, %v", left, err)
	}
	// пики не выше предела, даже если прибавка их туда толкает
	top := 0.0
	for _, v := range m.pcm(m.render(tracks([]Clip{{Path: src, Level: 25}}), "wav")) {
		top = max(top, math.Abs(v))
	}
	if toDB(top) > levelTop+0.3 {
		t.Errorf("пик %.1f дБ", toDB(top))
	}
}

func TestQuietPlace(t *testing.T) {
	lv := make([]float64, 100)
	for i := range lv {
		lv[i] = -20
	}
	for i := 40; i < 50; i++ {
		lv[i] = -60
	}
	for i := 80; i < 95; i++ {
		lv[i] = -120 // цифровая тишина
	}
	if at, ok := quietPlace(lv); !ok || at < 4 || at > 4.3 {
		t.Errorf("тихое место на %.1f с, %v", at, ok)
	}
	if _, ok := quietPlace(lv[80:95]); ok {
		t.Error("в тишине нашлось место с шумом")
	}
}
