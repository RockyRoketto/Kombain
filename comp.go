package main

import (
	"cmp"
	"fmt"
	"math"
	"slices"
)

// Композиция: монтаж, который стоит на дорожке клипом. Содержимое лежит в Project.Comps, клип ссылается на него полем Comp.
// В графе композиция — такой же монтаж, только с приставкой в метках, прозрачным фоном и без перевода цвета и лимитера в конце:
// это делает внешний монтаж. Её картинка и звук встают в цепочки клипа вместо входа файла.
// У каждой вставки свои входы и свой кусок графа: split одной копии на две вставки держал бы в памяти все кадры между ними.

// Comp: содержимое композиции. Кадр 0×0 — как у первого видео внутри. Частота всегда от основного монтажа.
type Comp struct {
	ID     int     `json:"id"`
	W      int     `json:"w,omitempty"`
	H      int     `json:"h,omitempty"`
	Tracks []Track `json:"tracks"`
}

const (
	tlCompDeep = 3       // уровней композиций друг в друге (TK_COMP_DEEP в web/js/comps.js)
	tlMaxSubs  = 2000    // вставок в одном графе вместе с вложенными
	tlCompIn   = 1000000 // номера вставок в именах фильтров: не совпадают с номерами входов ffmpeg
)

// fitComp оставляет клипу-композиции только то, что она умеет: реверс держал бы в памяти все кадры, шум и уровень считаются по файлу
func (c *Clip) fitComp() {
	c.Path, c.Reverse, c.Adj = "", false, nil
	c.Seq, c.SeqN, c.SeqFps = "", 0, 0
	c.Denoise, c.Level = 0, 0
}

// fitComps: размеры и клипы композиций в допустимых пределах. Клипы, которые ведут в никуда, замыкают петлю или уходят глубже
// tlCompDeep, убираются, как в tkCompsTrim. Дорожки копируются: проект на входе остаётся прежним.
func (p *Project) fitComps() {
	var comps []Comp
	at := map[int]int{}
	for _, d := range p.Comps {
		if _, twice := at[d.ID]; d.ID <= 0 || twice {
			continue
		}
		d.W, d.H = fitCanvas(d.W, d.H)
		at[d.ID] = len(comps)
		comps = append(comps, d)
	}
	high := map[int]int{} // композиция → её высота в уровнях; 0 — ещё разбирается, значит петля
	var walk func(id int) int
	// limit: сколько уровней ещё помещается
	trim := func(tracks []Track, limit int) (out []Track, h int) {
		h = 1
		for _, t := range tracks {
			var kept []Clip
			for _, c := range t.Clips {
				if c.Comp != 0 {
					if _, ok := at[c.Comp]; !ok {
						continue
					}
					k := walk(c.Comp)
					if k == 0 || k > limit {
						continue
					}
					h = max(h, k+1)
				}
				kept = append(kept, c)
			}
			out = append(out, Track{Clips: kept})
		}
		return out, h
	}
	walk = func(id int) int {
		if h, ok := high[id]; ok {
			return h
		}
		high[id] = 0
		d := &comps[at[id]]
		d.Tracks, high[id] = trim(d.Tracks, tlCompDeep-1)
		return high[id]
	}
	for _, d := range comps {
		walk(d.ID)
	}
	if len(p.Comps) > 0 || p.hasComps() {
		p.Tracks, _ = trim(p.Tracks, tlCompDeep)
	}
	p.Comps = comps
	for i := range p.Comps {
		fitTracks(p.Comps[i].Tracks)
	}
}

func (p Project) hasComps() bool {
	return slices.ContainsFunc(p.Tracks, func(t Track) bool {
		return slices.ContainsFunc(t.Clips, func(c Clip) bool { return c.Comp != 0 })
	})
}

func (p Project) comp(id int) *Comp {
	if i := slices.IndexFunc(p.Comps, func(d Comp) bool { return d.ID == id }); i >= 0 {
		return &p.Comps[i]
	}
	return nil
}

// tlSub: прочитанная композиция, одна на все её вставки
type tlSub struct {
	tracks [][]tlClip
	si     srcInfo // размер, частота и длина; dur — конец последнего клипа
	clear  bool    // внутри есть файл с прозрачностью
	soft   bool    // внутри есть вырезанный фон или непрозрачность: видно только в формате с прозрачностью
	loud   bool    // звуки внутри накладываются: лимитер снаружи нужен, даже если звук один
}

func tlSubOf(d Comp, tracks [][]tlClip) *tlSub {
	s := &tlSub{tracks: tracks}
	var sounds []tlClip
	for _, list := range tracks {
		for _, c := range list {
			if c.Adj != nil {
				continue
			}
			end := c.At + c.srcLen()/c.Speed
			s.si.dur = max(s.si.dur, end)
			if c.si.audio {
				s.si.audio = true
				s.loud = s.loud || (c.sub != nil && c.sub.loud)
				// для проверки накладок хватит сетки в миллисекунду
				c.start, c.end = int(math.Round(c.At*tlSoundGrid)), int(math.Round(end*tlSoundGrid))
				sounds = append(sounds, c)
			}
			if c.si.video {
				s.si.video = true
				s.si.deep = s.si.deep || c.si.deep
				s.si.hdr = s.si.hdr || c.si.hdr
				s.clear = s.clear || c.clear(false)
				s.soft = s.soft || c.clear(true)
			}
		}
	}
	s.loud = s.loud || tlSoundsMeet(sounds) || slices.ContainsFunc(sounds, func(c tlClip) bool { return c.TrIn != nil })
	if s.si.video {
		w, h, _ := tlCanvas(tracks, Project{W: d.W, H: d.H})
		s.si.w, s.si.h = max(w&^1, tlMinSide), max(h&^1, tlMinSide)
		s.si.fps = tlVideoRate(tracks)
		s.si.alpha = true
	}
	return s
}

