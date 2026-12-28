package main

import (
	"bytes"
	"fmt"
	"image"
	"image/color"
	"image/png"
	"math"
	"os"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
)

// Слой-корректировка: клип без файла, который меняет всё, что лежит ниже: цвет, LUT, размытие, пиксели.
// Рамка, поворот, кадрирование, непрозрачность, плавность и ключи у него как у обычного клипа: по ним двигается маска,
// белая картинка, пропущенная через tlClipChain. Нижнее раздваивается, на одной ветке эффекты, maskedmerge сводит их по маске.
// Ветки идут всю длину монтажа, а считаются только во время клипа (enable). Резать ветку через trim нельзя:
// split копил бы кадры в памяти до начала куска.

// Adj: поле adj клипа
type Adj struct {
	K   string  `json:"k"`             // область: "rect" или "ell"
	F   float64 `json:"f,omitempty"`   // мягкий край внутрь области: 0 — резкий, 1 — до середины
	Px  float64 `json:"px,omitempty"`  // сторона «пикселя» в долях высоты кадра, 0 — выключено
	Off bool    `json:"off,omitempty"` // выключена: клип стоит на месте, но ничего не меняет
}

const (
	adjMaxPx   = 0.25
	adjMaxMask = 2048 // сторона картинки маски: крупнее незачем, край растягивается гладко
)

// fitAdj оставляет клипу только то, что корректировка умеет. Без рамки она действует на весь кадр.
func (c *Clip) fitAdj() {
	a := *c.Adj
	if a.K != "ell" {
		a.K = "rect"
	}
	a.F, a.Px = min(max(a.F, 0), 1), min(max(a.Px, 0), adjMaxPx)
	c.Adj = &a
	c.Path, c.Part, c.From, c.Speed, c.Reverse = "", "", 0, 1, false
	c.Seq, c.SeqN, c.SeqFps = "", 0, 0
	c.KeyColor, c.Blend, c.ShadowA = "", "", 0
	c.TrIn, c.TrOut = nil, nil
	if c.W <= 0 {
		c.X, c.Y, c.W, c.H = 0, 0, 1, 1
	}
}

// adjBlock: сторона «пикселя» в точках, меньше двух эффекта нет
func (c Clip) adjBlock(h int) int {
	if n := int(math.Round(c.Adj.Px * float64(h))); n >= 2 {
		return min(n, 1024)
	}
	return 0
}

func (c Clip) blurred() bool { return c.Blur > 0 || len(c.Keys.blur()) > 0 }

// adjIdle: корректировка ничего не меняет, в граф её не берём
func (c Clip) adjIdle(h int) bool {
	hidden := c.opacity() == 0 && (c.Keys == nil || len(c.Keys.O) == 0)
	return c.Adj.Off || hidden || !(c.graded() || c.blurred() || c.adjBlock(h) > 0)
}

// tlAdjClip: у корректировки нет файла, только время показа, как у фото
func tlAdjClip(c Clip) tlClip {
	item := tlClip{Clip: c, photo: true}
	item.cut = c.Len
	if item.cut <= 0 {
		item.cut = tlPhotoLen
	}
	item.si.dur = item.cut
	return item
}

// tlAdjTrim: корректировка не удлиняет ролик: дальше последнего настоящего клипа ей нечего менять
func tlAdjTrim(tracks [][]tlClip, total int) {
	for t, list := range tracks {
		kept := list[:0]
		for _, c := range list {
			if c.Adj != nil {
				if c.start >= total {
					continue
				}
				c.end = min(c.end, total)
			}
			kept = append(kept, c)
		}
		tracks[t] = kept
	}
}

// tlAdjPrep убирает пустые корректировки, остальным готовит маску. deep: монтаж считается в 10 битах.
func tlAdjPrep(tracks [][]tlClip, w, h int, fps float64, deep bool) (any bool, err error) {
	for t, list := range tracks {
		kept := list[:0]
		for _, c := range list {
			if c.Adj != nil {
				if c.adjIdle(h) {
					continue
				}
				if c.path, err = adjMask(c.Clip, w, h); err != nil {
					return false, err
				}
				c.si.deep = deep
				c.cmdAt = float64(c.start) / fps
				any = true
			}
			kept = append(kept, c)
		}
		tracks[t] = kept
	}
	return any, nil
}

