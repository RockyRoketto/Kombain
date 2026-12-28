package main

import (
	"context"
	"fmt"
	"image/png"
	"math"
	"os"
	"os/exec"
	"slices"
	"strings"
	"testing"
	"time"
)

func inComp(id int, rows ...[]Clip) Comp { return Comp{ID: id, Tracks: tracks(rows...).Tracks} }

func withComps(p Project, comps ...Comp) Project {
	p.Comps = comps
	return p
}

// worst: самая большая разница точек по кадрам и средняя. Прозрачность тоже сравнивается.
func (m *montFixture) worst(name string, a, b [][]byte, top, mean float64) {
	m.t.Helper()
	if len(a) != len(b) || len(a) == 0 {
		m.t.Errorf("%s: кадров %d и %d", name, len(a), len(b))
		return
	}
	for n := range a {
		if len(a[n]) != len(b[n]) {
			m.t.Fatalf("%s: разный размер кадра", name)
		}
		big, sum := 0.0, 0.0
		for i := range a[n] {
			d := math.Abs(float64(a[n][i]) - float64(b[n][i]))
			big, sum = max(big, d), sum+d
		}
		if avg := sum / float64(len(a[n])); big > top || avg > mean {
			m.t.Errorf("%s: кадр %d расходится до %.0f, в среднем на %.3f", name, n, big, avg)
			return
		}
	}
}

func (m *montFixture) same(name string, flat, packed Project, f Format, top, mean float64) {
	m.t.Helper()
	a, _ := m.adjFrames(flat, f)
	b, _ := m.adjFrames(packed, f)
	m.worst(name, a, b, top, mean)
}

// sound: звук монтажа до кодека, 48 кГц моно
func (m *montFixture) sound(p Project) []float64 {
	m.t.Helper()
	return m.pcm(m.render(p, "wav"))
}

func (m *montFixture) movie(name, src string, dur float64, tone int, more ...string) string {
	return m.make(name, append(append([]string{"-f", "lavfi", "-i", fmt.Sprintf("%s:d=%g", src, dur), "-f", "lavfi", "-i", fmt.Sprintf("sine=f=%d:d=%g", tone, dur)}, more...),
		"-c:a", "pcm_s16le")...)
}

var compX264 = []string{"-c:v", "libx264", "-preset", "ultrafast", "-crf", "12", "-pix_fmt", "yuv420p"}
var compHD = append([]string{"-vf", "scale=out_color_matrix=bt709:out_range=tv,format=yuv420p", "-colorspace", "bt709", "-color_primaries", "bt709", "-color_trc", "bt709"}, compX264...)

