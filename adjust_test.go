package main

import (
	"context"
	"fmt"
	"math"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"testing"
	"time"
)

// adjFrames: кадры монтажа как их отдаёт граф, до кодека: по w·h·4 байта rgba на кадр
func (m *montFixture) adjFrames(p Project, f Format) (frames [][]byte, w int) {
	m.t.Helper()
	si, err := timelineInfo(context.Background(), m.ffm, p, f)
	if err != nil {
		m.t.Fatal(err)
	}
	graph := si.graph
	if si.audio { // звук тут не нужен, но выход графа должен куда-то идти
		graph += ";[a]anullsink"
	}
	args, clean, err := spillGraph(append(append([]string{"-nostdin", "-v", "error"}, si.inputs...),
		"-filter_complex", graph+";[v]format=rgba[z]", "-map", "[z]", "-f", "rawvideo", "-"))
	if err != nil {
		m.t.Fatal(err)
	}
	defer clean()
	cmd := exec.Command(m.ffm, args...)
	var msg strings.Builder
	cmd.Stderr = &msg
	out, err := cmd.Output()
	if err != nil {
		m.t.Fatalf("%v\n%s\n%s", err, msg.String(), si.graph)
	}
	size := si.w * si.h * 4
	for i := 0; i+size <= len(out); i += size {
		frames = append(frames, out[i:i+size])
	}
	return frames, si.w
}

func pxAt(frame []byte, w, x, y int) [4]float64 {
	i := (y*w + x) * 4
	return [4]float64{float64(frame[i]), float64(frame[i+1]), float64(frame[i+2]), float64(frame[i+3])}
}

func (m *montFixture) near(name string, got [4]float64, want [3]float64, delta float64) {
	m.t.Helper()
	for i := range want {
		if math.Abs(got[i]-want[i]) > delta {
			m.t.Errorf("%s: получилось %.0f, по расчёту %.1f", name, got, want)
			return
		}
	}
}

func mix3(a, b [3]float64, k float64) (v [3]float64) {
	for i := range v {
		v[i] = a[i] + (b[i]-a[i])*k
	}
	return v
}

func rgb3(p [4]float64) [3]float64 { return [3]float64{p[0], p[1], p[2]} }

func (m *montFixture) png(name, src string, more ...string) string {
	return m.make(name, append([]string{"-f", "lavfi", "-i", src, "-frames:v", "1"}, more...)...)
}

