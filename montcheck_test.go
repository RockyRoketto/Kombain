package main

import (
	"bytes"
	"fmt"
	"image/png"
	"math"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
)

// Находки проверки монтажа 2026-12-28.

// Полупрозрачное над пустотой: в формате без прозрачности слой ложится на чёрное, а не выходит сплошным. В 10 битах
// тот же цвет: свой overlay ffmpeg делал его вчетверо темнее (tlOver10).
func TestSoftOverEmpty(t *testing.T) {
	m := newMontFixture(t)
	half := m.png("half.png", "color=c=0xc86432@0.5:s=320x240,format=rgba")
	deep := m.movie("deep.mov", "color=c=blue:s=320x240:r=10", 1, 0, "-c:v", "prores_ks", "-profile:v", "3", "-pix_fmt", "yuv422p10le")
	want := [3]float64{100, 50, 25}
	for name, p := range map[string]Project{
		"картинка одна":       tracks([]Clip{{Path: half, Len: 1}}),
		"наложение":           tracks([]Clip{{Path: half, Len: 1, Blend: "screen"}}),
		"рядом 10 бит":        tracks([]Clip{{Path: deep, At: 1, Len: 1}}, []Clip{{Path: half, Len: 1}}),
		"в композиции 10 бит": withComps(tracks([]Clip{{Path: deep, At: 1, Len: 1}}, []Clip{{Comp: 1, Len: 1}}), Comp{ID: 1, W: 320, H: 240, Tracks: tracks([]Clip{}, []Clip{{Path: half, Len: 1}}).Tracks}),
	} {
		got := m.rgbAt(m.render(p, "mp4"), 0.5, 0.5)
		for i := range want {
			nearly(t, name, got[i], want[i], 5)
		}
	}
	// прозрачное поверх 10 бит в формате с прозрачностью
	got := m.rgbAt(m.render(tracks([]Clip{{Path: deep, Len: 1}}, []Clip{{Path: half, Len: 1}}), "prores4444"), 0.5, 0.5)
	for i, v := range [3]float64{100, 50, 152} {
		nearly(t, "поверх 10 бит", got[i], v, 6)
	}
}

// Плавность, которую заменил переход, не возвращается, когда метка вывода или снимок кадра стоят уже после перехода
func TestFadeUnderTransCut(t *testing.T) {
	m := newMontFixture(t)
	a, b := m.color("a.mp4", "black", 320, 240, 10, 2, 0), m.color("b.mp4", "white", 320, 240, 10, 3, 0)
	p := tracks([]Clip{{Path: a, Len: 1}, {Path: b, At: 1, Len: 2, FadeIn: 1.5, TrIn: &Trans{Kind: "fade", Dur: 0.4}}})
	p.In, p.Out = 1.3, 2.5
	if y := m.firstLuma(m.render(p, "mp4")); y < 225 {
		t.Errorf("после перехода клип темнее, чем должен: %d", y)
	}
}

func TestGamutOf(t *testing.T) {
	for line, want := range map[string]string{
		"Video: h264, yuv420p(tv, bt709, progressive), 1280x720":                  "",
		"Video: h264, yuv420p(tv, bt470bg/bt470bg/smpte170m), 1280x720":           "bt470bg",
		"Video: hevc, yuv420p(tv, bt709/smpte432/bt709), 1280x720":                "smpte432",
		"Video: hevc, yuv420p10le(tv, bt2020nc/bt2020/arib-std-b67), 1920x1080":   "bt2020",
		"Video: h264, yuv420p(tv, bt470bg/unknown/unknown), 1280x720":             "",
		"Video: h264, yuv420p, 640x360":                                           "",
		"Video: png, rgba(pc, gbr/unknown/unknown), 640x360":                      "",
		"Video: h264, yuv420p(tv, smpte170m, progressive), 720x480 [SAR 8:9 DAR]": "",
	} {
		if got := gamutOf(line); got != want {
			t.Errorf("%s: %q, а нужно %q", line, got, want)
		}
	}
}