// Композиция без эффектов даёт тот же ролик, что её клипы прямо на дорожках: SD, HD, 10 бит, с прозрачностью и без, картинка и звук
func TestCompSame(t *testing.T) {
	m := newMontFixture(t)
	sd := m.movie("sd.mov", "testsrc2=s=320x240:r=10", 2, 440, compX264...)
	hd := m.movie("hd.mov", "testsrc2=s=1280x720:r=10", 2, 440, compHD...)
	deep := m.movie("deep.mov", "testsrc2=s=320x240:r=10", 2, 440, "-c:v", "prores_ks", "-profile:v", "3", "-pix_fmt", "yuv422p10le")
	over := m.movie("over.mov", "color=c=0x3060c0:s=160x120:r=10", 2, 660, compX264...)
	overHD := m.movie("overhd.mov", "color=c=0x3060c0:s=160x120:r=10", 2, 660, compHD...) // слой SD на HD сам по себе портит цвет фона переводом туда и обратно
	title := m.png("title.png", "color=c=red@0.5:s=160x120,format=rgba")
	for _, s := range []struct{ name, path, format string }{{"SD", sd, "mp4"}, {"SD webm", sd, "webm"}, {"HD", hd, "mp4"}, {"HD webm", hd, "webm"}, {"10 бит", deep, "prores422"}, {"10 бит с прозрачностью", deep, "prores4444"}} {
		base := []Clip{{Path: s.path, Len: 1.5}}
		second := over
		if s.path == hd {
			second = overHD
		}
		top := []Clip{{Path: second, At: 0.3, Len: 0.8, X: 0.25, Y: 0.25, W: 0.5, H: 0.5, Vol: opv(0.5)}}
		mark := []Clip{{Path: title, At: 0.5, Len: 0.5, X: 0.5, Y: 0.5, W: 0.25, H: 0.25}}
		f := formats[s.format]
		// всё внутри
		m.same(s.name+", всё внутри", tracks(base, top, mark), withComps(tracks([]Clip{{Comp: 1, Len: 1.5}}), inComp(1, base, top, mark)), f, 3, 0.6)
		// верхние слои внутри, фон снаружи; внутри есть пустоты
		m.same(s.name+", слой поверх", tracks(base, top, mark),
			withComps(Project{Tracks: tracks(base, []Clip{{Comp: 1, Len: 1.5}}).Tracks}, Comp{ID: 1, W: m.info(s.path).w, H: m.info(s.path).h, Tracks: tracks(top, mark).Tracks}), f, 3, 0.6)
	}
	base, top := []Clip{{Path: sd, Len: 1.5}}, []Clip{{Path: over, At: 0.3, Len: 0.8, Vol: opv(0.5)}}
	a := m.sound(tracks(base, top))
	b := m.sound(withComps(tracks([]Clip{{Comp: 1, Len: 1.5, Part: "v"}}, []Clip{{Comp: 1, Len: 1.5, Part: "a"}}), inComp(1, base, top)))
	nearly(t, "длина звука", float64(len(b)), float64(len(a)), 1)
	for i := range min(len(a), len(b)) {
		if math.Abs(a[i]-b[i]) > 0.001 {
			t.Fatalf("звук расходится на отсчёте %d: %v и %v", i, a[i], b[i])
		}
	}
	// лимитер снаружи: два громких звука внутри одной композиции
	loud := []Clip{{Path: sd, Len: 1, Vol: opv(2)}}
	pair := withComps(tracks([]Clip{{Comp: 1, Len: 1}}), inComp(1, loud, []Clip{{Path: sd, Len: 1, Part: "a", Vol: opv(2)}}))
	si, err := timelineInfo(context.Background(), m.ffm, pair, formats["mp4"])
	if err != nil || strings.Count(si.graph, "alimiter") != 1 {
		t.Errorf("лимитеров в графе: %d, %v", strings.Count(si.graph, "alimiter"), err)
	}
}

// Матрица цвета: размер композиции и монтажа по разные стороны от 720 строк, цвет не переводится дважды
func TestCompMatrix(t *testing.T) {
	m := newMontFixture(t)
	sd := m.movie("sd.mov", "color=c=0xe03020:s=320x240:r=10", 1, 440, compX264...)
	hd := m.movie("hd.mov", "color=c=0xe03020:s=1280x720:r=10", 1, 440, compHD...)
	for _, src := range []string{sd, hd} {
		for _, in := range [][2]int{{320, 240}, {960, 720}} {
			for _, out := range [][2]int{{320, 240}, {960, 720}} {
				for _, gap := range []float64{0, 0.3} { // с пустотой перед клипом
					p := withComps(Project{W: out[0], H: out[1], Tracks: tracks([]Clip{{Comp: 1, Len: 1}}).Tracks}, Comp{ID: 1, W: in[0], H: in[1], Tracks: tracks([]Clip{{Path: src, At: gap, Len: 0.6}}).Tracks})
					frames, w := m.adjFrames(p, formats["mp4"])
					plain, _ := m.adjFrames(Project{W: out[0], H: out[1], Tracks: tracks([]Clip{{Path: src}}).Tracks}, formats["mp4"])
					name := fmt.Sprintf("%dp в композиции %d в монтаже %d, пустота %v", m.info(src).h, in[1], out[1], gap)
					m.near(name, pxAt(frames[5], w, w/2, out[1]/2), rgb3(pxAt(plain[5], w, w/2, out[1]/2)), 5)
					m.near(name+", цвет", pxAt(frames[5], w, w/2, out[1]/2), [3]float64{0xe0, 0x30, 0x20}, 8) // лишний перевод матрицы дал бы больше 15
				}
			}
		}
	}
}