// Цвет, LUT, непрозрачность 50%, овал с мягким краем: точки сходятся с формулами. 8 и 10 бит, с прозрачностью и без, SD и HD.
func TestAdjColor(t *testing.T) {
	m := newMontFixture(t)
	t.Setenv("LOCALAPPDATA", t.TempDir())
	cube := filepath.Join(m.dir, "вид.cube")
	if err := os.WriteFile(cube, []byte(lutText(17, "", lutLook)), 0o644); err != nil {
		t.Fatal(err)
	}
	sd := m.color("sd.mp4", "0x806040", 320, 240, 10, 1, 0)
	hd := m.make("hd.mp4", "-f", "lavfi", "-i", "color=c=0x806040:s=1280x720:r=10:d=1", "-vf", "scale=out_color_matrix=bt709:out_range=tv,format=yuv420p",
		"-c:v", "libx264", "-preset", "ultrafast", "-colorspace", "bt709", "-color_primaries", "bt709", "-color_trc", "bt709")
	deep := m.make("deep.mov", "-f", "lavfi", "-i", "color=c=0x806040:s=320x240:r=10:d=1", "-c:v", "prores_ks", "-profile:v", "3", "-pix_fmt", "yuv422p10le")
	grade := Clip{ColBri: 0.2, ColCon: 0.2, ColSat: 0.4, ColTemp: 0.3}
	// 10 бит в два слоя идут в 4:4:4, один слой остаётся 4:2:2: перевод в RGB расходится на пару единиц. 8 бит сверяет до точки TestAdjOutside
	alike := func(a, b [4]float64) bool {
		for i := range a {
			if math.Abs(a[i]-b[i]) > 2 {
				return false
			}
		}
		return true
	}
	for _, s := range []struct{ name, path, format string }{
		{"SD", sd, "mp4"}, {"SD с прозрачностью", sd, "webm"}, {"HD", hd, "mp4"}, {"10 бит", deep, "prores422"}, {"10 бит с прозрачностью", deep, "prores4444"},
	} {
		if _, ok := formats[s.format]; !ok {
			t.Fatal("нет формата ", s.format)
		}
		// op заставляет монтаж хранить прозрачность там, где формат её умеет
		full := opv(1)
		if s.format == "webm" || s.format == "prores4444" {
			full = opv(0.999)
		}
		base := []Clip{{Path: s.path, Op: full}}
		plain, w := m.adjFrames(tracks(base), formats[s.format])
		h := len(plain[0]) / 4 / w
		orig := rgb3(pxAt(plain[5], w, w/2, h/2))
		run := func(c Clip) []byte {
			t.Helper()
			c.At, c.Len = 0.3, 0.4
			if c.Adj == nil {
				c.Adj = &Adj{}
			}
			frames, _ := m.adjFrames(tracks(base, []Clip{c}), formats[s.format])
			if len(frames) != len(plain) {
				t.Fatalf("%s: кадров %d вместо %d", s.name, len(frames), len(plain))
			}
			for n := range frames { // границы времени точно по кадрам
				same := alike(pxAt(frames[n], w, w/2, h/2), pxAt(plain[n], w, w/2, h/2))
				if in := n >= 3 && n < 7; in == same {
					t.Errorf("%s: кадр %d: в корректировке %v, а кадр прежний: %v", s.name, n, in, same)
				}
				if a, b := pxAt(frames[n], w, w/2, h/2)[3], pxAt(plain[n], w, w/2, h/2)[3]; a != b {
					t.Errorf("%s: кадр %d: прозрачность %v вместо %v", s.name, n, a, b)
				}
			}
			return frames[5]
		}
		want := gradeCalc(orig, grade)
		m.near(s.name+": цвет", pxAt(run(grade), w, w/2, h/2), want, 4)
		c := grade
		c.Op = opv(0.5)
		m.near(s.name+": 50%", pxAt(run(c), w, w/2, h/2), mix3(orig, want, 0.5), 4)
		v := lutLook(orig[0]/255, orig[1]/255, orig[2]/255)
		look := [3]float64{v[0] * 255, v[1] * 255, v[2] * 255}
		m.near(s.name+": LUT", pxAt(run(Clip{Lut: cube}), w, w/2, h/2), look, 4)

		// овал с мягким краем в правой нижней четверти и мимо центра
		c = grade
		c.X, c.Y, c.W, c.H = 0.25, 0.25, 0.75, 0.75
		c.Adj = &Adj{K: "ell", F: 0.5}
		got := run(c)
		for _, q := range [][2]float64{{0.5, 0.5}, {0.35, 0.5}, {0.2, 0.5}, {0.5, 0.1}, {0.05, 0.05}, {0.75, 0.75}} {
			x, y := int((c.X+c.W*q[0])*float64(w)), int((c.Y+c.H*q[1])*float64(h))
			bw, bh := c.W*float64(w), c.H*float64(h)
			a := adjAlpha(*c.Adj, q[0]*bw, q[1]*bh, bw, bh)
			m.near(s.name+": овал", pxAt(got, w, x, y), mix3(orig, want, a), 5)
		}
		if a, b := pxAt(got, w, w/8, h/8), pxAt(plain[5], w, w/8, h/8); !alike(a, b) {
			t.Errorf("%s: вне области %v, было %v", s.name, a, b)
		}
	}
}