// Кадр из видео BT.709 помечен как sRGB: с меткой видео браузер показывал его темнее самого видео
func TestFrameColorTag(t *testing.T) {
	m := newMontFixture(t)
	src := m.movie("hd.mp4", "testsrc2=s=1280x720:r=10", 1, 0, "-vf", "scale=out_color_matrix=bt709:out_range=tv,format=yuv420p", "-c:v", "libx264",
		"-colorspace", "bt709", "-color_primaries", "bt709", "-color_trc", "bt709")
	one, err := saveFrame(m.ffm, src, 0.5, false)
	if err != nil {
		t.Fatal(err)
	}
	still, err := saveStill(m.ffm, src, 0.5)
	if err != nil {
		t.Fatal(err)
	}
	mont, err := saveMontFrame(m.ffm, tracks([]Clip{{Path: src}}), 0.5)
	if err != nil {
		t.Fatal(err)
	}
	for _, p := range []string{one, still, mont} {
		b, _ := os.ReadFile(p)
		if !bytes.Contains(b, []byte("sRGB")) || bytes.Contains(b, []byte("cICP")) {
			t.Errorf("%s: метка цвета не sRGB", p)
		}
	}
	if pngColor(true, "bt2020") != "" || !strings.Contains(pngColor(false, "smpte432"), "smpte432") {
		t.Error("метки HDR и P3 должны остаться")
	}
}

// HD-видео без метки матрицы: удаление фона, цвет и сохранение кадра не меняют его цветов
func TestUntaggedHDInRGB(t *testing.T) {
	m := newMontFixture(t)
	src := m.movie("hd.mp4", "color=c=0xff1800:s=1280x720:r=10", 1, 0, "-vf", "scale=out_color_matrix=bt709:out_range=tv,format=yuv420p,setparams=colorspace=unknown", "-c:v", "libx264")
	if m.info(src).matrix != "bt709" {
		t.Fatal("файл должен быть без метки")
	}
	check := func(name, file string) {
		t.Helper()
		got := m.rgbAt(file, 0.5, 0.5)
		for i, v := range [3]float64{255, 24, 0} {
			nearly(t, name, got[i], v, 6)
		}
	}
	for name, c := range map[string]Clip{
		"как есть": {}, "фон": {KeyColor: "#0000ff", KeySim: 0.1, KeyBlend: 0.05}, "цвет": {ColTemp: 0.004}, "слой": {Op: opv(0.999)},
	} {
		c.Path = src
		check(name, m.render(tracks([]Clip{c}), "mp4"))
	}
	checkPNG := func(name, file string) {
		t.Helper()
		b, _ := os.ReadFile(file)
		img, err := png.Decode(bytes.NewReader(b))
		if err != nil {
			t.Fatal(err)
		}
		r, g, bl, _ := img.At(100, 100).RGBA()
		nearly(t, name+" R", float64(r>>8), 255, 6)
		nearly(t, name+" G", float64(g>>8), 24, 6)
		nearly(t, name+" B", float64(bl>>8), 0, 6)
	}
	one, err := saveFrame(m.ffm, src, 0.5, false)
	if err != nil {
		t.Fatal(err)
	}
	checkPNG("кадр", one)
	still, err := saveStill(m.ffm, src, 0.5)
	if err != nil {
		t.Fatal(err)
	}
	checkPNG("стоп-кадр", still)
}

