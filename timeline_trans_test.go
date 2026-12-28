package main

import (
	"fmt"
	"maps"
	"os"
	"regexp"
	"testing"
)

// Переход на стыке: стоит по центру, берёт кадры за краями, длина монтажа не меняется
func TestTimelineTransCut(t *testing.T) {
	m := newMontFixture(t)
	black := m.color("black.mp4", "black", 160, 120, 30, 2, 0)
	white := m.color("white.mp4", "white", 160, 120, 30, 2, 0)
	for _, c := range []struct {
		what string
		a, b Clip
	}{
		{"с запасом", Clip{Path: black, Len: 1}, Clip{Path: white, From: 0.5, Len: 1, At: 1}},
		{"без запаса: стоп-кадр", Clip{Path: black, From: 1}, Clip{Path: white, Len: 1, At: 1}},
		{"реверс", Clip{Path: black, Len: 1, Reverse: true}, Clip{Path: white, From: 0.5, Len: 1, At: 1, Reverse: true}},
	} {
		c.b.TrIn = &Trans{Kind: "fade", Dur: 1}
		out := m.render(tracks([]Clip{c.a, c.b}), "mp4")
		nearly(t, c.what+": длина", m.info(out).dur, 2, 0.1)
		for _, p := range []struct {
			at     float64
			lo, hi int
		}{{0.3, 0, 40}, {1.0, 90, 170}, {1.7, 215, 255}} {
			if got := m.lumaAt(out, p.at, 0.5, 0.5); got < p.lo || got > p.hi {
				t.Errorf("%s: в %.1f с яркость %d, ждали %d…%d", c.what, p.at, got, p.lo, p.hi)
			}
		}
	}
}

// Свободный край: появление из чёрного и уход в него внутри клипа; шторка делит кадр
func TestTimelineTransEdge(t *testing.T) {
	m := newMontFixture(t)
	white := m.color("white.mp4", "white", 160, 120, 30, 2, 0)
	out := m.render(tracks([]Clip{{Path: white, TrIn: &Trans{"fade", 1}, TrOut: &Trans{"fadeblack", 0.5}}}), "mp4")
	nearly(t, "длина", m.info(out).dur, 2, 0.1)
	for _, p := range []struct {
		at     float64
		lo, hi int
	}{{0.03, 0, 40}, {0.5, 90, 170}, {1.2, 215, 255}, {1.94, 0, 70}} {
		if got := m.lumaAt(out, p.at, 0.5, 0.5); got < p.lo || got > p.hi {
			t.Errorf("в %.2f с яркость %d, ждали %d…%d", p.at, got, p.lo, p.hi)
		}
	}
	out = m.render(tracks([]Clip{{Path: white, TrIn: &Trans{"wiperight", 1}}}), "mp4")
	if l, r := m.lumaAt(out, 0.5, 0.1, 0.5), m.lumaAt(out, 0.5, 0.9, 0.5); (l > 128) == (r > 128) {
		t.Errorf("шторка: слева %d, справа %d", l, r)
	}
}

// Плавный уход клипа после стыка идёт в своём конце, а не с начала перехода: и картинка, и звук
func TestTimelineTransFadeOut(t *testing.T) {
	m := newMontFixture(t)
	white := m.color("white.mp4", "white", 160, 120, 30, 4, 440)
	out := m.render(tracks([]Clip{{Path: white, Len: 1}, {Path: white, From: 1, Len: 2, At: 1, FadeOut: 0.5, TrIn: &Trans{"fade", 1}}}), "mp4")
	s := m.pcm(out)
	steady := rms(s, 0.1, 0.4)
	for _, at := range []float64{1.2, 1.7, 2.3} {
		if got := m.lumaAt(out, at, 0.5, 0.5); got < 215 {
			t.Errorf("в %.1f с яркость %d, уход ещё не начался", at, got)
		}
		if v := rms(s, at, at+0.1); v < steady*0.7 {
			t.Errorf("звук в %.1f с: %.3f при обычном %.3f", at, v, steady)
		}
	}
	if got := m.lumaAt(out, 2.95, 0.5, 0.5); got > 60 {
		t.Errorf("в конце яркость %d, клип не погас", got)
	}
}