// Размытие и пиксели: ступенька по формуле гауссианы (gblur приближает её, расходится до 7), у края кадра картинка не тает; блок равен среднему своих точек
func TestAdjSpread(t *testing.T) {
	m := newMontFixture(t)
	t.Setenv("LOCALAPPDATA", t.TempDir())
	step := m.png("step.png", "color=black:s=320x240", "-vf", "drawbox=x=160:y=0:w=160:h=240:c=white:t=fill")
	noise := m.png("noise.png", "testsrc2=s=320x240,hue=s=0.4")
	for _, ext := range []string{"mp4", "png"} { // без прозрачности и с ней
		f := formats[ext]
		if ext == "png" {
			f = Format{Kind: "anim", Ext: "png"}
		}
		under := Clip{Path: step, Len: 1, Op: opv(0.999)}
		frames, w := m.adjFrames(Project{FPS: 10, Tracks: tracks([]Clip{under}, []Clip{{Adj: &Adj{}, Blur: 0.05, Len: 1}}).Tracks}, f)
		const sigma = 0.05 * 240
		for _, x := range []int{0, 140, 150, 159, 170, 185, 319} {
			want := 255 * 0.5 * (1 + math.Erf((float64(x)+0.5-160)/sigma/math.Sqrt2))
			m.near(ext+": размытие", pxAt(frames[4], w, x, 0), [3]float64{want, want, want}, 8)
		}
		under.Path = noise
		src, _ := m.adjFrames(Project{FPS: 10, Tracks: tracks([]Clip{under}).Tracks}, f)
		frames, _ = m.adjFrames(Project{FPS: 10, Tracks: tracks([]Clip{under}, []Clip{{Adj: &Adj{Px: 0.1}, Len: 1}}).Tracks}, f)
		for _, b := range [][2]int{{0, 0}, {5, 4}, {12, 9}, {7, 2}} { // блок 24 точки
			var sum [3]float64
			for y := range 24 {
				for x := range 24 {
					p := pxAt(src[4], w, b[0]*24+x, b[1]*24+y)
					for i := range sum {
						sum[i] += p[i] / 576
					}
				}
			}
			for _, q := range [][2]int{{4, 4}, {12, 12}, {19, 19}} {
				m.near(ext+": пиксели", pxAt(frames[4], w, b[0]*24+q[0], b[1]*24+q[1]), sum, 6)
			}
		}
	}
}

// Прозрачный фон: цвет альфу не меняет ни в одной точке, а размытие размывает и её; полупрозрачная ровная остаётся ровной
func TestAdjAlpha(t *testing.T) {
	m := newMontFixture(t)
	t.Setenv("LOCALAPPDATA", t.TempDir())
	f := formats["webm"]
	box := Clip{Path: m.color("red.mp4", "red", 320, 240, 10, 1, 0), X: 0.25, Y: 0.25, W: 0.5, H: 0.5, Op: opv(0.5)}
	plain, w := m.adjFrames(tracks([]Clip{box}), f)
	got, _ := m.adjFrames(tracks([]Clip{box}, []Clip{{Adj: &Adj{K: "ell", F: 0.4}, ColBri: 0.5, Op: opv(0.6), Len: 1}}), f)
	for i := 3; i < len(got[5]); i += 4 {
		if got[5][i] != plain[5][i] {
			t.Fatalf("прозрачность в точке %d: %d, было %d", i/4, got[5][i], plain[5][i])
		}
	}
	got, _ = m.adjFrames(tracks([]Clip{box}, []Clip{{At: 0.3, Adj: &Adj{}, Blur: 0.05, Op: opv(0.5), Len: 0.4}}), f)
	mid, edge := pxAt(got[5], w, 160, 120), pxAt(got[5], w, 80, 120)
	if math.Abs(mid[3]-pxAt(plain[5], w, 160, 120)[3]) > 2 {
		t.Errorf("середина: прозрачность %v", mid)
	}
	// на краю слоя размытая альфа вдвое меньше; половина от неё и половина от прежней
	if math.Abs(edge[3]-96) > 6 {
		t.Errorf("край: прозрачность %v, должно быть около 96", edge)
	}
	// снаружи у края остаётся только половина размытого, и цвет там тот же красный, а не тёмный
	out := pxAt(got[5], w, 76, 120)
	if out[3] < 10 || out[0] < 235 || out[1] > 20 {
		t.Errorf("ореол снаружи: %v", out)
	}
	for _, n := range []int{0, 2, 7, 9} {
		if string(got[n]) != string(plain[n]) {
			t.Errorf("кадр %d вне времени корректировки изменился", n)
		}
	}
}