// Непрозрачность, рамка, поворот, размытие и удаление фона действуют на композицию как на одну картинку
func TestCompGroup(t *testing.T) {
	m := newMontFixture(t)
	gray, white := m.color("gray.mp4", "0x808080", 320, 240, 10, 1, 0), m.color("white.mp4", "white", 320, 240, 10, 1, 0)
	red, blue := m.color("red.mp4", "0xe02020", 320, 240, 10, 1, 0), m.color("blue.mp4", "0x2020e0", 320, 240, 10, 1, 0)
	half := Clip{Path: blue, X: 0.25, Y: 0.25, W: 0.5, H: 0.5}
	at := func(c Clip, inside Comp, back string) []byte {
		t.Helper()
		c.Comp, c.Len = 1, 1
		frames, _ := m.adjFrames(withComps(tracks([]Clip{{Path: back}}, []Clip{c}), inside), formats["mp4"])
		return frames[5]
	}
	both := inComp(1, []Clip{{Path: red}}, []Clip{half})
	f := at(Clip{Op: opv(0.5)}, both, gray)
	m.near("середина: синий пополам с серым, красного нет", pxAt(f, 320, 160, 120), [3]float64{0x50, 0x50, 0xb0}, 3)
	m.near("край: красный пополам с серым", pxAt(f, 320, 20, 20), [3]float64{0xb0, 0x50, 0x50}, 3)

	f = at(Clip{X: 0.5, Y: 0.5, W: 0.5, H: 0.5}, both, gray)
	m.near("рамка: фон", pxAt(f, 320, 80, 60), [3]float64{0x80, 0x80, 0x80}, 2)
	m.near("рамка: красный", pxAt(f, 320, 170, 130), [3]float64{0xe0, 0x20, 0x20}, 3)
	m.near("рамка: синий", pxAt(f, 320, 240, 180), [3]float64{0x20, 0x20, 0xe0}, 5)

	// белое на белом: у прозрачного края не должно быть тёмной каймы
	spot := Comp{ID: 1, W: 320, H: 240, Tracks: tracks([]Clip{{Path: white, X: 0.3, Y: 0.3, W: 0.4, H: 0.4}}).Tracks}
	for name, c := range map[string]Clip{"уменьшена": {X: 0.1, Y: 0.1, W: 0.7, H: 0.7}, "повёрнута": {X: 0, Y: 0, W: 1, H: 1, Rot: 20}, "размыта": {Blur: 0.03},
		"ключи": {X: 0, Y: 0, W: 1, H: 1, Keys: &Keys{R: []Key{{S: 0, V: 0}, {S: 1, V: 90}}}}} {
		f, dark := at(c, spot, white), 255.0
		for i := 0; i < len(f); i += 4 {
			dark = min(dark, float64(f[i+1]))
		}
		if dark < 245 {
			t.Errorf("%s: кайма темнее белого: %v", name, dark)
		}
	}

	// удаление красного: прозрачное вокруг остаётся прозрачным
	part := Comp{ID: 1, W: 320, H: 240, Tracks: tracks([]Clip{{Path: red, X: 0.25, Y: 0.25, W: 0.5, H: 0.5}}, []Clip{{Path: blue, X: 0.4, Y: 0.4, W: 0.2, H: 0.2}}).Tracks}
	f = at(Clip{KeyColor: "#e02020", KeySim: 0.2}, part, gray)
	m.near("вырезано: пустое место", pxAt(f, 320, 20, 20), [3]float64{0x80, 0x80, 0x80}, 2)
	m.near("вырезано: красное", pxAt(f, 320, 100, 80), [3]float64{0x80, 0x80, 0x80}, 2)
	m.near("вырезано: синее", pxAt(f, 320, 160, 120), [3]float64{0x20, 0x20, 0xe0}, 5)
}

// compRamp: у одного файла яркость растёт с номером кадра, у другого ещё и меняется по кадру: видно, какой кадр показан
func compRamp(m *montFixture) (ramp, other string) {
	ramp = m.movie("ramp.mov", "color=black:s=160x120:r=10", 3, 440, "-vf", "geq=lum='20+7*N':cb=128:cr=128", "-c:v", "libx264", "-preset", "ultrafast", "-qp", "0", "-pix_fmt", "yuv420p")
	// цвет гладкий: xfade считает в 4:4:4, и на резких границах цвета сверялся бы перевод туда и обратно, а не время
	other = m.movie("other.mov", "color=black:s=160x120:r=10", 3, 660, "-vf", "format=yuv444p,geq=lum='60+X/2+4*N':cb='100+Y/4':cr='150-X/8+N'", "-c:v", "libx264", "-preset", "ultrafast", "-qp", "4", "-pix_fmt", "yuv420p")
	return ramp, other
}

func compPack(c Clip, comps ...Comp) Project {
	c.Comp = 1
	return withComps(tracks([]Clip{c}), comps...)
}