// Звук на стыке плавно перетекает без провала, верхняя дорожка уходит в прозрачность, метка вывода внутри перехода не ломает сборку
func TestTimelineTransSoundAndLayers(t *testing.T) {
	m := newMontFixture(t)
	low := m.color("low.mp4", "black", 160, 120, 30, 2, 440)
	high := m.color("high.mp4", "white", 160, 120, 30, 2, 880)
	cut := []Clip{{Path: low, Len: 1}, {Path: high, From: 0.5, Len: 1, At: 1, TrIn: &Trans{"fade", 1}}}
	s := m.pcm(m.render(tracks(cut), "mp4"))
	steady := rms(s, 0.1, 0.4)
	for _, at := range []float64{0.6, 0.9, 1.1, 1.4} {
		if v := rms(s, at, at+0.1); v < steady*0.7 || v > steady*1.45 {
			t.Errorf("звук в %.1f с: %.3f при обычном %.3f", at, v, steady)
		}
	}

	red := m.color("red.mp4", "red", 160, 120, 30, 2, 0)
	p := tracks([]Clip{{Path: red, Len: 2}}, []Clip{{Path: high, Part: "v", Len: 2, TrOut: &Trans{"fade", 2}}})
	out := m.render(p, "mp4")
	if a, b := m.lumaAt(out, 0.1, 0.5, 0.5), m.lumaAt(out, 1.9, 0.5, 0.5); a < 200 || b > 120 {
		t.Errorf("верхний клип не ушёл в нижний: в начале %d, в конце %d", a, b)
	}

	q := tracks(cut)
	q.In = 0.9
	nearly(t, "длина с меткой", m.info(m.render(q, "mp4")).dur, 1.1, 0.1)
}

// Список видов в просмотре (TK_TRANS в web/js/tracks.js) совпадает с tlTransKinds: просмотр умеет каждый вид из рендера
func TestTransKindsJS(t *testing.T) {
	b, err := os.ReadFile("web/js/tracks.js")
	if err != nil {
		t.Fatal(err)
	}
	m := regexp.MustCompile(`const TK_TRANS = \[([^\]]*)\]`).FindSubmatch(b)
	if m == nil {
		t.Fatal("нет TK_TRANS в tracks.js")
	}
	js := map[string]bool{}
	for _, k := range regexp.MustCompile(`'(\w+)'`).FindAllSubmatch(m[1], -1) {
		js[string(k[1])] = true
	}
	if !maps.Equal(js, tlTransKinds) {
		t.Errorf("виды в JS %v, в Go %v", js, tlTransKinds)
	}
	// у каждого вида название во вкладке «Переходы» (trName в trpanel.js) на обоих языках
	for lang, dict := range pageDict() {
		for k := range tlTransKinds {
			if dict["tr.k."+k] == "" {
				t.Errorf("%s: нет названия вида tr.k.%s", lang, k)
			}
		}
	}
}