// Вне времени корректировки каждая точка прежняя, в том числе на пёстрой картинке 4:2:0
func TestAdjOutside(t *testing.T) {
	m := newMontFixture(t)
	t.Setenv("LOCALAPPDATA", t.TempDir())
	src := m.make("src.mp4", "-f", "lavfi", "-i", "testsrc2=s=320x240:r=29.97:d=2", "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p")
	plain, _ := m.adjFrames(tracks([]Clip{{Path: src}}), formats["mp4"])
	got, _ := m.adjFrames(tracks([]Clip{{Path: src}}, []Clip{{At: 0.5, Len: 1, Adj: &Adj{}, ColSat: -1, Blur: 0.01, FadeIn: 0.2}}), formats["mp4"])
	// корректировка длиннее ролика его не удлиняет
	long, _ := m.adjFrames(tracks([]Clip{{Path: src}}, []Clip{{At: 1, Len: 9, Adj: &Adj{Px: 0.1}}}), formats["mp4"])
	if len(got) != len(plain) || len(long) != len(plain) {
		t.Fatalf("кадров %d и %d вместо %d", len(got), len(long), len(plain))
	}
	for n := range plain {
		in := n >= 15 && n < 45
		// в нулевом кадре плавности корректировки ещё не видно
		if same := string(got[n]) == string(plain[n]); same == in && n != 15 {
			t.Errorf("кадр %d: внутри %v, прежний %v", n, in, same)
		}
		if same := string(long[n]) == string(plain[n]); same != (n < 30) {
			t.Errorf("кадр %d до длинной корректировки: прежний %v", n, same)
		}
	}
	// пустая и невидимая корректировки в граф не попадают
	for _, c := range []Clip{{Adj: &Adj{}}, {Adj: &Adj{Px: 0.1}, Op: opv(0)}} {
		c.Len = 1
		a, err := timelineInfo(context.Background(), m.ffm, tracks([]Clip{{Path: src}}, []Clip{c}), formats["mp4"])
		b, err2 := timelineInfo(context.Background(), m.ffm, tracks([]Clip{{Path: src}}), formats["mp4"])
		if err != nil || err2 != nil || a.graph != b.graph {
			t.Errorf("пустая корректировка изменила граф: %v %v\n%s", err, err2, a.graph)
		}
	}
	if _, err := timelineInfo(context.Background(), m.ffm, tracks([]Clip{{Adj: &Adj{Px: 0.1}, Len: 1}}), formats["mp4"]); err == nil {
		t.Error("монтаж из одной корректировки должен быть пустым")
	}
}