// Реверс в просмотре не отстаёт: у куска, склеенного из частей, кадры стоят ровно на своих местах. Со звуком AAC в частях
// они съезжали на 23 мс с каждой частью.
func TestReversePieceFrames(t *testing.T) {
	m := newMontFixture(t)
	t.Setenv("LOCALAPPDATA", t.TempDir())
	t.Setenv("XDG_CACHE_HOME", t.TempDir())
	defer proxyCleanup()
	src := m.movie("ramp.mov", "color=c=black:s=160x120:r=25", 2, 440, append([]string{"-vf", "format=yuv420p,geq=lum='20+N*4':cb=128:cr=128"}, compX264...)...)
	proxySegment = 0.6
	defer func() { proxySegment = 8 }()
	piece := proxyPiece{Rev: true, From: 0, Len: 2}
	if st := waitPiece(t, m.ffm, src, piece); !st.Ready {
		t.Fatalf("реверс: %+v", st)
	}
	out, _ := proxyPiecePath(src, piece)
	nearly(t, "длина", m.info(out).dur, 2, 0.03)
	for _, n := range []int{1, 20, 44} {
		cmd := exec.Command(m.ffm, "-hide_banner", "-loglevel", "error", "-i", out, "-vf", fmt.Sprintf("trim=start=%g,crop=4:4,extractplanes=y", (float64(n)+0.02)/25-0.02), "-frames:v", "1", "-f", "rawvideo", "-")
		b, err := cmd.Output()
		if err != nil || len(b) == 0 {
			t.Fatal(n, err)
		}
		nearly(t, fmt.Sprintf("кадр %d", n), float64(b[0]), float64(20+(49-n)*4), 1.5)
	}
}

// Плавность ключей в реверсе: от ключа, который раньше на дорожке, одинаково у рамки, кадрирования и цвета, как в просмотре
func TestReverseKeyEase(t *testing.T) {
	m := newMontFixture(t)
	src := m.color("grey.mp4", "0x808080", 320, 240, 25, 3, 0)
	for _, c := range []Clip{{Len: 3}, {From: 0.4, Len: 2.4}, {From: 0.4, Len: 2.4, Speed: 2}} {
		c.Path, c.Reverse = src, true
		end := c.From + c.Len
		c.Keys = &Keys{KB: []Key{{S: 0.4, V: 0, E: "out"}, {S: end, V: 0.8, E: "in"}}}
		speed := max(c.Speed, 1)
		p := kfEase("in", 0.5*speed/(end-0.4))
		out := m.render(tracks([]Clip{c}), "mp4")
		cut := 1 - 0.8*(1-p) // нижний край картинки
		if in, below := m.rgbAt(out, 0.5, cut-0.04)[0], m.rgbAt(out, 0.5, min(cut+0.04, 1))[0]; in < 100 || below > 40 {
			t.Errorf("кадрирование: у края %.2f яркость %v и %v", cut, in, below)
		}
		c.Keys = &Keys{GB: []Key{{S: 0.4, V: 0, E: "out"}, {S: end, V: 0.8, E: "in"}}}
		got, want := m.rgbAt(m.render(tracks([]Clip{c}), "mp4"), 0.5, 0.5), gradeCalc(m.rgbOf(src), Clip{ColBri: 0.8 * (1 - p)})
		nearly(t, "яркость", got[0], want[0], 6)
	}
}

// У фото на стыке с переходом ключи кадрирования и цвета и прорисовка фигуры идут от места клипа, а не раньше на полперехода
func TestPhotoJoinTime(t *testing.T) {
	t.Setenv("LOCALAPPDATA", t.TempDir())
	m := newMontFixture(t)
	black := m.color("black.mp4", "black", 320, 240, 30, 1, 0)
	white := m.png("white.png", "color=c=white:s=320x240")
	tr := &Trans{Kind: "fade", Dur: 0.4}
	out := m.render(tracks([]Clip{{Path: black, Len: 1}, {Path: white, At: 1, Len: 2, TrIn: tr, Keys: &Keys{KB: []Key{{S: 0}, {S: 1, V: 0.8}}}}}), "mp4")
	want := 1 - 0.8*0.5 // секунда 1,5: срезано 0,4
	img := func(y float64) float64 {
		b, err := exec.Command(m.ffm, "-hide_banner", "-loglevel", "error", "-ss", "1.5", "-i", out, "-frames:v", "1", "-vf", fmt.Sprintf("crop=8:4:100:%d,scale=1:1", int(y*240)), "-f", "rawvideo", "-pix_fmt", "gray", "-").Output()
		if err != nil || len(b) == 0 {
			t.Fatal(err)
		}
		return float64(b[0])
	}
	if in, below := img(want-0.06), img(want+0.05); in < 200 || below > 30 {
		t.Errorf("кадрирование на стыке: выше края %v, ниже %v", in, below)
	}
	var frames []string
	for i := range 20 {
		frames = append(frames, grayPNG(t, uint8(i*10)))
	}
	seq, _, err := saveShapeSeq(frames, 30)
	if err != nil {
		t.Fatal(err)
	}
	full, _, err := saveTextPNG(grayPNG(t, 255))
	if err != nil {
		t.Fatal(err)
	}
	out = m.render(tracks([]Clip{{Path: black, Len: 1}, {Path: full, At: 1, Len: 2, Seq: seq, SeqN: 20, SeqFps: 30, TrIn: tr}}), "mp4")
	for _, n := range []int{8, 12, 18} {
		nearly(t, fmt.Sprintf("прорисовка, кадр %d", n), m.midGray(out, 30+n), float64(n*10), 6)
	}
}