// Время: обрезка, скорость, вложенность, несколько вставок, метки вывода, хвост длиннее композиции
func TestCompTime(t *testing.T) {
	m := newMontFixture(t)
	t.Setenv("LOCALAPPDATA", t.TempDir())
	ramp, other := compRamp(m)
	mp4, pack, one := formats["mp4"], compPack, inComp(1, []Clip{{Path: ramp}})

	m.same("кусок", tracks([]Clip{{Path: ramp, From: 0.7, Len: 1.2}}), pack(Clip{From: 0.7, Len: 1.2}, one), mp4, 2, 0.5)
	m.same("вдвое быстрее", tracks([]Clip{{Path: ramp, From: 0.4, Len: 2, Speed: 2}}), pack(Clip{From: 0.4, Len: 2, Speed: 2}, one), mp4, 2, 0.5)
	m.same("вдвое медленнее", tracks([]Clip{{Path: ramp, From: 0.4, Len: 1, Speed: 0.5}}), pack(Clip{From: 0.4, Len: 1, Speed: 0.5}, one), mp4, 2, 0.5)

	three := []Comp{inComp(1, []Clip{{Comp: 2, At: 0.2, From: 0.1, Len: 2}}), inComp(2, []Clip{{Comp: 3, From: 0.2, Len: 2.5}}), inComp(3, []Clip{{Path: ramp, From: 0.1}})}
	m.same("три уровня", tracks([]Clip{{Path: ramp, From: 0.6, Len: 1}}), pack(Clip{From: 0.4, Len: 1}, three...), mp4, 2, 0.5)

	flat := tracks([]Clip{{Path: ramp, Len: 1}, {Path: ramp, At: 1.5, From: 1, Len: 1}}, []Clip{{Path: ramp, At: 0.5, From: 0.3, Len: 1.5, W: 0.5, H: 0.5}})
	twice := withComps(tracks([]Clip{{Comp: 1, Len: 1}, {Comp: 1, At: 1.5, From: 1, Len: 1}}, []Clip{{Comp: 1, At: 0.5, From: 0.3, Len: 1.5, W: 0.5, H: 0.5}}), one)
	m.same("три вставки", flat, twice, mp4, 3, 0.5)
	flat.In, flat.Out, twice.In, twice.Out = 0.7, 1.8, 0.7, 1.8
	m.same("метки вывода", flat, twice, mp4, 3, 0.5)

	// клип длиннее композиции: хвост пустой, кусок целиком за концом тоже
	frames, w := m.adjFrames(withComps(tracks([]Clip{{Path: other, Len: 2}}, []Clip{{Comp: 1, Len: 2}}), inComp(1, []Clip{{Path: ramp, Len: 0.5}})), mp4)
	plain, _ := m.adjFrames(tracks([]Clip{{Path: other, Len: 2}}), mp4)
	m.worst("хвост", plain[5:], frames[5:], 2, 0.6)
	if a := pxAt(frames[4], w, 80, 60); a[0] != a[1] {
		t.Errorf("композиции не видно: %v", a)
	}
	frames, _ = m.adjFrames(withComps(tracks([]Clip{{Path: other, Len: 1}}, []Clip{{Comp: 1, From: 2, Len: 1}}), inComp(1, []Clip{{Path: ramp, Len: 0.5}})), mp4)
	m.worst("за концом", plain[:10], frames, 2, 0.6)
	s := m.sound(pack(Clip{Len: 2}, inComp(1, []Clip{{Path: ramp, Len: 0.5}})))
	nearly(t, "длина звука", float64(len(s))/48000, 2, 0.001)
	if rms(s, 0.1, 0.4) < 0.05 || rms(s, 0.6, 1.9) > 0.001 {
		t.Errorf("звук: %v, хвост %v", rms(s, 0.1, 0.4), rms(s, 0.6, 1.9))
	}

	// корректировка и ключи внутри, кусок с середины
	inside := [][]Clip{{{Path: other, Len: 2}}, {{Path: ramp, At: 0.4, Len: 1.2, W: 0.5, H: 0.5, Keys: &Keys{X: []Key{{S: 0, V: 0.2}, {S: 1, V: 0.8}}, GB: []Key{{S: 0, V: 0}, {S: 1, V: 0.5}}, B: []Key{{S: 0, V: 0}, {S: 1, V: 0.03}}}}},
		{{At: 0.3, Len: 1.5, Adj: &Adj{K: "ell", F: 0.5}, Keys: &Keys{GB: []Key{{S: 0, V: -0.3}, {S: 1, V: 0.3}}}}}}
	m.same("корректировка внутри", tracks(inside...), pack(Clip{Len: 2}, inComp(1, inside...)), mp4, 10, 1)
	part := tracks(inside...) // сверять с меткой: сетка обновления цвета по ключам идёт от начала куска
	part.In, part.Out = 0.6, 1.6
	m.same("корректировка внутри, кусок", part, pack(Clip{From: 0.6, Len: 1}, inComp(1, inside...)), mp4, 10, 1)
}