// Ключи: рамка едет, цвет и размытие меняются по своему времени, хотя корректировка стоит не в начале. С метками вывода то же самое.
func TestAdjKeys(t *testing.T) {
	m := newMontFixture(t)
	t.Setenv("LOCALAPPDATA", t.TempDir())
	src := m.color("src.mp4", "0x404040", 320, 240, 30, 4, 0)
	step := m.png("step.png", "color=black:s=320x240", "-vf", "drawbox=x=160:y=0:w=160:h=240:c=white:t=fill")
	ramp := []Key{{S: 0, V: 0}, {S: 2, V: 0.8}}
	move := Clip{At: 1, Len: 2, Adj: &Adj{}, ColBri: 0.8, W: 0.2, H: 1, X: 0, Y: 0, Keys: &Keys{X: []Key{{S: 0, V: 0.1}, {S: 2, V: 0.9}}}}
	grade := Clip{At: 1, Len: 2, Adj: &Adj{}, Keys: &Keys{GB: ramp}}
	blur := Clip{At: 1, Len: 2, Adj: &Adj{}, Keys: &Keys{B: []Key{{S: 0, V: 0}, {S: 2, V: 0.1}}}}
	for _, r := range []struct {
		name    string
		in, out float64
	}{{"целиком", 0, 0}, {"с метками", 1.5, 2.5}} {
		frames := func(under Clip, c Clip) ([][]byte, int) {
			p := tracks([]Clip{under}, []Clip{c})
			p.In, p.Out, p.FPS = r.in, r.out, 30
			return m.adjFrames(p, formats["mp4"])
		}
		skip := int(r.in * 30)
		fr, w := frames(Clip{Path: src}, move)
		gr, _ := frames(Clip{Path: src}, grade)
		bl, _ := frames(Clip{Path: step, Len: 4}, blur)
		for _, n := range []int{46, 60, 74} {
			at := float64(n-30) / 30
			// середина полосы шириной 64
			mid, sum := 0.0, 0.0
			for x := range w {
				if pxAt(fr[n-skip], w, x, 120)[0] > 100 {
					mid += float64(x) + 0.5
					sum++
				}
			}
			if want := (0.1 + 0.4*at) * 320; math.Abs(mid/sum-want) > 1.5 || math.Abs(sum-64) > 2 {
				t.Errorf("%s: кадр %d: полоса в %.1f шириной %.0f, по ключам в %.1f", r.name, n, mid/sum, sum, want)
			}
			want := gradeCalc([3]float64{64, 64, 64}, Clip{ColBri: 0.4 * at})
			m.near(r.name+": ключ яркости", pxAt(gr[n-skip], w, 160, 120), want, 5)
			v := 255 * 0.5 * (1 + math.Erf(10.5/(0.05*at*240)/math.Sqrt2))
			m.near(r.name+": ключ размытия", pxAt(bl[n-skip], w, 170, 120), [3]float64{v, v, v}, 8)
		}
	}
	// плавность: на середине появления эффект вполовину, и метка начала посреди плавности её не сбивает
	fade := Clip{At: 1, Len: 2, Adj: &Adj{}, ColBri: 0.8, FadeIn: 1}
	p := tracks([]Clip{{Path: src}}, []Clip{fade})
	all, w := m.adjFrames(p, formats["mp4"])
	p.In = 1.2
	cut, _ := m.adjFrames(p, formats["mp4"])
	full := gradeCalc([3]float64{64, 64, 64}, Clip{ColBri: 0.8})
	m.near("плавность", pxAt(all[45], w, 160, 120), mix3([3]float64{64, 64, 64}, full, 0.5), 5)
	m.near("плавность с меткой", pxAt(cut[45-36], w, 160, 120), mix3([3]float64{64, 64, 64}, full, 0.5), 5)
}