// Снимок пустого места говорит, что там пусто, а не про метки вывода, которых никто не ставил
func TestFrameOfEmptyPlace(t *testing.T) {
	m := newMontFixture(t)
	a := m.color("a.mp4", "red", 320, 240, 10, 1, 0)
	if _, err := saveMontFrame(m.ffm, tracks([]Clip{{Path: a, Len: 1}, {Path: a, At: 2, Len: 1}}), 1.5); err == nil || err.Error() != tr("mont.frameEmpty") {
		t.Errorf("ошибка: %v", err)
	}
}

// Звук и картинка вместе: вспышка и щелчок в файле стоят в одно время и в ролике обязаны прийти вместе, при скорости, реверсе,
// переходах, обрезке, метках вывода и внутри композиции
func TestSyncEverywhere(t *testing.T) {
	m := newMontFixture(t)
	src := m.make("sync.mov", "-f", "lavfi", "-i", "color=c=black:s=160x120:r=25:d=4,format=yuv420p,geq=lum='if(between(N,25,27)+between(N,60,62),235,16)':cb=128:cr=128",
		"-f", "lavfi", "-i", "aevalsrc='0.8*sin(2*PI*1000*t)*(between(t,1,1.12)+between(t,2.4,2.52))':s=48000:d=4", "-c:v", "libx264", "-preset", "ultrafast", "-crf", "12", "-c:a", "pcm_s16le")
	hole := m.make("hole.mkv", "-i", src, "-c:v", "copy", "-af", "aselect='gt(t,0.3)*not(between(t,1.3,2))'", "-c:a", "pcm_s16le") // звук начинается поздно и с дырой
	quiet := m.color("quiet.mp4", "black", 160, 120, 25, 3, 0)
	events := func(name, file string) (v, a []float64) {
		raw, err := exec.Command(m.ffm, "-hide_banner", "-loglevel", "error", "-i", file, "-map", "0:v", "-vf", "fps=100,scale=1:1", "-pix_fmt", "gray", "-f", "rawvideo", "-").Output()
		if err != nil {
			t.Fatal(name, err)
		}
		on := false
		for i, y := range raw {
			if y > 110 != on {
				if on = !on; on {
					v = append(v, float64(i)/100)
				}
			}
		}
		snd, err := exec.Command(m.ffm, "-hide_banner", "-loglevel", "error", "-i", file, "-map", "0:a", "-ac", "1", "-ar", "8000", "-f", "s16le", "-").Output()
		if err != nil {
			t.Fatal(name, err)
		}
		last := -1.0
		for i := 0; i+1 < len(snd); i += 2 {
			if s := int(int16(uint16(snd[i]) | uint16(snd[i+1])<<8)); s > 3500 || s < -3500 {
				at := float64(i/2) / 8000
				if last < 0 || at-last > 0.15 {
					a = append(a, at)
				}
				last = at
			}
		}
		return v, a
	}
	tr := func(d float64) *Trans { return &Trans{Kind: "fade", Dur: d} }
	marks := func(p Project, in, out float64) Project { p.In, p.Out = in, out; return p }
	for _, c := range []struct {
		name string
		p    Project
		want []float64
	}{
		{"как есть", tracks([]Clip{{Path: src, Len: 4}}), []float64{1, 2.4}},
		{"обрезка", tracks([]Clip{{Path: src, From: 0.52, Len: 3}}), []float64{0.48, 1.88}},
		{"пауза перед", tracks([]Clip{{Path: src, At: 0.8, Len: 3}}), []float64{1.8, 3.2}},
		{"скорость 2", tracks([]Clip{{Path: src, Len: 4, Speed: 2}}), []float64{0.5, 1.2}},
		{"скорость 0.5", tracks([]Clip{{Path: src, From: 0.6, Len: 2.4, Speed: 0.5}}), []float64{0.8, 3.6}},
		{"реверс", tracks([]Clip{{Path: src, Len: 4, Reverse: true}}), []float64{1.48, 2.88}},
		{"реверс и скорость", tracks([]Clip{{Path: src, From: 0.4, Len: 3, Reverse: true, Speed: 1.5}}), []float64{0.587, 1.52}},
		{"стык", tracks([]Clip{{Path: quiet, Len: 1}, {Path: src, At: 1, From: 0.4, Len: 3, TrIn: tr(0.8)}}), []float64{1.6, 3}},
		{"стык без запаса", tracks([]Clip{{Path: quiet, Len: 1}, {Path: src, At: 1, Len: 3, TrIn: tr(0.8)}}), []float64{2, 3.4}},
		{"стык со скоростью", tracks([]Clip{{Path: quiet, Len: 1}, {Path: src, At: 1, From: 0.2, Len: 3, Speed: 1.25, TrIn: tr(0.6)}}), []float64{1.64, 2.76}},
		{"стык с реверсом", tracks([]Clip{{Path: quiet, Len: 1}, {Path: src, At: 1, From: 0.4, Len: 3, Reverse: true, TrIn: tr(0.8)}}), []float64{1.88, 3.28}},
		{"дыра", tracks([]Clip{{Path: hole, At: 0.4, Len: 3.6}}), []float64{1.4, 2.8}},
		{"дыра и скорость", tracks([]Clip{{Path: hole, Len: 4, Speed: 1.6}}), []float64{0.625, 1.5}},
		{"дыра и реверс", tracks([]Clip{{Path: hole, Len: 4, Reverse: true}}), []float64{1.48, 2.88}},
		{"метки", marks(tracks([]Clip{{Path: src, At: 0.4, Len: 4}}), 0.8, 3.6), []float64{0.6, 2}},
		{"метки и скорость", marks(tracks([]Clip{{Path: src, Len: 4, Speed: 1.6}}), 0.4, 2.2), []float64{0.225, 1.1}},
		{"метки и реверс", marks(tracks([]Clip{{Path: src, Len: 4, Reverse: true}}), 0.6, 3.6), []float64{0.88, 2.28}},
		{"композиция", withComps(tracks([]Clip{{Comp: 1, At: 0.4, From: 0.2, Len: 3, Speed: 1.25}}), Comp{ID: 1, W: 160, H: 120, Tracks: tracks([]Clip{{Path: src, Len: 4}}).Tracks}), []float64{1.04, 2.16}},
	} {
		v, a := events(c.name, m.render(c.p, "mp4"))
		if len(v) != len(c.want) || len(a) != len(c.want) {
			t.Errorf("%s: вспышки %v, щелчки %v, ждали %v", c.name, v, a, c.want)
			continue
		}
		for i, w := range c.want {
			nearly(t, c.name+": вспышка", v[i], w, 0.045)
			nearly(t, c.name+": щелчок", a[i], w, 0.045) // atempo размывает щелчок до 40 мс
		}
	}
}