// clear: прозрачен ли монтаж из-за этого клипа. keep — формат результата хранит прозрачность. Композиция отвечает так же,
// как ответили бы её клипы, стой они прямо на дорожках: сборка в композицию не должна менять ролик.
func (c tlClip) clear(keep bool) bool {
	if !c.si.video {
		return false
	}
	own := keep && (c.KeyColor != "" || c.faded())
	if c.sub != nil {
		return own || c.sub.clear || (keep && c.sub.soft)
	}
	return own || c.si.alpha
}

// tlCompClip: клип с композицией вместо файла. Внутри стало короче, чем клип: его длина прежняя, хвост пустой.
func tlCompClip(c Clip, s *tlSub) tlClip {
	item := tlClip{Clip: c, montClip: montClip{si: s.si}, sub: s}
	switch c.Part {
	case "v":
		item.si.audio = false
	case "a":
		item.si.video = false
	}
	item.from, item.cut = c.From, c.Len
	if c.Len <= 0 {
		item.cut = max(s.si.dur-c.From, 0)
	}
	item.si.dur = max(s.si.dur, item.from+item.cut)
	return item
}

// wide: клип меняет картинку композиции, и её надо собрать в 4:4:4. Перевод из 4:2:0 размазал бы по прозрачному краю серый цвет
// пустоты под ним. Нетронутой композиции хватает 4:2:0: точки файлов доходят до ролика как есть.
func (c tlClip) wide(w, h int) bool {
	return c.KeyColor != "" || c.graded() || c.faded() || c.W > 0 || c.Rot != 0 || c.cropped() || c.si.w != w || c.si.h != h ||
		c.Blur > 0 || c.ShadowA > 0 || c.Keys.fxKeyed() || c.Keys.cropKeyed() || c.Keys.moves()
}

// comp собирает вставку композиции: входы, граф и метки, которые клип возьмёт вместо файла.
// Считается только нужный кусок: входы перематываются сразу к нему. Кусок шире нужного, если его край внутри перехода:
// срезанный переход потерял бы соседа. Лишние кадры отбрасываются в конце.
func (b *tlBuild) comp(c *tlClip, wide, wantV, wantA bool) error {
	b.subs++
	if b.subs > tlMaxSubs {
		return errT("mont.tooMany")
	}
	tag := fmt.Sprintf("C%d_", b.subs)
	c.input = tlCompIn + b.subs
	w, h, deep := c.si.w, c.si.h, b.deep

	tracks, _ := tlPlace(c.sub.tracks, b.fps)
	from, n := int((c.from-c.lead(b.fps))*b.fps+0.5), int(math.Ceil(float64(c.shown()-c.pad)*c.Speed-1e-6))
	if c.Speed != 1 { // запас на округление скорости
		n++
	}
	n = max(min(n, int(math.Ceil(c.cut*b.fps-1e-3))), 1)
	lo, hi := tlSpan(tracks, b.fps, from, from+n)
	tracks, _ = tlCut(tracks, b.fps, lo, hi)
	tlTransitions(tracks, b.fps)
	total, head := hi-lo, from-lo

	if wantV {
		if err := b.reverseRAM(tracks); err != nil {
			return err
		}
		if _, err := tlAdjPrep(tracks, w, h, b.fps, deep); err != nil {
			return err
		}
	}
	if err := b.take(tracks, w, h, wide, wantV, wantA); err != nil {
		return err
	}
	cut := head > 0 || total > n
	if wantV {
		if err := tlLuts(tracks); err != nil {
			return err
		}
		b.graph = append(b.graph, tlVideoGraph(tracks, w, h, b.fps, total, true, deep, true, tag, wide)...)
		c.pic = "[v" + tag + "]"
		if cut {
			b.graph = append(b.graph, fmt.Sprintf("%strim=start_frame=%d:end_frame=%d,setpts=PTS-STARTPTS[v%sz]", c.pic, head, head+n, tag))
			c.pic = "[v" + tag + "z]"
		}
	}
	if wantA {
		b.graph = append(b.graph, tlAudioGraph(tracks, b.fps, total, tag)...)
		c.snd = "[a" + tag + "]"
		if cut {
			b.graph = append(b.graph, fmt.Sprintf("%satrim=start_sample=%d:end_sample=%d,asetpts=PTS-STARTPTS[a%sz]", c.snd, tlSamples(head, b.fps), tlSamples(head+n, b.fps), tag))
			c.snd = "[a" + tag + "z]"
		}
	}
	return nil
}

// leadOf: файл, по которому назван монтаж: самый ранний клип самой нижней непустой дорожки, у композиции — такой же файл внутри неё.
// known помнит разобранные композиции, петля отвечает пустым именем: проект сюда приходит и до fit.
func (p Project) leadOf(tracks []Track, known map[int]string) string {
	for _, t := range tracks {
		best, name := Clip{}, ""
		for _, c := range t.Clips {
			if c.Adj != nil || (name != "" && cmp.Compare(c.At, best.At) >= 0) {
				continue
			}
			path := c.Path
			if c.Comp != 0 {
				var ok bool
				if path, ok = known[c.Comp]; !ok {
					known[c.Comp] = ""
					if d := p.comp(c.Comp); d != nil {
						path = p.leadOf(d.Tracks, known)
					}
					known[c.Comp] = path
				}
			}
			if path != "" {
				best, name = c, path
			}
		}
		if name != "" {
			return name
		}
	}
	return ""
}