// adjSmooth: ход мягкого края от 0 до 1. Просмотр обязан считать так же.
func adjSmooth(v float64) float64 {
	v = min(max(v, 0), 1)
	return v * v * (3 - 2*v)
}

// adjAlpha: маска в точке (x, y) области bw×bh точек. Прямоугольник: край шириной F от половины короткой стороны, по осям
// отдельно, поэтому углы круглятся. Овал: F от радиуса; резкий край сглажен на одну точку.
func adjAlpha(a Adj, x, y, bw, bh float64) float64 {
	if a.K == "ell" {
		nx, ny := 2*x/bw-1, 2*y/bh-1
		r := math.Hypot(nx, ny)
		if one := 2 / min(bw, bh); a.F <= one {
			return min(max((1-r)/one+0.5, 0), 1)
		}
		return adjSmooth((1 - r) / a.F)
	}
	if a.F <= 0 {
		return 1
	}
	soft := a.F * min(bw, bh) / 2
	return adjSmooth(min(x, bw-x)/soft) * adjSmooth(min(y, bh-y)/soft)
}

// adjMask рисует область белым на прозрачном. Имя по содержимому, как у lutBake: одинаковые области берут один файл.
func adjMask(c Clip, w, h int) (string, error) {
	big := c.W
	if c.Keys != nil {
		for _, k := range c.Keys.W {
			big = max(big, k.V)
		}
	}
	bw, bh := big*float64(w), big*c.H/c.W*float64(h)
	if s := adjMaxMask / max(bw, bh); s < 1 {
		bw, bh = bw*s, bh*s
	}
	iw, ih := max(int(math.Round(bw)), 2), max(int(math.Round(bh)), 2)
	if c.Adj.K == "rect" && c.Adj.F <= 0 { // сплошная: размер не важен
		iw, ih = 16, 16
	}
	name := filepath.Join(subsDir(), fmt.Sprintf("adj-%s-%dx%d-%s.png", c.Adj.K, iw, ih, strconv.FormatFloat(c.Adj.F, 'f', 4, 64)))
	if fileSize(name) > 0 {
		return name, nil
	}
	img := image.NewNRGBA(image.Rect(0, 0, iw, ih))
	for y := range ih {
		for x := range iw {
			a := adjAlpha(*c.Adj, float64(x)+0.5, float64(y)+0.5, float64(iw), float64(ih))
			img.SetNRGBA(x, y, color.NRGBA{255, 255, 255, uint8(math.Round(a * 255))})
		}
	}
	var b bytes.Buffer
	if err := png.Encode(&b, img); err != nil {
		return "", err
	}
	tmp, err := subsTemp(".png", b.String())
	if err != nil {
		return "", err
	}
	if err := os.Rename(tmp, name); err != nil {
		return tmp, nil // файл уже открыт другим рендером: хватит и своего
	}
	return name, nil
}

// maskClip: клип, который двигает маску. Эффекты корректировки к ней не относятся.
// Если маска стоит на месте, хватает одного кадра: дальше maskedmerge повторяет последний.
func (c tlClip) maskClip() tlClip {
	c.ColBri, c.ColCon, c.ColMid, c.ColSat, c.ColTemp, c.ColTint = 0, 0, 0, 0, 0, 0
	c.Lut, c.lut, c.Blur = "", "", 0
	still := c.FadeIn <= 0 && c.FadeOut <= 0
	if c.Keys != nil {
		k := Keys{X: c.Keys.X, Y: c.Keys.Y, W: c.Keys.W, R: c.Keys.R, O: c.Keys.O, KL: c.Keys.KL, KR: c.Keys.KR, KT: c.Keys.KT, KB: c.Keys.KB}
		c.Keys = nil
		if k.any() {
			c.Keys, still = &k, false
		}
	}
	if still {
		c.end = c.start + 1
	}
	return c
}