// Слой с прозрачностью над клипом, у которого есть свои эффекты: там, где верхний слой прозрачен, нижний не меняется.
// ffmpeg считал нижний умноженным на прозрачность, и цвет тени заливал весь кадр.
func TestSoftOverEffects(t *testing.T) {
	m := newMontFixture(t)
	low, high := m.color("low.mp4", "0x306090", 320, 240, 10, 2, 0), m.color("high.mp4", "0x20c040", 320, 240, 10, 2, 0)
	half := m.png("half.png", "color=c=red@0.5:s=100x100,format=rgba,pad=320:240:0:0:color=orange@0")
	small := Clip{W: 0.3, H: 0.3, X: 0.05, Y: 0.05}
	with := func(c Clip, f func(c *Clip)) Clip { f(&c); return c }
	tops := map[string]Clip{
		"тень":        with(small, func(c *Clip) { c.Path, c.ShadowA, c.ShadowC, c.ShadowX = high, 0.9, "#ff8800", 0.05 }),
		"мягкая тень": with(small, func(c *Clip) { c.Path, c.ShadowA, c.ShadowC, c.ShadowB = high, 0.9, "#ff8800", 0.02 }),
		"картинка":    {Path: half},
		"размытие":    with(small, func(c *Clip) { c.Path, c.Blur = high, 0.02 }),
		"появление":   with(small, func(c *Clip) { c.Path, c.FadeIn = high, 1 }),
	}
	lows := map[string]Clip{
		"обычный": {}, "полупрозрачный": {Op: opv(0.5)}, "размытый": {Blur: 0.02}, "без фона": {KeyColor: "#ff0000", KeySim: 0.1},
		"с тенью": {W: 0.8, H: 0.8, X: 0.1, Y: 0.1, ShadowA: 0.5, ShadowC: "#ffffff", ShadowX: 0.02}, "появление": {FadeIn: 1},
		"ключи": {Keys: &Keys{B: []Key{{S: 0, V: 0.01}, {S: 1, V: 0.03}}}}, "цвет": {ColBri: 0.1},
	}
	for ln, l := range lows {
		l.Path, l.Len = low, 2
		alone := m.rgbAt(m.render(tracks([]Clip{l}), "mp4"), 0.75, 0.75)
		for tn, c := range tops {
			c.Len = 2
			got := m.rgbAt(m.render(tracks([]Clip{l}, []Clip{c}), "mp4"), 0.75, 0.75)
			for i := range got {
				if math.Abs(got[i]-alone[i]) > 9 {
					t.Errorf("%s под слоем «%s»: %v, а один %v", ln, tn, got, alone)
					break
				}
			}
		}
	}
}