// Порядок слоёв: корректировка меняет то, что ниже, и не трогает то, что выше. Соседи по дорожке, режимы, поворот и снимок кадра.
func TestAdjPlace(t *testing.T) {
	m := newMontFixture(t)
	t.Setenv("LOCALAPPDATA", t.TempDir())
	gray := m.color("gray.mp4", "0x606060", 320, 240, 10, 1, 0)
	bw := Clip{Adj: &Adj{}, ColBri: 0.6, Len: 1}
	want := gradeCalc([3]float64{96, 96, 96}, Clip{ColBri: 0.6})
	top := Clip{Path: gray, X: 0, Y: 0, W: 0.5, H: 1}
	for _, ext := range []string{"mp4", "webm", "gif"} {
		fr, w := m.adjFrames(tracks([]Clip{{Path: gray}}, []Clip{bw}, []Clip{top}), formats[ext])
		m.near(ext+": выше корректировки", pxAt(fr[5], w, 80, 120), [3]float64{96, 96, 96}, 4)
		m.near(ext+": ниже корректировки", pxAt(fr[5], w, 240, 120), want, 4)
	}
	// корректировка на дорожке сразу после клипа с переходом: переход соседа не тянется в неё
	near := bw
	near.At, near.Len = 0.5, 0.5
	fr, w := m.adjFrames(tracks([]Clip{{Path: gray}}, []Clip{{Path: gray, Len: 0.5}, near}), formats["mp4"])
	m.near("сосед по дорожке", pxAt(fr[2], w, 160, 120), [3]float64{96, 96, 96}, 4)
	m.near("после соседа", pxAt(fr[7], w, 160, 120), want, 4)
	// ниже слой с режимом, выше тоже
	mul := Clip{Path: gray, Blend: "multiply"}
	fr, w = m.adjFrames(tracks([]Clip{{Path: gray}}, []Clip{mul}, []Clip{bw}, []Clip{mul}), formats["mp4"])
	low := 96.0 * 96 / 255
	v := gradeCalc([3]float64{low, low, low}, Clip{ColBri: 0.6})[0] * 96 / 255
	m.near("режимы", pxAt(fr[5], w, 160, 120), [3]float64{v, v, v}, 5)
	// самая нижняя дорожка: менять нечего, кроме чёрного фона
	fr, w = m.adjFrames(tracks([]Clip{bw}, []Clip{top}), formats["mp4"])
	m.near("корректировка внизу", pxAt(fr[5], w, 80, 120), [3]float64{96, 96, 96}, 4)
	// полупрозрачный слой на пустоте в формат без прозрачности: на чёрном, как видит зритель
	logo := m.png("logo.png", "color=white@0.5:s=320x240,format=rgba")
	fr, w = m.adjFrames(tracks([]Clip{{Path: logo, Len: 1}}, []Clip{{Adj: &Adj{Px: 0.05}, Len: 1}}), formats["mp4"])
	m.near("прозрачное на чёрном", pxAt(fr[5], w, 160, 120), [3]float64{128, 128, 128}, 4)
	// повёрнутая рамка: середина внутри, прежний угол снаружи
	rot := bw
	rot.X, rot.Y, rot.W, rot.H, rot.Rot = 0.25, 0.4, 0.5, 0.2, 90
	fr, w = m.adjFrames(tracks([]Clip{{Path: gray}}, []Clip{rot}), formats["mp4"])
	m.near("поворот: сверху", pxAt(fr[5], w, 160, 60), want, 4)
	m.near("поворот: сбоку", pxAt(fr[5], w, 100, 120), [3]float64{96, 96, 96}, 4)
	// снимок кадра
	shot, err := saveMontFrame(m.ffm, tracks([]Clip{{Path: gray}}, []Clip{bw}), 0.5)
	if err != nil {
		t.Fatal(err)
	}
	same, err := saveMontFrame(m.ffm, tracks([]Clip{{Path: gray, ColBri: 0.6}}), 0.5)
	if err != nil {
		t.Fatal(err)
	}
	if a, b := m.rgbOf(shot), m.rgbOf(same); a != b {
		t.Errorf("снимок %v, а с коррекцией самого клипа %v", a, b)
	}
}