// Переходы: внутри композиции с куском от середины, на её краях, между двумя композициями, снимок кадра посреди перехода
func TestCompTrans(t *testing.T) {
	m := newMontFixture(t)
	ramp, other := compRamp(m)
	mp4, pack, one := formats["mp4"], compPack, inComp(1, []Clip{{Path: ramp}})
	// переход: внутри композиции, и кусок начинается посреди него
	// на самой границе вытеснения цвет расходится из-за 4:4:4 у xfade; сдвиг на кадр дал бы в среднем больше 3
	rows := []Clip{{Path: ramp, Len: 1, From: 0.5}, {Path: other, At: 1, From: 0.5, Len: 1, TrIn: &Trans{Kind: "wipeleft", Dur: 0.6}}}
	whole, _ := m.adjFrames(tracks(rows), mp4)
	cut, _ := m.adjFrames(pack(Clip{From: 0.9, Len: 0.5}, inComp(1, rows)), mp4)
	m.worst("кусок с середины перехода", whole[9:14], cut, 40, 1.8)
	marks := pack(Clip{Len: 2}, inComp(1, rows))
	marks.In, marks.Out = 1.1, 1.4
	cut, _ = m.adjFrames(marks, mp4)
	m.worst("метки посреди внутреннего перехода", whole[11:14], cut, 40, 1.8)
	// снимок кадра внутри того же перехода
	for _, n := range []int{8, 10, 12, 15} {
		shot, err := saveMontFrame(m.ffm, pack(Clip{Len: 2}, inComp(1, rows)), float64(n)/10)
		if err != nil {
			t.Fatal(err)
		}
		m.worst(fmt.Sprintf("снимок %d", n), whole[n:n+1], [][]byte{pngRGBA(t, shot)}, 40, 1.8)
	}
	// переход снаружи: стык двух композиций берёт кадры за краем
	m.same("переход между композициями", tracks(rows), withComps(tracks([]Clip{{Comp: 1, Len: 1, From: 0.5}, {Comp: 2, At: 1, From: 0.5, Len: 1, TrIn: rows[1].TrIn}}), one, inComp(2, []Clip{{Path: other}})), mp4, 40, 1.8)
	out := []Clip{{Path: ramp, Len: 1, TrIn: &Trans{Kind: "fadeblack", Dur: 0.4}, TrOut: &Trans{Kind: "circleclose", Dur: 0.4}}}
	m.same("переходы на краях", tracks(out), pack(Clip{Len: 1, TrIn: out[0].TrIn, TrOut: out[0].TrOut}, one), mp4, 12, 1.8)

	// уход в пустоту: доля слоя, а не её квадрат, у композиции снаружи и у клипа внутри неё
	gray := m.color("gray.mp4", "0xb0b0b0", 160, 120, 10, 1, 0)
	for _, kind := range []string{"fade", "circleclose", "zoomin", "wipeleft", "fadeblack"} {
		c := Clip{Path: gray, Len: 1, TrOut: &Trans{Kind: kind, Dur: 0.4}, TrIn: &Trans{Kind: kind, Dur: 0.4}}
		m.same("композиция: "+kind, tracks([]Clip{c}), pack(Clip{Len: 1, TrIn: c.TrIn, TrOut: c.TrOut}, inComp(1, []Clip{{Path: gray}})), mp4, 4, 1.8)
		m.same("внутри: "+kind, tracks([]Clip{c}), pack(Clip{Len: 1}, inComp(1, []Clip{c})), mp4, 4, 1.8)
	}

}

func pngRGBA(t *testing.T, p string) (out []byte) {
	t.Helper()
	f, err := os.Open(p)
	if err != nil {
		t.Fatal(err)
	}
	defer f.Close()
	img, err := png.Decode(f)
	if err != nil {
		t.Fatal(err)
	}
	b := img.Bounds()
	for y := range b.Dy() {
		for x := range b.Dx() {
			r, g, bl, a := img.At(x, y).RGBA()
			out = append(out, byte(r>>8), byte(g>>8), byte(bl>>8), byte(a>>8))
		}
	}
	return out
}