func TestWavPack(t *testing.T) {
	m := newMontFixture(t)
	a := m.color("a.mp4", "red", 160, 120, 10, 2, 440)
	mp3 := m.make("a.mp3", "-f", "lavfi", "-i", "sine=d=2", "-af", "atrim=start=0.0113", "-c:a", "libmp3lame")
	p := tracks([]Clip{{Path: a, Len: 1.5}, {Path: mp3, At: 1.5, Len: 0.5}})
	p.In, p.Out = 0.2, 1.8
	nearly(t, "монтаж", m.info(m.render(p, "wv")).dur, 1.6, 0.05)
	out := filepath.Join(t.TempDir(), "a.wv")
	if b, err := exec.Command(m.ffm, buildArgs(formats["wv"], StartReq{Overwrite: true}, mp3, out, m.info(mp3), false, nil)...).CombinedOutput(); err != nil {
		t.Errorf("%v: %s", err, b)
	}
}

// «Удалить фон» у файла со своей прозрачностью: она остаётся
func TestKeyKeepsFileAlpha(t *testing.T) {
	m := newMontFixture(t)
	half := m.png("half.png", "color=c=0xc86432@0.5:s=320x240,format=rgba")
	got := m.rgbAt(m.render(tracks([]Clip{{Path: half, Len: 1, KeyColor: "#00ff00", KeySim: 0.1, KeyBlend: 0.05}}), "mp4"), 0.5, 0.5)
	for i, v := range [3]float64{100, 50, 25} {
		nearly(t, "цвет", got[i], v, 5)
	}
}