// adjOn: enable на время клипов
func adjOn(clips []tlClip, fps float64) string {
	var on []string
	for _, c := range clips {
		on = append(on, fmt.Sprintf("between(t,%s,%s)", secs((float64(c.start)-0.5)/fps), secs((float64(c.end)-0.5)/fps)))
	}
	return "enable='" + strings.Join(on, "+") + "'"
}

func (c tlClip) adjSpread(h int) bool { return c.blurred() || c.adjBlock(h) > 0 }

// tlAdjLayers: корректировки одной дорожки во времени не пересекаются, поэтому ветка и маска у них общие: десять подряд стоят
// почти как одна. В монтаже с прозрачностью размытие и пиксели сводятся иначе, чем цвет (tlAdjGraph), им нужен свой слой.
func tlAdjLayers(list []tlClip, h int, alpha bool) (out []tlLayer) {
	var plain, spread []tlClip
	for _, c := range list {
		switch {
		case c.Adj == nil:
		case alpha && c.adjSpread(h):
			spread = append(spread, c)
		default:
			plain = append(plain, c)
		}
	}
	for _, clips := range [][]tlClip{plain, spread} {
		if len(clips) > 0 {
			out = append(out, tlLayer{clips: clips, adj: true})
		}
	}
	return out
}

// tlAdjGraph: корректировки clips поверх under, результат в out. pix — формат нижнего: оно в другой формат не переводится,
// поэтому вне времени и области корректировки точки остаются прежними.
// Размытие и пиксели на прозрачном меняют и прозрачность, как у обычной картинки: они считаются с premultiply, сведение тоже,
// а готовое подставляет blend. Цвет и LUT прозрачность не трогают.
func tlAdjGraph(clips []tlClip, under, out string, l, w, h int, fps float64, pix string, alpha, deep bool) []string {
	name := func(s string) string { return fmt.Sprintf("[a%s%d]", s, l) }
	on := adjOn(clips, fps)
	full, gray := "yuv444p", "gray"
	if alpha {
		full = "yuva444p"
	}
	if deep {
		full, gray = full+"10le", "gray10le"
	}
	spread := slices.ContainsFunc(clips, func(c tlClip) bool { return c.adjSpread(h) })
	inside := alpha && spread // сводить там, где цвет умножен на прозрачность

	// Эффекты всех клипов стоят в одной ветке, каждый включается в своё время. Сначала те, что считаются в 16 битах:
	// после них округление до 8 бит уже не усилит ни одна таблица.
	var fx []string
	for _, wide := range []bool{true, false} {
		first := true
		for _, c := range clips {
			if !c.graded() || c.gradeDeep() != wide {
				continue
			}
			chain := tlGradeChain(c, fps, wide)
			if !first { // формат уже стоит
				chain = chain[1:]
			}
			first = false
			own := adjOn([]tlClip{c}, fps)
			for _, f := range chain {
				for _, p := range []string{"lutrgb", "colorchannelmixer", "lut3d"} {
					if strings.HasPrefix(f, p) {
						f += ":" + own
					}
				}
				fx = append(fx, f)
			}
		}
	}
	if spread {
		fx = append(fx, "format="+full) // в 4:2:0 gblur размыл бы цвет вдвое шире яркости
		if inside {
			fx = append(fx, "premultiply=inplace=1:"+on)
		}
	}
	for _, c := range clips {
		own := adjOn([]tlClip{c}, fps)
		if c.blurred() {
			fx = append(fx, tlAdjBlur(c, h, fps, own)...)
		}
		if block := c.adjBlock(h); block > 0 {
			fx = append(fx, fmt.Sprintf("pixelize=w=%d:h=%d:%s", block, block, own))
		}
	}
	merged := pix
	if inside {
		merged = full
	}
	fx = append(fx, "format="+merged)

	// Время у всех веток — номер кадра (tb): maskedmerge выдаёт кадр на каждую новую метку любого входа,
	// и метки, разошедшиеся на округлении, добавили бы лишние кадры.
	tb := "settb=1/" + rateStr(fps)
	mask, graph := tlAdjMask(clips, l, w, h, fps, gray, deep)
	mask += tb + "," + adjMaskTime(clips)
	if strings.Contains(merged, "444") {
		graph = append(graph, mask+",mergeplanes=0x00000000:"+merged+name("m"))
	} else { // цветность вдвое меньше
		planes := "0x001010"
		if alpha {
			planes = "0x00101000"
		}
		graph = append(graph,
			mask+",split=2"+name("mf")+name("mh"),
			name("mh")+fmt.Sprintf("scale=%d:%d", w/2, h/2)+name("mc"),
			name("mf")+name("mc")+"mergeplanes="+planes+":"+merged+name("m"))
	}
	head := under + "format=" + pix + "," + tb + ",setpts=N,"
	effect := name("e") + strings.Join(fx, ",") + name("f")
	if !inside {
		planes := ""
		if alpha {
			planes = "planes=7:"
		}
		return append(graph,
			head+"split=2"+name("u")+name("e"), effect,
			name("u")+name("f")+name("m")+"maskedmerge="+planes+on+",settb=AVTB"+out)
	}
	return append(graph,
		head+"split=3"+name("u")+name("e")+name("b"), effect,
		name("b")+"format="+full+",premultiply=inplace=1:"+on+name("p"),
		name("p")+name("f")+name("m")+"maskedmerge="+on+",unpremultiply=inplace=1:"+on+",format="+pix+name("r"),
		name("u")+name("r")+"blend=all_mode=normal:all_opacity=0:"+on+",settb=AVTB"+out)
}