// Испорченный проект: петли, лишняя глубина, чужие номера и повторы не вешают программу и не попадают в граф
func TestCompFit(t *testing.T) {
	c := func(id int) Clip { return Clip{Comp: id, Len: 1, Path: "x.mp4", Reverse: true, Denoise: 2} }
	file := Clip{Path: "a.mp4", Len: 1}
	p := withComps(tracks([]Clip{c(1), c(4), c(9), c(7), c(5)}),
		inComp(1, []Clip{c(2)}), inComp(2, []Clip{c(1), file}), // петля
		inComp(4, []Clip{c(5)}), inComp(5, []Clip{c(6)}), inComp(6, []Clip{c(7), file}), inComp(7, []Clip{file}), // четыре уровня
		inComp(7, []Clip{c(7)}), inComp(0, []Clip{file}))
	if p.lead() != "a.mp4" || !slices.Equal(p.paths(), []string{"a.mp4"}) {
		t.Errorf("до fit: %q %v", p.lead(), p.paths())
	}
	p.fit()
	if len(p.Comps) != 6 || len(p.Tracks[0].Clips) != 4 {
		t.Fatalf("композиций %d, клипов %d", len(p.Comps), len(p.Tracks[0].Clips))
	}
	var deep func(tr []Track, n int) int
	deep = func(tr []Track, n int) int {
		if n > 10 {
			t.Fatal("петля осталась")
		}
		top := n
		for _, x := range tr {
			for _, k := range x.Clips {
				if k.Comp != 0 {
					if k.Path != "" || k.Reverse || k.Denoise != 0 || k.Adj != nil {
						t.Errorf("лишнее у клипа: %+v", k)
					}
					top = max(top, deep(p.comp(k.Comp).Tracks, n+1))
				}
			}
		}
		return top
	}
	if n := deep(p.Tracks, 0); n != 3 {
		t.Errorf("уровней %d", n)
	}
	// сетка 40×40×40 файлов: отказ сразу, а не через минуты
	m := newMontFixture(t)
	src := m.color("a.mp4", "red", 160, 120, 10, 1, 0)
	row := func(id int) (list []Clip) {
		for i := range 40 {
			x := Clip{Path: src, At: float64(i), Len: 1}
			if id > 0 {
				x.Path, x.Comp, x.Len = "", id, 40
				x.At *= 40
			}
			list = append(list, x)
		}
		return list
	}
	began := time.Now()
	_, err := timelineInfo(context.Background(), m.ffm, withComps(tracks(row(1)), inComp(1, row(2)), inComp(2, row(0))), formats["mp4"])
	if err == nil || !strings.Contains(err.Error(), tr("mont.tooMany")) || time.Since(began) > 5*time.Second {
		t.Errorf("%v за %v", err, time.Since(began))
	}
	for name, p := range map[string]Project{"пустая": withComps(tracks([]Clip{{Comp: 1, Len: 1}}), inComp(1)), "нет такой": tracks([]Clip{{Comp: 5, Len: 1}})} {
		if _, err := timelineInfo(context.Background(), m.ffm, p, formats["mp4"]); err == nil || !strings.Contains(err.Error(), tr("mont.noClips")) {
			t.Errorf("%s: %v", name, err)
		}
	}
}

// Настоящий ролик по всем видам вывода: кодек, звук, субтитры не нужны, файл читается
func TestCompFormats(t *testing.T) {
	m := newMontFixture(t)
	src := m.movie("a.mov", "testsrc2=s=320x240:r=10", 2, 440, compX264...)
	p := withComps(tracks([]Clip{{Comp: 1, Len: 1.5, Part: "v", W: 0.8, H: 0.8, X: 0.1, Y: 0.1}}, []Clip{{Comp: 1, Len: 1.5, Part: "a", FadeIn: 0.2}}), inComp(1, []Clip{{Path: src}}, []Clip{{Path: src, At: 0.5, W: 0.3, H: 0.3}}))
	for _, ext := range []string{"mp4", "webm", "gif", "mp3"} {
		out := m.render(p, ext)
		nearly(t, ext, m.info(out).dur, 1.5, 0.15)
		if msg, err := exec.Command(m.ffm, "-v", "error", "-i", out, "-f", "null", "-").CombinedOutput(); err != nil || len(msg) > 0 {
			t.Errorf("%s: %v %s", ext, err, msg)
		}
	}
}