// Переход через чёрный и белый: точки сходятся с формулой xfade для настоящих чёрного и белого, её же считает просмотр (mvTrLook)
func TestTimelineTransLevels(t *testing.T) {
	m := newMontFixture(t)
	a, b := m.color("a.mp4", "0x806040", 160, 120, 10, 4, 0), m.color("b.mp4", "0x4070a0", 160, 120, 10, 4, 0)
	deep := m.make("deep.mov", "-f", "lavfi", "-i", "color=c=0x806040:s=160x120:r=10:d=4", "-c:v", "prores_ks", "-profile:v", "3", "-pix_fmt", "yuv422p10le")
	full := m.make("full.mp4", "-f", "lavfi", "-i", "color=c=0x806040:s=160x120:r=10:d=4", "-vf", "scale=out_range=pc,format=yuv420p", "-c:v", "libx264", "-color_range", "pc")
	pic := m.png("pic.png", "color=0x806040:s=160x120")
	smooth := func(lo, hi, x float64) float64 { return adjSmooth((x - lo) / (hi - lo)) }
	for _, s := range []struct{ name, path, format string }{
		{"8 бит", a, "mp4"}, {"прозрачность", a, "webm"}, {"10 бит", deep, "prores422"}, {"10 бит с прозрачностью", deep, "prores4444"}, {"полный диапазон", full, "mp4"}, {"фото", pic, "mp4"},
	} {
		for kind, level := range map[string]float64{"fadeblack": 0, "fadewhite": 255} {
			p := tracks([]Clip{{Path: s.path, Len: 2, From: 0}, {Path: b, From: 1, Len: 2, At: 2, TrIn: &Trans{kind, 2}}})
			p.FPS = 10
			fr, w := m.adjFrames(p, formats[s.format])
			ca, cb := rgb3(pxAt(fr[2], w, 80, 60)), rgb3(pxAt(fr[35], w, 80, 60))
			m.near(s.name+": "+kind+", до перехода", pxAt(fr[2], w, 80, 60), [3]float64{128, 96, 64}, 4)
			for n := 10; n < 30; n += 3 {
				P := 1 - float64(n-10)/20
				wa, wb := P*smooth(0.8, 1, P), (1-P)*(1-smooth(0.2, 1, P))
				var want [3]float64
				for i := range want {
					want[i] = ca[i]*wa + cb[i]*wb + level*(1-wa-wb)
				}
				m.near(s.name+": "+kind, pxAt(fr[n], w, 80, 60), want, 5.5) // 8 бит: xfade отбрасывает дробную часть дважды
			}
		}
	}
}

// Уход в пустоту и появление из неё на верхней дорожке и в монтаже с прозрачностью: видна доля слоя, а не её квадрат
func TestTransUpper(t *testing.T) {
	m := newMontFixture(t)
	gray, black := m.color("gray.mp4", "0xb0b0b0", 160, 120, 10, 1, 0), m.color("black.mp4", "black", 160, 120, 10, 1, 0)
	for _, kind := range []string{"fade", "circleclose", "zoomin", "wipeleft", "fadeblack", "fadewhite"} {
		tr := &Trans{Kind: kind, Dur: 0.4}
		c := Clip{Path: gray, Len: 1, TrIn: tr, TrOut: tr}
		mean := 1.8
		if kind == "fadewhite" {
			mean = 2.5 // белый цвет перехода делится на малую прозрачность, округление до двух уровней
		}
		m.same("верхняя дорожка: "+kind, tracks([]Clip{c}), tracks([]Clip{{Path: black}}, []Clip{c}), formats["mp4"], 4, mean)
	}
	// через белое поверх серого: под краем перехода из пустоты виден нижний слой, цвет плашки не темнеет
	under := Clip{Path: m.color("under.mp4", "0x606060", 160, 120, 10, 1, 0)}
	over := Clip{Path: gray, Len: 1, W: 0.4, H: 0.4, TrIn: &Trans{Kind: "fadewhite", Dur: 0.4}}
	white, ww := m.adjFrames(tracks([]Clip{under}, []Clip{over}), formats["mp4"])
	// доли плашки по формуле xfade: 0, 0.94, 0.66; если цвет темнеет дважды, выходит 232 и 143
	for i, want := range []float64{0x60, 246, 201} {
		m.near(fmt.Sprintf("через белое, кадр %d", i), pxAt(white[i], ww, 150, 110), [3]float64{want, want, want}, 6)
	}
	// в файле с прозрачностью цвет остаётся своим, меняется только прозрачность
	c := Clip{Path: gray, Len: 1, Op: opv(0.999), TrOut: &Trans{Kind: "fade", Dur: 0.4}}
	frames, w := m.adjFrames(tracks([]Clip{c}), formats["webm"])
	p := pxAt(frames[8], w, 80, 60)
	m.near("webm: цвет", p, [3]float64{0xb0, 0xb0, 0xb0}, 5)
	if p[3] < 110 || p[3] > 145 {
		t.Errorf("webm: прозрачность %v вместо половины", p[3])
	}
}