// Чужие значения из файла проекта: пределы и лишние поля
func TestAdjFit(t *testing.T) {
	a := &Adj{K: "x;drop", F: 7, Px: -1}
	p := tracks([]Clip{{Path: "b.mp4"}}, []Clip{{Path: "x", Adj: a, Speed: 3, Reverse: true, Blend: "screen", KeyColor: "#00ff00", TrIn: &Trans{Kind: "fade", Dur: 1}}})
	p.fit()
	c := p.Tracks[1].Clips[0]
	if *c.Adj != (Adj{K: "rect", F: 1}) || c.Path != "" || c.Speed != 1 || c.Reverse || c.Blend != "" || c.KeyColor != "" || c.TrIn != nil || c.W != 1 || c.H != 1 {
		t.Errorf("%+v %+v", c, *c.Adj)
	}
	if a.F != 7 {
		t.Error("fit поменял чужой Adj")
	}
	p.Tracks[0], p.Tracks[1] = p.Tracks[1], p.Tracks[0]
	if p.lead() != "b.mp4" || len(p.paths()) != 1 {
		t.Errorf("lead %q, paths %v", p.lead(), p.paths())
	}
}

var maxrssRe = regexp.MustCompile(`maxrss=(\d+)`)

// adjCost: пик памяти ffmpeg в мегабайтах и время сборки
func (m *montFixture) adjCost(p Project, ext string) (mb int, took time.Duration) {
	m.t.Helper()
	f := formats[ext]
	si, err := timelineInfo(context.Background(), m.ffm, p, f)
	if err != nil {
		m.t.Fatal(err)
	}
	dst := filepath.Join(m.dir, "cost."+f.Ext)
	args, clean, err := spillGraph(buildArgs(f, StartReq{CRF: 23, Preset: "ultrafast", Overwrite: true}, "", dst, si, false, nil))
	if err != nil {
		m.t.Fatal(err)
	}
	defer clean()
	if i := slices.Index(args, "-loglevel"); i >= 0 {
		args[i+1] = "info" // иначе -benchmark молчит
	}
	start := time.Now()
	out, err := exec.Command(m.ffm, append([]string{"-benchmark"}, args...)...).CombinedOutput()
	took = time.Since(start)
	r := maxrssRe.FindSubmatch(out)
	if err != nil || r == nil {
		m.t.Fatalf("%v\n%s", err, out)
	}
	mb, _ = strconv.Atoi(string(r[1]))
	return mb / 1024, took
}

// Поздняя корректировка занимает столько же памяти, сколько ранняя: ветки не копят кадры до её начала
func TestAdjMemory(t *testing.T) {
	m := newMontFixture(t)
	t.Setenv("LOCALAPPDATA", t.TempDir())
	src := m.make("src.mp4", "-f", "lavfi", "-i", "testsrc=s=1280x720:r=30:d=16", "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p")
	run := func(at float64) int {
		mb, _ := m.adjCost(tracks([]Clip{{Path: src}}, []Clip{{At: at, Len: 1, Adj: &Adj{K: "ell", F: 0.3}, ColSat: -1, Blur: 0.02}}), "mp4")
		return mb
	}
	early, late := run(0.5), run(14.5) // кадр 1,4 МБ: накопленные 14 с дали бы около 600 МБ
	if late > early+150 {
		t.Errorf("память: ранняя %d МБ, поздняя %d МБ", early, late)
	}
}

// Корректировка доходит до файла в форматах с прозрачностью и без
func TestAdjFormats(t *testing.T) {
	m := newMontFixture(t)
	t.Setenv("LOCALAPPDATA", t.TempDir())
	gray := m.color("gray.mp4", "0x606060", 320, 240, 10, 1, 0)
	want := gradeCalc([3]float64{96, 96, 96}, Clip{ColBri: 0.6})[0]
	for _, ext := range []string{"mp4", "webm", "gif", "prores4444"} {
		out := m.render(tracks([]Clip{{Path: gray, Op: opv(0.999)}}, []Clip{{At: 0.3, Len: 0.4, Adj: &Adj{}, ColBri: 0.6, Blur: 0.01}}), ext)
		if a, b := m.lumaAt(out, 0.1, 0.5, 0.5), m.lumaAt(out, 0.5, 0.5, 0.5); math.Abs(float64(a)-96) > 6 || math.Abs(float64(b)-want) > 6 {
			t.Errorf("%s: яркость %d и %d, должно быть 96 и %.0f", ext, a, b, want)
		}
	}
}