// Звук ролика длиной с картинку, когда клипы звучат вместе, а потом до конца тихо: иначе MXF терял последние кадры
func TestSoundToTheEnd(t *testing.T) {
	m := newMontFixture(t)
	a, img := m.color("a.mp4", "red", 320, 240, 25, 2, 440), m.png("i.png", "color=c=blue:s=320x240,format=rgb24")
	p := tracks([]Clip{{Path: a, Len: 1}, {Path: img, At: 1, Len: 0.6}}, []Clip{{Path: a, At: 0.2, Len: 1}})
	for _, f := range []string{"mov", "mxf", "mp4", "wav"} {
		out := m.render(p, f)
		s := m.pcm(out)
		if d := float64(len(s)) / 48000; math.Abs(d-1.6) > 0.03 {
			t.Errorf("%s: звук %.3f с, ждали 1.6", f, d)
		}
		if on, off := rms(s, 1.1, 1.19), rms(s, 1.25, 1.55); on < 0.02 || off > 0.001 {
			t.Errorf("%s: в конце звука %.4f, после него %.4f", f, on, off)
		}
		if f == "wav" {
			continue
		}
		raw, _ := exec.Command(m.ffm, "-v", "error", "-i", out, "-vf", "scale=1:1,format=gray", "-f", "rawvideo", "-").Output()
		if len(raw) != 40 {
			t.Errorf("%s: кадров %d, ждали 40", f, len(raw))
		}
	}
}

// Полупрозрачное над полупрозрачным без своей непрозрачности и эффектов, в том числе над переходом у края
func TestSoftOverSoft(t *testing.T) {
	m := newMontFixture(t)
	op := 0.02
	black, half := m.color("a.mp4", "black", 320, 240, 25, 2, 0), m.png("half.png", "color=c=0x3366cc@0.5:s=320x240,format=rgba")
	for _, k := range []string{"", "fade", "fadeblack", "slideleft"} {
		low := Clip{Path: black, Len: 1.6, Op: &op}
		if k != "" {
			low.TrIn = &Trans{Kind: k, Dur: 1}
		}
		got := m.rgbTime(m.render(tracks([]Clip{low}, []Clip{{Path: half, At: 0.4, Len: 1}}), "mp4"), 0.9)
		for i, v := range [3]float64{25, 51, 102} {
			nearly(t, "переход "+k, got[i], v, 5)
		}
	}
}

// Слой с размытием или тенью, который заходит за край кадра: у края он не тает, и тень от части за кадром видна
func TestFxPastEdge(t *testing.T) {
	m := newMontFixture(t)
	red := m.color("red.mp4", "red", 320, 240, 10, 1, 0)
	at := func(name string, c Clip, x, y float64, want [3]float64) {
		t.Helper()
		c.Path, c.Len = red, 1
		p := tracks([]Clip{c})
		p.W, p.H = 320, 240
		got := m.rgbAt(m.render(p, "mp4"), x, y)
		for i := range want {
			nearly(t, name, got[i], want[i], 14)
		}
	}
	full := [3]float64{254, 0, 0}
	at("размытие", Clip{X: -0.05, Y: 0.1, W: 0.6, H: 0.8, Blur: 0.05}, 0.01, 0.5, [3]float64{232, 0, 0}) // граница слоя в 16 точках за краем, σ 12
	at("размытие и поворот", Clip{X: -0.3, Y: 0.1, W: 0.8, H: 0.8, Rot: 10, Blur: 0.05}, 0.01, 0.5, full)
	at("размытие и ключи", Clip{X: -0.3, Y: 0.1, W: 0.8, H: 0.8, Blur: 0.05, Keys: &Keys{X: []Key{{S: 0, V: 0.1}, {S: 1, V: 0.1}}}}, 0.01, 0.5, full)
	// слой целиком выше кадра, а его тень внутри
	shade := Clip{X: 0.2, Y: -0.6, W: 0.6, H: 0.6, ShadowA: 1, ShadowC: "#0000ff", ShadowY: 0.3}
	at("тень", shade, 0.5, 0.15, [3]float64{0, 0, 254})
	shade.Keys = &Keys{X: []Key{{S: 0, V: 0.5}, {S: 1, V: 0.5}}}
	at("тень и ключи", shade, 0.5, 0.15, [3]float64{0, 0, 254})
}