// tlAdjMask: маски клипов подряд, серым: прозрачность белого слоя. Пустого между ними нет, место во времени ставит adjMaskTime.
func tlAdjMask(clips []tlClip, l, w, h int, fps float64, gray string, deep bool) (mask string, graph []string) {
	work := "yuva420p"
	if deep {
		work = "yuva444p10le"
	}
	var labels string
	for i, c := range clips {
		chain := fmt.Sprintf("[%d:v:0]%s,format=%s,alphaextract,format=%s", c.input, tlClipChain(c.maskClip(), w, h, fps, work, "black@0", false), work, gray)
		if len(clips) == 1 {
			mask = chain + ","
			break
		}
		label := fmt.Sprintf("[ak%d_%d]", l, i)
		graph = append(graph, chain+label)
		labels += label
	}
	if len(clips) > 1 {
		mask = fmt.Sprintf("%sconcat=n=%d:v=1:a=0,", labels, len(clips))
	}
	if clips[0].start > 0 { // до первого клипа хватает одного пустого кадра в нуле
		mask += "tpad=start=1:color=black,"
	}
	return mask, graph
}

// adjMaskTime: номер кадра монтажа для каждого кадра маски. Между клипами maskedmerge держит последний кадр, но он выключен.
func adjMaskTime(clips []tlClip) string {
	n, shift := 0, 0 // сколько кадров маски уже было и насколько они сдвинуты
	if clips[0].start > 0 {
		n = 1
	}
	expr := "N"
	for _, c := range clips {
		if d := c.start - n; d != shift {
			expr += fmt.Sprintf(`+%d*gte(N\,%d)`, d-shift, n)
			shift = d
		}
		n += c.maskClip().shown()
	}
	return "setpts=" + expr
}

// tlAdjBlur: размытие всего кадра. Край кадра gblur повторяет: снизу лежит целая картинка, в прозрачность ей таять незачем.
func tlAdjBlur(c tlClip, h int, fps float64, on string) []string {
	sigma := func(v float64) string { return strconv.FormatFloat(max(v*float64(h), 0.01), 'f', 3, 64) }
	at := func(int) string { return sigma(c.Blur) }
	name := "gblur"
	var chain []string
	if list := c.Keys.blur(); len(list) > 0 {
		name = fmt.Sprintf("gblur@b%d", c.input)
		tr := c.kfTrack(list)
		at = func(n int) string { return sigma(kfAt(tr, float64(n+c.head)/fps)) }
		if cmd := tlFxCmds([]fxCmd{{name, []string{"sigma", "sigmaV"}, at}}, c.frames(), fps, c.cmdAt); cmd != "" {
			chain = append(chain, cmd)
		}
	}
	return append(chain, name+"=sigma="+at(0)+":sigmaV="+at(0)+":steps=3:"+on)
}
