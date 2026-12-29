package main

import (
	"context"
	"math"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
)

func TestSepRange(t *testing.T) {
	for _, c := range []struct{ dur, from, to, start, length float64 }{
		{300, 20, 40, 0, 300},         // короткий файл целиком
		{3600, 100, 130, 90, 50},      // длинный: кусок с запасом
		{3600, 4.5, 30, 0, 40},        // запас слева упёрся в начало
		{3600, 3500, 3598, 3490, 110}, // и справа в конец
		{3600, 100.7, 130, 90, 50},    // начало на целой секунде
	} {
		s, l := sepRange(c.dur, c.from, c.to)
		if s != c.start || math.Abs(l-c.length) > 1e-9 {
			t.Errorf("%+v: %v %v", c, s, l)
		}
	}
}

func TestSepProgress(t *testing.T) {
	var p sepProgress
	last := -1.0
	for _, s := range []string{
		"load_backend: loaded CPU backend",
		"[TRACE ts=1] mel_band_roformer.session.step 176400",
		"[TRACE ts=1] mel_band_roformer.session.frames 705600",
		"[TIMING ts=1] mel_band_roformer.stft_ms 16.1",
		"[TIMING ts=1] mel_band_roformer.istft_ms 12.4",
	} {
		last = p.line(s)
	}
	if last != 25 {
		t.Fatalf("после первого из четырёх кусков: %v", last)
	}
	for range 9 {
		last = p.line("[TIMING ts=1] mel_band_roformer.istft_ms 12.4")
	}
	if last != 100 {
		t.Fatalf("больше 100: %v", last)
	}
}

func TestSepPick(t *testing.T) {
	for vram, want := range map[float64]string{-1: sepLight, 2048: sepLight, 4000: sepFine, 16384: sepFine} {
		if got := sepPick(vram); got != want {
			t.Errorf("%v МБ: %s", vram, got)
		}
	}
	c, err := aiCatalog()
	if err != nil {
		t.Fatal(err)
	}
	for _, id := range []string{sepFine, sepLight} {
		steps, err := aiSteps(c, Installed{}, []string{id})
		if err != nil || len(steps) == 0 || steps[len(steps)-1].ID != id {
			t.Errorf("%s: %v %v", id, steps, err)
		}
	}
}

// Чужие файлы не трогаем, у пары один номер
func TestSepPlace(t *testing.T) {
	dir := t.TempDir()
	w := func(p, s string) string {
		p = filepath.Join(dir, p)
		if err := os.WriteFile(p, []byte(s), 0o644); err != nil {
			t.Fatal(err)
		}
		return p
	}
	v, m := w("v.tmp", "v"), w("m.tmp", "m")
	if isTemp(v) {
		t.Skip("временная папка считается папкой программы")
	}
	w("ролик ("+tr("sep.nameMusic")+").flac", "чужое")
	gv, gm, err := sepPlace(filepath.Join(dir, "ролик.mp4"), v, m)
	if err != nil {
		t.Fatal(err)
	}
	if !strings.HasSuffix(gv, " 2).flac") || !strings.HasSuffix(gm, " 2).flac") {
		t.Errorf("имена: %s, %s", gv, gm)
	}
	if b, _ := os.ReadFile(gm); string(b) != "m" {
		t.Errorf("не то содержимое: %q", b)
	}
}

// Голос и музыка вместе — ровно исходный звук, а кусок файла той длины, которую просили
func TestSepSum(t *testing.T) {
	ffm, err := exec.LookPath("ffmpeg")
	if err != nil {
		t.Skip("нет ffmpeg")
	}
	dir := t.TempDir()
	p := func(n string) string { return filepath.Join(dir, n) }
	ctx := context.Background()
	must := func(args ...string) {
		t.Helper()
		if err := sepFFmpeg(ctx, ffm, args...); err != nil {
			t.Fatal(err)
		}
	}
	// звук короче картинки
	must("-f", "lavfi", "-i", "color=d=4:s=64x64:r=10", "-f", "lavfi", "-i", "sine=f=440:d=2:r=48000", "-c:a", "aac", p("a.mp4"))
	must(sepInArgs(MediaInfo{}, p("a.mp4"), p("in.wav"), 1, 3)...)
	must("-f", "lavfi", "-i", "sine=f=900:d=3:r=44100", "-ac", "2", "-filter:a", "volume=0.5", p("voc.wav"))
	must(sepOutArgs(p("in.wav"), p("voc.wav"), p("v.flac"), p("m.flac"))...)
	must("-i", p("v.flac"), "-i", p("m.flac"), "-filter_complex", "amix=2:normalize=0", "-c:a", "pcm_s16le", p("sum.wav"))
	pcm := func(n string) []int16 {
		out, err := exec.Command(ffm, "-v", "error", "-i", p(n), "-f", "s16le", "-ac", "2", "-ar", "44100", "-").Output()
		if err != nil {
			t.Fatal(err)
		}
		s := make([]int16, len(out)/2)
		for i := range s {
			s[i] = int16(out[2*i]) | int16(out[2*i+1])<<8
		}
		return s
	}
	a, b := pcm("in.wav"), pcm("sum.wav")
	if len(a) != 3*44100*2 || len(b) != len(a) {
		t.Fatalf("длина: %d и %d", len(a), len(b))
	}
	for i := range a {
		if d := int(a[i]) - int(b[i]); d > 2 || d < -2 {
			t.Fatalf("отсчёт %d: %d и %d", i, a[i], b[i])
		}
	}
}