// Корректировки одной дорожки идут одной веткой: у каждой свой эффект, область и время, соседние стоят вплотную
func TestAdjRow(t *testing.T) {
	m := newMontFixture(t)
	t.Setenv("LOCALAPPDATA", t.TempDir())
	cube := filepath.Join(m.dir, "вид.cube")
	if err := os.WriteFile(cube, []byte(lutText(17, "", lutLook)), 0o644); err != nil {
		t.Fatal(err)
	}
	src := m.color("src.mp4", "0x806040", 320, 240, 10, 2, 0)
	ramp := &Keys{GB: []Key{{S: 0, V: 0}, {S: 0.4, V: 0.8}}}
	row := []Clip{
		{At: 0.2, Len: 0.3, Adj: &Adj{}, ColBri: 0.5, W: 0.5, H: 1},
		{At: 0.5, Len: 0.3, Adj: &Adj{}, Lut: cube, X: 0.5, W: 0.5, H: 1},
		{At: 1, Len: 0.4, Adj: &Adj{}, Keys: ramp},
		{At: 1.6, Len: 0.4, Adj: &Adj{}},
	}
	row[3].ColSat, row[3].Op, row[3].Blur = -1, opv(0.5), 0.02
	for _, ext := range []string{"mp4", "webm"} {
		base := []Clip{{Path: src, Op: opv(0.999)}}
		plain, w := m.adjFrames(tracks(base), formats[ext])
		p := tracks(base, row)
		all, _ := m.adjFrames(p, formats[ext])
		p.In = 0.6 // первый клип целиком до метки, второй начат
		cut, _ := m.adjFrames(p, formats[ext])
		orig := rgb3(pxAt(plain[0], w, 80, 120))
		v := lutLook(orig[0]/255, orig[1]/255, orig[2]/255)
		look := [3]float64{v[0] * 255, v[1] * 255, v[2] * 255}
		for n := range plain {
			if n == 11 || n == 13 { // ключи цвета обновляются раз в два кадра (tlGradeChain)
				continue
			}
			left, right := orig, orig
			switch {
			case n >= 2 && n < 5:
				left = gradeCalc(orig, Clip{ColBri: 0.5})
			case n >= 5 && n < 8:
				right = look
			case n >= 10 && n < 14:
				left = gradeCalc(orig, Clip{ColBri: 0.2 * float64(n-10)})
				right = left
			case n >= 16:
				left = mix3(orig, gradeCalc(orig, Clip{ColSat: -1}), 0.5)
				right = left
			}
			frames := map[string][]byte{"": all[n]}
			if n >= 6 {
				frames[" с меткой"] = cut[n-6]
			}
			for what, f := range frames {
				if what != "" && n >= 10 && n < 14 {
					what += ", ключи"
				}
				m.near(fmt.Sprintf("%s%s: кадр %d слева", ext, what, n), pxAt(f, w, 80, 120), left, 5)
				m.near(fmt.Sprintf("%s%s: кадр %d справа", ext, what, n), pxAt(f, w, 240, 120), right, 5)
			}
		}
	}
}

// Выключенная корректировка в граф не идёт, каким бы ни был эффект
func TestAdjOff(t *testing.T) {
	c := Clip{Adj: &Adj{K: "rect", Px: .1}, Blur: .02}
	if c.adjIdle(720) {
		t.Fatal("включённая считается пустой")
	}
	c.Adj.Off = true
	if !c.adjIdle(720) {
		t.Fatal("выключенная идёт в граф")
	}
	c.fitAdj()
	if !c.Adj.Off {
		t.Fatal("fit потерял «выключена»")
	}
}
