package main

// Движок дорожек: проект из дорожек и клипов со временем превращается в один граф ffmpeg.
// Дорожка собирается фильтром concat, верхние дорожки ложатся на нижние через overlay, звук всех клипов смешивает amix.
// Все границы клипов стоят на сетке кадров: так длина результата точная, а дорожка не уезжает от накопленных округлений.

import (
	"cmp"
	"context"
	"fmt"
	"math"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"sync"
	"time"
	"unicode/utf8"
)

// Project: монтаж целиком. Дорожка с меньшим номером лежит ниже, верхняя закрывает её картинкой.
type Project struct {
	W      int     `json:"w"` // размер кадра; 0 — как у первого видео
	H      int     `json:"h"`
	FPS    float64 `json:"fps"`           // кадров в секунду; 0 — как у первого видео
	In     float64 `json:"in,omitempty"`  // метка начала вывода, секунда на дорожках
	Out    float64 `json:"out,omitempty"` // метка конца; 0 — до конца монтажа
	Tracks []Track `json:"tracks"`
	Subs   *Subs   `json:"subs,omitempty"`  // субтитры из файла, см. subtitles.go
	Comps  []Comp  `json:"comps,omitempty"` // композиции (comp.go): на дорожках стоят клипы с их номером
	still  bool    // нужен один кадр в момент In (saveMontFrame)
	glass  bool    // копия композиции для просмотра (compcopy.go): пустота прозрачная, лимитера нет, его поставит внешний монтаж
}

type Track struct {
	Clips []Clip `json:"clips"`
}

// Clip: кусок файла на дорожке. Повтор — это копии клипа.
type Clip struct {
	Path    string  `json:"path"`
	At      float64 `json:"at"`             // секунда на дорожке, с которой клип начинается
	From    float64 `json:"from"`           // откуда брать в файле
	Len     float64 `json:"len"`            // сколько секунд файла взять; 0 — до конца; у фото — сколько показывать
	Speed   float64 `json:"speed"`          // 0 и 1 — как есть
	Reverse bool    `json:"reverse"`        // задом наперёд
	Part    string  `json:"part,omitempty"` // что брать из файла: "v" картинку, "a" звук, пусто всё сразу
	// Рамка слоя в долях кадра: левый верхний угол и размер. Без W слой вписан в кадр по центру.
	// Предпросмотр ставит картинку по тем же долям (mvBox в web/js/viewport.js).
	X float64 `json:"x,omitempty"`
	Y float64 `json:"y,omitempty"`
	W float64 `json:"w,omitempty"`
	H float64 `json:"h,omitempty"`
	// Поворот вокруг середины рамки, градусы по часовой. Кадрирование: сколько срезано с каждой стороны, доли слоя. Рамка при этом не меняется.
	Rot   float64 `json:"rot,omitempty"`
	CropL float64 `json:"cl,omitempty"`
	CropT float64 `json:"ct,omitempty"`
	CropR float64 `json:"cr,omitempty"`
	CropB float64 `json:"cb,omitempty"`
	// Громкость, 1 — как в файле; без значения тоже 1. Указатель, потому что 0 это тишина.
	Vol *float64 `json:"vol,omitempty"`
	// Обработка звука (soundfix.go): ступень «Убрать шум» 0…3 и прибавка «Выровнять громкость» в децибелах
	Denoise int     `json:"dn,omitempty"`
	Level   float64 `json:"lvl,omitempty"`
	// Плавное появление и исчезание, секунды на дорожке: у картинки прозрачность, у звука громкость
	FadeIn  float64 `json:"fadeIn,omitempty"`
	FadeOut float64 `json:"fadeOut,omitempty"`
	// Удаление фона по цвету: цвет #rrggbb (пусто — выключено), допуск, мягкость края и подавление отсвета, доли. Просмотр: web/js/chroma.js
	KeyColor string  `json:"key,omitempty"`
	KeySim   float64 `json:"keySim,omitempty"`
	KeyBlend float64 `json:"keyBlend,omitempty"`
	KeySpill float64 `json:"keySpill,omitempty"`
	// Цветокоррекция, каждое значение от -1 до 1, 0 — как в файле. Просмотр: web/js/chroma.js
	ColBri  float64 `json:"cBri,omitempty"`  // яркость
	ColCon  float64 `json:"cCon,omitempty"`  // контраст
	ColMid  float64 `json:"cMid,omitempty"`  // средние тона
	ColSat  float64 `json:"cSat,omitempty"`  // насыщенность
	ColTemp float64 `json:"cTemp,omitempty"` // температура: больше нуля теплее
	ColTint float64 `json:"cTint,omitempty"` // оттенок: больше нуля в пурпурный, меньше в зелёный
	// LUT после цветокоррекции (lut.go): файл .cube и сила 0…1, без значения 1. Указатель, потому что 0 это выключенный LUT
	Lut   string   `json:"lut,omitempty"`
	LutA  *float64 `json:"lutA,omitempty"`
	Blend string   `json:"blend,omitempty"` // режим наложения, см. tlBlends; пусто: обычный
	// Размытие и тень. Длины в долях высоты кадра: σ гауссианы и смещение. Просмотр: mvFx в web/js/viewport.js
	Blur    float64 `json:"blur,omitempty"`
	ShadowA float64 `json:"shA,omitempty"` // непрозрачность тени, 0 — тени нет
	ShadowX float64 `json:"shX,omitempty"`
	ShadowY float64 `json:"shY,omitempty"`
	ShadowB float64 `json:"shB,omitempty"` // мягкость
	ShadowC string  `json:"shC,omitempty"` // цвет
	// Ключевые кадры рамки (keyframes.go). Свойство с ключами берёт значение из них, а не из X, Y, W и Rot.
	Keys *Keys `json:"kf,omitempty"`
	// Переходы на краях (transitions.go): TrIn — из соседа слева или из пустоты, TrOut — в пустоту
	TrIn  *Trans `json:"trIn,omitempty"`
	TrOut *Trans `json:"trOut,omitempty"`
	// Непрозрачность слоя, 0…1, без значения 1. Указатель, потому что 0 это невидимый слой. Ключи: Keys.O
	Op *float64 `json:"op,omitempty"`
	// Прорисовка фигуры (shapes.go): кадры seq-…-%04d.png, их число и частота. Path — готовая фигура целиком.
	Seq    string  `json:"seq,omitempty"`
	SeqN   int     `json:"seqN,omitempty"`
	SeqFps float64 `json:"seqFps,omitempty"`
	// Слой-корректировка (adjust.go): файла нет, эффекты клипа действуют на всё, что ниже
	Adj *Adj `json:"adj,omitempty"`
	// Композиция (comp.go): номер в Project.Comps вместо файла. From, Len и Speed — по её времени
	Comp int `json:"comp,omitempty"`
}

// opacity: непрозрачность без ключей
func (c Clip) opacity() float64 {
	if c.Op == nil {
		return 1
	}
	return *c.Op
}

// faded: слой где-то прозрачнее, чем в файле: по своему свойству или по ключам
func (c Clip) faded() bool { return c.opacity() < 1 || (c.Keys != nil && len(c.Keys.O) > 0) }

func (c Clip) volume() float64 {
	if c.Vol == nil {
		return 1
	}
	return *c.Vol
}

func (c Clip) cropped() bool { return c.CropL > 0 || c.CropT > 0 || c.CropR > 0 || c.CropB > 0 }

const (
	tlPhotoLen  = 5.0  // секунд, если у фото не задана длина
	tlRate      = 30.0 // кадров в секунду, если видео нет и взять её неоткуда
	tlSoundGrid = 1000 // в монтаже только со звуком сетка в миллисекунду
	tlMaxFPS    = 240
	// tlJoinGap: щель между клипами дорожки короче кадра или короче этого — стык вплотную, а не пустота.
	// Она остаётся, когда начало клипа прилипло к концу соседа и округлилось до кадра шкалы. Просмотр: mvJoins.
	tlJoinGap = 1.0 / 24
	tlAudioHz = 48000

	tlMaxBox  = 4.0  // рамка слоя не больше стольких кадров: дальше ffmpeg не хватит памяти на кадр
	tlFarOut  = 1.0  // слой может уйти за кадр целиком, но не дальше размера кадра от края (MV_FAR во вьюпорте)
	tlMaxCrop = 0.98 // сколько слоя можно срезать: что-то должно остаться
	tlMaxVol  = 2.0  // громкость не больше 200%
	tlMaxSide = 7680 // сторона холста
	tlMinSide = 16

	tlGraphInline = 2000  // граф длиннее этого передаётся файлом (spillGraph)
	tlMaxInputs   = 28000 // входы файлом не передать: это их предел в командной строке, остальное место занимают настройки кодека
)

// fit: значения из интерфейса в допустимые пределы
func (p *Project) fit() {
	p.W, p.H = fitCanvas(p.W, p.H)
	p.FPS = min(max(p.FPS, 0), tlMaxFPS)
	p.In, p.Out = max(p.In, 0), max(p.Out, 0)
	if p.Out > 0 && p.Out <= p.In {
		p.In, p.Out = 0, 0
	}
	p.fitComps()
	fitTracks(p.Tracks)
}

func fitCanvas(w, h int) (int, int) {
	if w <= 0 || h <= 0 {
		return 0, 0
	}
	// чётный размер: иначе yuv420p не собрать
	return min(max(w, tlMinSide), tlMaxSide) &^ 1, min(max(h, tlMinSide), tlMaxSide) &^ 1
}

func fitTracks(tracks []Track) {
	for t := range tracks {
		for i := range tracks[t].Clips {
			c := &tracks[t].Clips[i]
			if c.Comp != 0 {
				c.fitComp()
			}
			c.At, c.From, c.Len = max(c.At, 0), max(c.From, 0), max(c.Len, 0)
			if c.Speed <= 0 {
				c.Speed = 1
			}
			c.Speed = min(max(c.Speed, montMinSpeed), montMaxSpeed)
			if c.W > 0 && c.H > 0 {
				c.W, c.H = min(c.W, tlMaxBox), min(c.H, tlMaxBox)
				c.X = min(max(c.X, -tlFarOut-c.W), 1+tlFarOut)
				c.Y = min(max(c.Y, -tlFarOut-c.H), 1+tlFarOut)
			} else {
				c.X, c.Y, c.W, c.H = 0, 0, 0, 0
			}
			c.Rot = math.Mod(c.Rot, 360)
			c.CropL, c.CropR = tlCropPair(c.CropL, c.CropR)
			c.CropT, c.CropB = tlCropPair(c.CropT, c.CropB)
			if c.Vol != nil {
				v := min(max(*c.Vol, 0), tlMaxVol)
				c.Vol = &v
			}
			c.Denoise = noiseLevel(c.Denoise)
			c.Level = min(max(c.Level, -levelMax), levelMax)
			c.FadeIn, c.FadeOut = max(c.FadeIn, 0), max(c.FadeOut, 0)
			if c.Op != nil {
				op := min(max(*c.Op, 0), 1)
				c.Op = &op
			}
			if !tlKeyRe.MatchString(c.KeyColor) { // значение идёт в граф ffmpeg, поэтому только настоящий цвет
				c.KeyColor = ""
			}
			c.KeySim = min(max(c.KeySim, 0.001), 1)
			c.KeyBlend = min(max(c.KeyBlend, 0), 1)
			c.KeySpill = min(max(c.KeySpill, 0), 1)
			if _, ok := tlBlends[c.Blend]; !ok { // значение идёт в граф ffmpeg, поэтому только из списка
				c.Blend = ""
			}
			c.Blur, c.ShadowB = min(max(c.Blur, 0), tlMaxBlur), min(max(c.ShadowB, 0), tlMaxBlur)
			c.ShadowA = min(max(c.ShadowA, 0), 1)
			c.ShadowX, c.ShadowY = min(max(c.ShadowX, -1), 1), min(max(c.ShadowY, -1), 1)
			if !tlKeyRe.MatchString(c.ShadowC) {
				c.ShadowC = "#000000"
			}
			for _, v := range []*float64{&c.ColBri, &c.ColCon, &c.ColMid, &c.ColSat, &c.ColTemp, &c.ColTint} {
				*v = min(max(*v, -1), 1)
			}
			if c.LutA != nil {
				a := min(max(*c.LutA, 0), 1)
				c.LutA = &a
			}
			if c.Keys != nil {
				c.Keys.fit()
				if !c.Keys.any() {
					c.Keys = nil
				}
			}
			c.TrIn, c.TrOut = c.TrIn.fit(), c.TrOut.fit()
			if c.Adj != nil {
				c.fitAdj()
			}
		}
	}
}

// tlCropPair: две противоположные стороны кадрирования, вместе они не съедают весь слой
func tlCropPair(a, b float64) (float64, float64) {
	a, b = min(max(a, 0), tlMaxCrop), min(max(b, 0), tlMaxCrop)
	if over := a + b - tlMaxCrop; over > 0 {
		a, b = a-over*a/(a+b), b-over*b/(a+b)
	}
	return a, b
}

// paths: файлы проекта без повторов, в порядке появления
func (p Project) paths() []string {
	var out []string
	seen := map[int]bool{} // композиции разбираются по разу: повторы и петли ничего не добавят
	var walk func(tracks []Track)
	walk = func(tracks []Track) {
		for _, t := range tracks {
			for _, c := range t.Clips {
				switch {
				case c.Adj != nil:
				case c.Comp != 0:
					if d := p.comp(c.Comp); d != nil && !seen[c.Comp] {
						seen[c.Comp] = true
						walk(d.Tracks)
					}
				case !slices.Contains(out, c.Path):
					out = append(out, c.Path)
				}
			}
		}
	}
	walk(p.Tracks)
	return out
}

// lead: файл, по которому назван результат (leadOf)
func (p Project) lead() string { return p.leadOf(p.Tracks, map[int]string{}) }

// tlClip: клип, про файл которого уже всё известно
type tlClip struct {
	Clip
	montClip
	photo      bool
	start, end int    // границы на дорожке, в кадрах
	whole      int    // длина клипа в кадрах до меток вывода: плавность считается от неё
	head       int    // сколько кадров клипа срезала метка начала
	input      int    // номер входа ffmpeg
	tin, tout  tlEdge // переходы на краях, см. tlTransitions
	pad        int    // сколько кадров стоп-кадра в начале: на стык не хватило файла
	joinIn     bool   // на краю клипа переход: плавность он заменяет, даже если метка вывода оставила переход за кадром
	joinOut    bool
	noise      noiseProfile // шум файла, если у клипа включено «Убрать шум»
	lut        string       // временный .cube для ffmpeg с учтённой силой (tlLuts)
	cmdAt      float64      // у корректировки: секунда ролика, с которой она идёт; к ней прибавляются метки sendcmd
	sub        *tlSub       // у композиции: её содержимое
	pic, snd   string       // у композиции: метки её картинки и звука в графе
}

// video, audio: откуда цепочки клипа берут кадры и звук: вход файла или граф композиции
func (c tlClip) video() string {
	if c.sub != nil {
		return c.pic
	}
	return fmt.Sprintf("[%d:v:0]", c.input)
}

func (c tlClip) audio() string {
	if c.sub != nil {
		return c.snd
	}
	return fmt.Sprintf("[%d:a:0]", c.input)
}

// deepColor: цвет клипа считается в 16 битах. Удаление фона считается в 8, больше тут не сохранить.
func (c tlClip) deepColor() bool { return c.si.deep && c.KeyColor == "" }

// gradeDeep: коррекция считается в 16 битах. С LUT и для 8-битных файлов: крутая таблица усилила бы ошибку округления
// при переводе в RGB, и ролик вышел бы темнее просмотра. С ключами цвета нет: таблицы 16 бит слишком долго пересчитывать на ходу.
func (c tlClip) gradeDeep() bool { return c.deepColor() || (c.hasLut() && !c.Keys.gradeKeyed()) }

func (c tlClip) frames() int { return c.end - c.start }

// srcLen: сколько секунд файла реально достанется клипу. За концом файла не остаётся ничего.
func (c tlClip) srcLen() float64 {
	if c.cut <= 0 {
		return 0
	}
	return c.dur()
}

// tlRead читает сведения о файлах. Копии одного клипа не заставляют читать файл второй раз.
func tlRead(ctx context.Context, ffm string, p Project) ([][]tlClip, error) {
	known := map[string]srcInfo{}
	subs := map[int]*tlSub{}
	var read func(rows []Track) ([][]tlClip, error)
	read = func(rows []Track) ([][]tlClip, error) {
		var tracks [][]tlClip
		for _, t := range rows {
			var list []tlClip
			for _, c := range t.Clips {
				if c.Adj != nil {
					list = append(list, tlAdjClip(c))
					continue
				}
				if c.Comp != 0 {
					sub := subs[c.Comp]
					if sub == nil {
						d := p.comp(c.Comp) // есть всегда: лишнее и петли убрал fit
						inside, err := read(d.Tracks)
						if err != nil {
							return nil, err
						}
						sub = tlSubOf(*d, inside)
						subs[c.Comp] = sub
					}
					list = append(list, tlCompClip(c, sub))
					continue
				}
				si, ok := known[c.Path]
				if !ok {
					si = probe(ctx, ffm, c.Path)
					if si.video && si.audio {
						si.last = lastFrame(ctx, ffm, c.Path, si.dur, si.start)
					}
					known[c.Path] = si
				}
				if !si.video && !si.audio {
					return nil, errT("mont.unreadable", filepath.Base(c.Path))
				}
				item, err := tlPrepare(c, si)
				if err != nil {
					return nil, err
				}
				list = append(list, item)
			}
			tracks = append(tracks, list)
		}
		return tracks, nil
	}
	return read(p.Tracks)
}

// tlPrepare определяет, какой кусок файла берёт клип. У фото нет ни скорости, ни реверса, есть только время показа.
func tlPrepare(c Clip, si srcInfo) (tlClip, error) {
	switch c.Part {
	case "v":
		si.audio = false
	case "a":
		si.video = false
	}
	item := tlClip{Clip: c, montClip: montClip{path: c.Path, si: si}}
	if imageExt[strings.ToLower(filepath.Ext(c.Path))] {
		item.photo, item.Speed, item.Reverse = true, 1, false
		if item.si.matrix != "" { // картинки с YUV внутри (WebP) браузер читает как BT.601 при любом размере
			item.si.matrix = "smpte170m"
		}
		item.si.dur = c.Len
		if item.si.dur <= 0 {
			item.si.dur = tlPhotoLen
		}
		item.cut = item.si.dur
		return item, nil
	}
	if c.Len <= 0 && si.dur <= 0 {
		return tlClip{}, errT("mont.noLength", filepath.Base(c.Path))
	}
	item.from, item.cut = c.From, c.Len
	if c.Len <= 0 {
		item.cut = si.dur - c.From
	}
	return item, nil
}

// tlFirst: самый ранний подходящий клип самой нижней дорожки, где такой есть
func tlFirst(tracks [][]tlClip, fits func(tlClip) bool) (tlClip, bool) {
	for _, list := range tracks {
		var best tlClip
		found := false
		for _, c := range list {
			if fits(c) && (!found || c.At < best.At) {
				best, found = c, true
			}
		}
		if found {
			return best, true
		}
	}
	return tlClip{}, false
}

// tlCanvas: размер кадра и частота результата. Фото частоту не задают, у них она ничего не значит.
func tlCanvas(tracks [][]tlClip, p Project) (w, h int, fps float64) {
	fps = tlRate
	if v := tlVideoRate(tracks); v > 0 {
		fps = v
	}
	lead, ok := tlFirst(tracks, func(c tlClip) bool { return c.si.video && !c.photo })
	if !ok {
		lead, ok = tlFirst(tracks, func(c tlClip) bool { return c.si.video })
	}
	if !ok {
		return 0, 0, tlSoundGrid
	}
	w, h = lead.size()
	if p.W > 0 {
		w, h = p.W, p.H
	}
	if p.FPS > 0 {
		fps = p.FPS
	}
	return w, h, fps
}

// tlVideoRate: частота первого видео, 0 — видео нет или она неизвестна. Композиция из одних картинок частоту не задаёт.
func tlVideoRate(tracks [][]tlClip) float64 {
	lead, ok := tlFirst(tracks, func(c tlClip) bool { return c.si.video && !c.photo && (c.sub == nil || c.si.fps > 0) })
	if !ok {
		return 0
	}
	return min(max(lead.si.fps, 0), tlMaxFPS)
}

// tlPlace ставит клипы на сетку кадров. Если клипы одной дорожки заехали друг на друга, ранний обрывается там, где начался поздний.
// Если между ними щель меньше кадра (tlJoinGap), ранний тянется до позднего последним кадром: иначе в стыке мелькал чёрный кадр.
func tlPlace(tracks [][]tlClip, fps float64) ([][]tlClip, int) {
	frame := func(sec float64) int { return int(sec*fps + 0.5) }
	var out [][]tlClip
	total := 0
	for _, list := range tracks {
		list = slices.Clone(list)
		slices.SortStableFunc(list, func(a, b tlClip) int { return cmp.Compare(a.At, b.At) })
		var kept []tlClip
		for i, c := range list {
			c.start = frame(c.At)
			c.end = frame(c.At + c.srcLen()/c.Speed)
			if i+1 < len(list) {
				next := list[i+1].At
				c.end = min(c.end, frame(next))
				if gap := next - (c.At + c.srcLen()/c.Speed); gap > 0 && gap < max(1/fps, tlJoinGap) {
					c.end = frame(next)
				}
			}
			if c.end > c.start {
				c.whole = c.end - c.start
				kept = append(kept, c)
				if c.Adj == nil {
					total = max(total, c.end)
				}
			}
		}
		out = append(out, kept)
	}
	tlAdjTrim(out, total)
	for t, list := range out { // по целому монтажу: после tlCut сосед и сам переход уже могли уйти
		full := slices.Clone(list)
		tlTransitions([][]tlClip{full}, fps)
		for i := range list {
			out[t][i].joinIn, out[t][i].joinOut = full[i].tin.n > 0, full[i].tout.n > 0
		}
	}
	return out, total
}

// tlRange оставляет от монтажа кусок между метками: лишние клипы не попадают во входы, крайние начинаются и кончаются на метке.
// Кадры до метки начала никто не считает, поэтому короткая область из длинного монтажа собирается быстро.
func tlRange(tracks [][]tlClip, p Project, fps float64, total int) ([][]tlClip, int, error) {
	if p.In <= 0 && p.Out <= 0 {
		return tracks, total, nil
	}
	a, b := int(p.In*fps+0.5), total
	if p.Out > 0 {
		b = min(b, max(int(p.Out*fps+0.5), a+1))
	}
	out, found := tlCut(tracks, fps, a, b)
	if !found {
		return nil, 0, errT("mont.rangeEmpty")
	}
	return out, b - a, nil
}

// tlCut оставляет от дорожек кадры от a до b. found: осталось ли хоть что-нибудь.
func tlCut(tracks [][]tlClip, fps float64, a, b int) (out [][]tlClip, found bool) {
	for _, list := range tracks {
		var kept []tlClip
		for _, c := range list {
			lo, hi := max(c.start, a), min(c.end, b)
			if hi <= lo {
				continue
			}
			length := c.srcLen()
			skip := float64(lo-c.start) / fps * c.Speed // сколько секунд файла осталось до метки начала
			rest := float64(int((c.At+length/c.Speed)*fps+0.5)-hi) / fps * c.Speed
			switch {
			case c.photo:
				c.cut = float64(hi-lo) / fps
				c.si.dur = c.cut
			case c.Reverse: // кадры идут от конца куска: до метки начала лежит его конец, после метки конца его начало
				end := c.from + length - skip
				c.cut = max(length-skip-rest, c.Speed/fps)
				c.from = max(end-c.cut, 0) // при скорости последний кадр бывает неполным: держится конец куска, а не начало
			default:
				c.from += skip
				c.cut = max(length-skip, c.Speed/fps)
			}
			c.head = lo - c.start
			c.start, c.end = lo-a, hi-a
			kept = append(kept, c)
			found = true
		}
		out = append(out, kept)
	}
	return out, found
}

// tlOffset: с какой секунды дорожек начинается результат: метка начала на сетке кадров, как в tlRange
func tlOffset(p Project, fps float64) float64 {
	if p.In <= 0 && p.Out <= 0 {
		return 0
	}
	return float64(int(p.In*fps+0.5)) / fps
}

// timelineInfo: всё, что нужно buildArgs, чтобы собрать проект в формат f
func timelineInfo(ctx context.Context, ffm string, p Project, f Format) (srcInfo, error) {
	p.fit()
	tracks, err := tlRead(ctx, ffm, p)
	if err != nil {
		return srcInfo{}, err
	}
	if f.Kind != "anim" { // гифке и кадру звук не нужен
		if err := tlNoise(ctx, ffm, tracks, map[*tlSub]bool{}); err != nil {
			return srcInfo{}, err
		}
	}
	si, err := tlPlan(tracks, p, f)
	if strings.Contains(si.graph, tlUntag) && !knowsAlphaMode(ffm) {
		si.graph = strings.ReplaceAll(si.graph, ","+tlUntag, "")
	}
	return si, err
}

// tlUntag: premultiply помечает кадры «цвет умножен на прозрачность», и пометка остаётся, даже когда прозрачности уже нет. Слой с тенью
// или прозрачностью поверх такого клипа ffmpeg складывал с ним как умноженный: тень заливала весь кадр. Снимается перед форматом без прозрачности.
// Именно straight: с unspecified ffmpeg всё равно согласует вход под «умноженный» и делит цвет верхнего слоя пополам.
const tlUntag = "setparams=alpha_mode=straight"

var alphaModes sync.Map // путь и время ffmpeg → bool

// knowsAlphaMode: старые сборки ffmpeg такой пометки не ставят и параметра не знают
func knowsAlphaMode(ffm string) bool {
	key, _ := fileKey(ffm)
	if v, ok := alphaModes.Load(key); ok {
		return v.(bool)
	}
	out, _ := runQuiet(ffm, 15*time.Second, "-hide_banner", "-h", "filter=setparams")
	known := strings.Contains(string(out), "alpha_mode")
	alphaModes.Store(key, known)
	return known
}

// tlNoise измеряет шум файлов, у клипов которых включено «Убрать шум»
func tlNoise(ctx context.Context, ffm string, tracks [][]tlClip, seen map[*tlSub]bool) error {
	for _, list := range tracks {
		for i := range list {
			c := &list[i]
			if c.sub != nil && !seen[c.sub] {
				seen[c.sub] = true
				if err := tlNoise(ctx, ffm, c.sub.tracks, seen); err != nil {
					return err
				}
			}
			if c.Denoise == 0 || !c.si.audio {
				continue
			}
			var err error
			if c.noise, err = noiseOf(ctx, ffm, c.Path); err != nil {
				return errT("mont.unreadable", filepath.Base(c.Path))
			}
		}
	}
	return nil
}

// tlBuild: то, что у всего графа общее, вместе с вложенными композициями
type tlBuild struct {
	fps      float64
	deep     bool // весь монтаж считается в 10 битах, композиции тоже
	inputs   []string
	n        int // входов
	size     int // сколько места они займут в командной строке
	subs     int // вставок композиций
	graph    []string
	reversed []montClip
}

// reverseRAM: хватит ли памяти на реверс вместе с тем, что уже набралось в других частях графа
func (b *tlBuild) reverseRAM(tracks [][]tlClip) error {
	had := len(b.reversed)
	for _, list := range tracks {
		for _, c := range list {
			if c.Reverse {
				b.reversed = append(b.reversed, c.montClip)
			}
		}
	}
	if had > 0 && len(b.reversed) == had {
		return nil
	}
	return checkReverseRAM(b.reversed, 1)
}

// take заводит входы тем клипам, которые что-то дают результату. Композиции собираются здесь же, их граф идёт раньше внешнего.
func (b *tlBuild) take(tracks [][]tlClip, w, h int, wide, wantV, wantA bool) error {
	for t := range tracks {
		for i := range tracks[t] {
			c := &tracks[t][i]
			v, a := wantV && c.si.video, wantA && c.si.audio
			if !v && !a && !(wantV && c.Adj != nil) {
				continue
			}
			if c.sub != nil {
				if err := b.comp(c, wide || c.wide(w, h), v, a); err != nil {
					return err
				}
				continue
			}
			c.input = b.n
			b.n++
			in := tlInput(*c, b.fps)
			b.inputs = append(b.inputs, in...)
			if b.size += cmdLen(in); b.size > tlMaxInputs { // сразу: вложенные композиции умножают клипы друг на друга
				return errT("mont.tooMany")
			}
		}
	}
	return nil
}

// tlPlan собирает входы и граф. На выходе те же метки [v] и [a], что у montPlan.
func tlPlan(tracks [][]tlClip, p Project, f Format) (srcInfo, error) {
	w, h, fps := tlCanvas(tracks, p)
	tracks, total := tlPlace(tracks, fps)
	if total == 0 {
		return srcInfo{}, errT("mont.noClips")
	}
	still := 0
	if p.still { // один кадр: вместе с переходом, внутри которого он стоит
		at := int(p.In*fps + 0.5)
		lo, hi := tlSpan(tracks, fps, at, at+1)
		p.In, p.Out, still = float64(lo)/fps, float64(hi)/fps, at-lo
	}
	tracks, total, err := tlRange(tracks, p, fps, total)
	if err != nil {
		return srcInfo{}, err
	}
	tlTransitions(tracks, fps)
	var anyAudio, anyVideo, alpha, deep, hdr, seenVideo bool
	gamut := ""
	keep := tlKeepsAlpha(f)
	var first string
	for _, list := range tracks {
		for _, c := range list {
			if first == "" && c.Adj == nil {
				if first = c.path; c.sub != nil {
					first = p.leadOf([]Track{{Clips: []Clip{c.Clip}}}, map[int]string{})
				}
			}
			anyAudio = anyAudio || c.si.audio
			anyVideo = anyVideo || c.si.video
			alpha = alpha || c.clear(keep)
			deep = deep || (c.si.video && c.si.deep)
			if c.si.video && c.Adj == nil {
				hdr = hdr || c.si.hdr
				if !c.photo { // общая для всех видео, иначе обычная
					if !seenVideo {
						gamut = c.si.gamut
					} else if gamut != c.si.gamut {
						gamut = ""
					}
					seenVideo = true
				}
			}
		}
	}
	if first == "" { // одни пустые композиции
		return srcInfo{}, errT("mont.noClips")
	}
	b := &tlBuild{fps: fps, deep: deep}
	wantV, wantA := !f.audioOnly(), anyAudio && f.Kind != "gif" && f.Kind != "anim"
	if wantV && !anyVideo {
		return srcInfo{}, errT("mont.noVideo", filepath.Base(first))
	}
	if !wantV && !anyAudio {
		return srcInfo{}, errT("mont.noAudio", filepath.Base(first))
	}
	if wantV {
		if err := b.reverseRAM(tracks); err != nil {
			return srcInfo{}, err
		}
	}

	if wantV {
		adj, err := tlAdjPrep(tracks, w, h, fps, deep)
		if err != nil {
			return srcInfo{}, err
		}
		// Прозрачности в файле не будет: слои ложатся на чёрное, как в просмотре. Иначе кодек просто отбросил бы её, и полупрозрачное
		// над пустотой (тень, край текста, ProRes 4444) вышло бы сплошным. GIF прозрачность хранит, но без полутонов.
		if !keep && f.Kind != "anim" && (adj || f.Kind != "gif") {
			alpha = false
		}
	}

	si := srcInfo{w: w, h: h, fps: fps, still: still, video: wantV, audio: wantA, dur: float64(total) / fps, alpha: wantV && (alpha || p.glass), hdr: hdr, gamut: gamut}
	if err := b.take(tracks, w, h, false, wantV, wantA); err != nil {
		return srcInfo{}, err
	}
	si.inputs = b.inputs
	inputs, graph := b.n, b.graph
	if wantV {
		if err := tlLuts(tracks); err != nil {
			return srcInfo{}, err
		}
		graph = append(graph, tlVideoGraph(tracks, w, h, fps, total, si.alpha, deep, keep, "", false)...)
	}
	if wantA && p.glass {
		graph = append(append(graph, tlAudioGraph(tracks, fps, total, "_")...), "[a_]anull[a]")
	} else if wantA {
		graph = append(graph, tlAudioGraph(tracks, fps, total, "")...)
	}
	si.graph = strings.Join(graph, ";")
	if p.Subs != nil && wantV {
		had := len(si.inputs)
		if err := subsPlan(&si, *p.Subs, f, tlOffset(p, fps), inputs); err != nil {
			return srcInfo{}, err
		}
		if len(si.inputs) > had { // дорожка .srt заняла вход
			inputs++
		}
		if err := subsEmojiPlan(&si, *p.Subs, fps, tlOffset(p, fps), inputs); err != nil {
			return srcInfo{}, err
		}
	}
	if cmdLen(si.inputs) > tlMaxInputs {
		return srcInfo{}, errT("mont.tooMany")
	}
	return si, nil
}

// cmdLen: сколько символов займут аргументы в командной строке, с запасом на кавычки и пробелы
func cmdLen(args []string) int {
	n := 0
	for _, a := range args {
		n += utf8.RuneCountInString(a) + 3
	}
	return n
}

// spillGraph: граф длиннее tlGraphInline уходит в файл: в Windows командная строка не длиннее 32 тысяч символов.
// clean убирает этот файл. Короткий граф остаётся в команде: так его видно в логе, и старый ffmpeg его поймёт.
func spillGraph(args []string) (out []string, clean func(), err error) {
	clean = func() {}
	at := slices.Index(args, "-filter_complex")
	if at < 0 || at+1 >= len(args) || len(args[at+1]) <= tlGraphInline {
		return args, clean, nil
	}
	f, err := os.CreateTemp("", "konvertor-graph-*.txt")
	if err != nil {
		return nil, clean, err
	}
	name := f.Name()
	clean = func() { os.Remove(name) }
	_, err = f.WriteString(args[at+1])
	if e := f.Close(); err == nil {
		err = e
	}
	if err != nil {
		clean()
		return nil, func() {}, err
	}
	out = slices.Clone(args)
	out[at], out[at+1] = "-/filter_complex", name
	return out, clean, nil
}

func secs(v float64) string { return strconv.FormatFloat(v, 'f', 6, 64) }

func rateStr(fps float64) string { return strconv.FormatFloat(fps, 'f', 3, 64) }

func tlInput(c tlClip, fps float64) []string {
	var a []string
	if c.Adj != nil { // маска: один кадр, дальше его держит tpad
		return append(a, "-framerate", rateStr(fps), "-i", c.path)
	}
	if c.si.decoder != "" {
		a = append(a, "-c:v", c.si.decoder)
	}
	// прорисовка: кадры с метки начала вывода (номером кадра, без поиска), последний держит tpad в цепочке клипа
	if skip := int(float64(c.head)/fps*c.SeqFps + 1e-6); c.photo && c.Seq != "" && c.SeqFps > 0 && skip < c.SeqN && shapeSeqOK(c.Seq, c.SeqN) {
		return append(a, "-framerate", rateStr(c.SeqFps), "-start_number", strconv.Itoa(skip), "-t", secs(c.cut), "-i", shapeSeqInput(c.Seq))
	}
	if c.photo {
		return append(a, "-loop", "1", "-framerate", rateStr(fps), "-t", secs(c.cut), "-i", c.path)
	}
	lead := c.lead(fps)
	h := c.hold(fps)
	if ss := c.from - lead - h.back; ss > 0 {
		a = append(a, "-ss", secs(ss))
	}
	return append(a, "-t", secs(h.read), "-i", c.path)
}

// tlVideoGraph: у каждой дорожки своя склейка, потом они ложатся друг на друга.
// Нижняя занимает всё время, пустоты в ней чёрные (прозрачные, если в монтаже есть слой с прозрачностью).
// Верхняя начинается со своего первого клипа и заканчивается с последним: вне их overlay отдаёт то, что ниже.
// tag: приставка меток у вложенной композиции, у внешнего монтажа её нет. Слои называются tag + номер.
// wide: композиции нужен цвет без огрубления (tlClip.wide).
func tlVideoGraph(tracks [][]tlClip, w, h int, fps float64, total int, alpha, deep, keep bool, tag string, wide bool) []string {
	layers, result := tlLayers(tracks, h, alpha), "[v"+tag+"]"
	if len(layers) == 0 { // композиция, в нужном куске которой пусто
		layers = []tlLayer{{}}
	}
	// корректировка в формат без прозрачности: прозрачный нижний слой ложится на чёрное (tlPlan)
	if !alpha && len(layers) > 0 && slices.ContainsFunc(layers[0].clips, func(c tlClip) bool { return c.si.alpha }) {
		layers = slices.Insert(layers, 0, tlLayer{})
	}
	// одна непрозрачная дорожка формат не трогает: 10 бит исходника доходят до результата как в обычной склейке
	mainFmt, upperFmt := "", "yuva420p"
	if deep {
		upperFmt = "yuva444p10le"
	} else if wide {
		upperFmt = "yuva444p"
	}
	if alpha {
		mainFmt = upperFmt
	} else if len(layers) > 1 {
		mainFmt = "yuv420p"
		if deep {
			mainFmt = "yuv444p10le"
		}
	}
	exact := alpha && deep // сводит tlOver10
	var graph []string
	under := ""
	for n, lay := range layers {
		l := tag + strconv.Itoa(n)
		if lay.adj {
			next := "[o" + l + "]"
			if n == len(layers)-1 {
				next = result
			}
			graph = append(graph, tlAdjGraph(lay.clips, under, next, l, w, h, fps, mainFmt, alpha, deep)...)
			under = next
			continue
		}
		layer, blend := lay.clips, tlBlends[lay.blend]
		bottom := n == 0
		bg, pix := "black@0", upperFmt
		if bottom {
			pix = mainFmt
			if !alpha {
				bg = "black"
			}
		}
		var join []string
		seq := 0
		name := func(s string) string {
			seq++
			return fmt.Sprintf("[%s%s_%d]", s, l, seq)
		}
		empty := func(n int) string { // пустой кусок: фон дорожки
			label := name("g")
			chain := []string{fmt.Sprintf("color=c=%s:s=%dx%d:r=%s", bg, w, h, rateStr(fps))}
			if h >= hdLines {
				chain = append(chain, "setparams=colorspace=bt709")
			}
			if pix != "" {
				chain = append(chain, "format="+pix)
			}
			graph = append(graph, strings.Join(append(chain, fmt.Sprintf("trim=end_frame=%d", n)), ",")+label)
			return label
		}
		// Где фон прозрачный, переход считается на цвете, умноженном на прозрачность: xfade смешивает плоскости порознь, и слой,
		// уходящий в пустоту, темнел бы дважды, цветом и прозрачностью.
		xfade := func(a, b, kind string, d, off int) string {
			label, tail := name("x"), ""
			if bg != "black" {
				full := "yuva444p"
				if deep {
					full += "10le"
				}
				on := func(from int) string {
					return fmt.Sprintf("premultiply=inplace=1:enable='between(t,%s,%s)'", secs((float64(from)-0.5)/fps), secs((float64(from+d)+0.5)/fps))
				}
				from, to := name("y"), name("y")
				graph = append(graph, a+"format="+full+","+on(off)+from, b+"format="+full+","+on(0)+to)
				a, b, tail = from, to, ",un"+on(off)+",format="+pix
			}
			if kind == "fadeblack" || kind == "fadewhite" {
				before, after := tlFadeLevel(kind, off, d, fps)
				from, to := name("y"), name("y")
				graph = append(graph, a+before+from, b+tlFadeFirst(kind, d, fps)+to)
				a, b, tail = from, to, ","+after+tail // сдвиг яркости снимается до деления цвета обратно
			}
			graph = append(graph, fmt.Sprintf("%s%sxfade=transition=%s:duration=%s:offset=%s%s%s", a, b, kind, secs(float64(d)/fps), secs(float64(off)/fps), tail, label))
			return label
		}
		// run: длина последнего куска склейки в кадрах; клипы со стыком-переходом сливаются в один кусок
		pos, first, run := 0, 0, 0
		for _, c := range layer {
			if !c.si.video {
				continue
			}
			if !bottom && blend == "" && !exact && len(join) == 0 {
				pos, first = c.start, c.start
			}
			if c.start > pos {
				join = append(join, empty(c.start-pos))
			}
			label := name("c")
			graph = append(graph, c.video()+tlClipChain(c, w, h, fps, pix, bg, bottom && !keep)+label)
			n := c.shown()
			if c.tin.n > 0 && !c.tin.cut {
				label = xfade(empty(c.tin.n), label, c.tin.kind, c.tin.n, 0)
			}
			if last := len(join) - 1; c.tin.cut && last >= 0 {
				d := c.tin.span()
				join[last] = xfade(join[last], label, c.tin.kind, d, run-d)
				run += n - d
			} else {
				join = append(join, label)
				run = n
			}
			if c.tout.n > 0 && !c.tout.cut {
				last := len(join) - 1
				join[last] = xfade(join[last], empty(c.tout.n), c.tout.kind, c.tout.n, run-c.tout.n)
			}
			pos = c.end
		}
		if (bottom || blend != "" || exact) && pos < total { // blend и maskedmerge ждут кадры обоих входов, поэтому такой слой идёт всю длину монтажа
			join = append(join, empty(total-pos))
		}
		out := "[t" + l + "]"
		if len(layers) == 1 {
			out = result
		}
		concat := fmt.Sprintf("%sconcat=n=%d:v=1:a=0", strings.Join(join, ""), len(join))
		if first > 0 {
			concat += fmt.Sprintf(",setpts=PTS+%s/TB", secs(float64(first)/fps))
		}
		graph = append(graph, concat+out)
		if bottom {
			under = out
			continue
		}
		next := "[o" + l + "]"
		if n == len(layers)-1 {
			next = result
		}
		if blend != "" {
			rgb := "format=gbrp"
			if deep {
				rgb = "format=gbrp10le"
			}
			if blend == "addition" && alpha {
				graph = append(graph, tlLightGraph(under, out, next, l, upperFmt, rgb)...)
				under = next
				continue
			}
			base, top := "[u"+l+"]", "[m"+l+"]"
			graph = append(graph, tlBlendGraph(under, out, base, top, l, upperFmt, rgb, blend)...)
			under, out = base, top
		}
		if exact { // время — номер кадра, как в tlAdjGraph: разошедшиеся метки добавили бы лишние кадры
			tb := "settb=1/" + rateStr(fps) + ",setpts=N,"
			graph = append(graph, tlOver10(under+tb, out+tb, l)+",settb=AVTB"+next)
		} else {
			graph = append(graph, under+out+"overlay=format=auto:eof_action=pass"+next)
		}
		under = next
	}
	if last := len(graph) - 1; h >= hdLines && tag == "" { // цвет вложенной композиции переведёт внешний монтаж
		graph[last] = strings.TrimSuffix(graph[last], "[v]") + "," + tlColorOut(alpha, deep) + "[v]"
	}
	return graph
}

// tlBlends: режимы наложения: значение mix-blend-mode в просмотре → режим фильтра blend. Числа совпадают по формулам,
// проверка в TestTimelineBlend. Названия overlay и hardlight у ffmpeg поменяны местами относительно CSS: так и надо.
// soft-light нет: формула ffmpeg считает совсем другое (0xE0 поверх 0x60: 216 против 142 в браузере).
var tlBlends = map[string]string{
	"":             "",
	"screen":       "screen",
	"plus-lighter": "addition",
	"lighten":      "lighten",
	"multiply":     "multiply",
	"darken":       "darken",
	"overlay":      "hardlight",
	"hard-light":   "overlay",
	"difference":   "difference",
}

type tlLayer struct {
	clips []tlClip
	blend string
	adj   bool // корректировки одной дорожки, меняют всё, что ниже
}

// tlLayers: слои графа снизу вверх. Клипы одной дорожки во времени не пересекаются, поэтому клипы с разными режимами
// можно разнести по отдельным слоям. Под самым нижним режимом лежит пустой слой: режим считается от чёрного кадра, как в просмотре.
func tlLayers(tracks [][]tlClip, h int, alpha bool) []tlLayer {
	var layers []tlLayer
	for _, list := range tracks {
		var modes []string
		for _, c := range list {
			if c.si.video && !slices.Contains(modes, c.Blend) {
				modes = append(modes, c.Blend)
			}
		}
		slices.Sort(modes) // обычный режим первым
		for _, m := range modes {
			var clips []tlClip
			for _, c := range list {
				if c.si.video && c.Blend == m {
					clips = append(clips, c)
				}
			}
			layers = append(layers, tlLayer{clips: clips, blend: m})
		}
		layers = append(layers, tlAdjLayers(list, h, alpha)...)
	}
	if len(layers) > 0 && (layers[0].blend != "" || layers[0].adj) {
		layers = slices.Insert(layers, 0, tlLayer{})
	}
	return layers
}

// tlBlendGraph: слой top смешивается с тем, что под ним. У blend нет прозрачности, поэтому его результат берёт
// прозрачность слоя и обычным overlay ложится на нижнее: вне рамки и в плавности слоя видно нижнее как есть.
// Формат перед split и scale на ветках обязательны: у split на всех выходах один формат, и без них ffmpeg мог перевести
// весь слой в gbrp ещё до split, а тогда alphaextract падает. Какой выход победит, зависит от остального графа (в PNG падало, в MP4 нет).
func tlBlendGraph(under, top, base, out, l, pix, rgb, mode string) []string {
	name := func(s string) string { return "[" + s + l + "]" }
	if mode != "addition" {
		return []string{
			under + "split=2" + base + name("ub"),
			top + "format=" + pix + ",split=2" + name("ta") + name("tb"),
			name("ub") + "scale," + rgb + name("uc"),
			name("ta") + "scale," + rgb + name("tc"),
			name("tc") + name("uc") + "blend=all_mode=" + mode + name("bl"),
			name("tb") + "alphaextract" + name("am"),
			name("bl") + name("am") + "alphamerge" + out,
		}
	}
	// plus-lighter складывает слой, уже ослабленный прозрачностью, поэтому разбавлять сумму ещё раз нельзя
	white := 255
	if strings.Contains(rgb, "10") {
		white = 1023
	}
	g := []string{under + "split=2" + base + name("ub"), name("ub") + "scale," + rgb + name("uc")}
	g = append(g, tlWeakGraph(top, name("tc"), name("tb"), name("t"), pix, rgb)...)
	return append(g,
		name("tc")+name("uc")+"blend=all_mode=addition"+name("bl"),
		name("tb")+fmt.Sprintf(`lut=c0=if(gt(val\,0)\,%d\,0)`, white)+name("am"),
		name("bl")+name("am")+"alphamerge"+out)
}

// tlWeakGraph: слой in без прозрачности: color — цвет, умноженный на неё, mask — она сама. id отличает метки внутри.
// Фильтр premultiply тут не годится: он помечает поток как «умноженный», и новый ffmpeg ниже по графу сам делит цвет обратно.
func tlWeakGraph(in, color, mask, id, pix, rgb string) []string {
	n := func(s string) string { return "[" + s + strings.Trim(id, "[]") + "]" }
	return []string{
		in + "format=" + pix + ",split=2" + n("wa") + n("wb"),
		n("wa") + "scale," + rgb + n("wc"),
		n("wb") + "alphaextract,split=2" + mask + n("wd"),
		n("wd") + "scale," + rgb + n("we"),
		n("wc") + n("we") + "blend=all_mode=multiply" + color,
	}
}

// tlOver10: слой top поверх under в 10 битах, когда прозрачны оба. Свой overlay для этого у ffmpeg есть, но цвет там, где под слоем
// не сплошное, он делит на 255 вместо 1023: полупрозрачное над пустотой выходило вчетверо темнее. Здесь то же сведение через маску:
// нижнее умножено на свою прозрачность, у верхнего она в маске. Считается в RGB, прозрачность отдельно, как в tlLightGraph:
// фильтр premultiply помечает поток «умноженным», и новый ffmpeg сам умножил бы соседние входы ещё раз. Оба входа идут кадр в кадр одинаковой длины.
func tlOver10(under, top, id string) string {
	n := func(s string) string { return "[" + s + id + "]" }
	const pix, rgb = "yuva444p10le", "gbrp10le"
	parts := func(in, color, a1, a2 string) string { // цвет, прозрачность тремя каналами и она же одним
		return in + "format=" + pix + ",split=2" + n(color+"x") + n(color+"y") + ";" + n(color+"x") + "scale,format=" + rgb + n(color) + ";" +
			n(color+"y") + "alphaextract,format=gray10le,split=2" + n(a1+"x") + n(a2) + ";" + n(a1+"x") + "scale,format=" + rgb + n(a1) + ";"
	}
	return parts(top, "qt", "qm", "qa") + parts(under, "qu", "qp", "qb") +
		n("qu") + n("qp") + "blend=all_mode=multiply" + n("qw") + ";" +
		n("qw") + n("qt") + n("qm") + "maskedmerge" + n("qr") + ";" +
		n("qb") + n("qa") + "blend=all_mode=screen,split=2" + n("qs") + n("qz") + ";" +
		n("qs") + "scale,format=" + rgb + n("qd") + ";" +
		n("qr") + n("qd") + "blend=all_mode=divide" + n("qv") + ";" +
		n("qv") + n("qz") + "alphamerge,scale,format=" + pix
}

// tlLightGraph: plus-lighter в монтаже с прозрачностью. Складываются цвет, умноженный на прозрачность, и сама прозрачность:
// на прозрачном слой остаётся собой, на непрозрачном светит.
func tlLightGraph(under, top, out, l, pix, rgb string) []string {
	n := func(s string) string { return "[" + s + l + "]" }
	g := tlWeakGraph(top, n("tc"), n("ta"), n("t"), pix, rgb)
	g = append(g, tlWeakGraph(under, n("uc"), n("ua"), n("u"), pix, rgb)...)
	return append(g,
		n("tc")+n("uc")+"blend=all_mode=addition"+n("sc"),
		n("ta")+n("ua")+"blend=all_mode=addition,split=2"+n("sa")+n("sb"),
		n("sb")+"scale,"+rgb+n("sd"),
		n("sc")+n("sd")+"blend=all_mode=divide"+n("sq"), // цвет обратно к обычному виду
		n("sq")+n("sa")+"alphamerge,scale,format="+pix+out)
}

// tlClipChain: кадры одного клипа: нужный размер и частота, реверс, скорость и точная длина.
// Картинка в файле бывает короче звука: последний кадр держится, иначе следующий клип приехал бы раньше времени.
// flat: под клипом ничего нет, а формат не хранит прозрачность, поэтому вырезанное становится чёрным.
func tlClipChain(c tlClip, w, h int, fps float64, pix, bg string, flat bool) string {
	var chain []string
	keyed, graded := c.KeyColor != "", c.graded()
	deep := c.deepColor()
	if c.si.matrix != "" { // до всех переводов в RGB
		chain = append(chain, matrixTag(c.si.matrix))
	}
	chain = append(chain, c.held(fps)...) // до всего, что смотрит на время кадра
	if keyed {
		chain = append(chain, c.keyChain()...)
	}
	if graded { // после удаления фона: ключ смотрит на цвета файла, как в просмотре
		chain = append(chain, tlGradeChain(c, fps, c.gradeDeep())...)
	}
	// ключи кадрирования тоже требуют слоя с прозрачностью: полосы встают с точностью до точки, без огрубления цвета 4:2:0
	fx := c.Blur > 0 || c.ShadowA > 0 || c.Keys.fxKeyed() || c.Keys.cropKeyed()
	if keyed && flat && !fx { // с эффектами чёрное подставляется после них
		chain = append(chain, "format=yuva444p", "premultiply=inplace=1", tlUntag)
	}
	faded := c.faded()
	if (keyed || graded || fx || faded) && pix == "" {
		pix = "yuv420p"
		if deep {
			pix = "yuv444p10le"
		}
	}
	// Эффекты считаются на слое с прозрачностью размером с кадр, а нужный формат и фон появляются после них
	work, boxBg := pix, bg
	if fx {
		work, boxBg = "yuva444p", "black@0"
		if deep {
			work = "yuva444p10le"
		}
	}
	if work != "" {
		chain = append(chain, "format="+work)
	}
	chain = append(chain, "setpts=PTS-STARTPTS")
	box := c.Clip
	anim := c.Keys.moves() || c.Keys.cropKeyed() // слой с ключами кадрирования собирается так же, как с ключами рамки
	if cw, ch := c.size(); box.W <= 0 && (box.Rot != 0 || box.cropped() || fx || anim) && cw > 0 && ch > 0 {
		box.X, box.Y, box.W, box.H = tlFitBox(cw, ch, w, h)
	}
	anim = anim && box.W > 0
	room := 0
	if fx {
		room = tlRoom(c, box, w, h, anim)
	}
	// под прозрачным у композиции лежит чёрное: без premultiply масштаб и поворот подмешали бы его к краям
	cw, ch := c.size()
	soft := c.sub != nil && (anim || box.W > 0 || cw != w || ch != h)
	if soft {
		full := "yuva444p"
		if deep {
			full += "10le"
		}
		chain = append(chain, "format="+full, "premultiply=inplace=1")
	}
	unsoft := func() {
		if soft {
			chain = append(chain, "unpremultiply=inplace=1", "format="+work)
		}
	}
	var layer kfLayer
	if anim { // место на кадре ставится позже, на каждом кадре клипа
		var prep []string
		prep, layer = kfPrep(c, box, w, h, room, fps, boxBg)
		chain = append(chain, prep...)
	} else if box.W > 0 {
		chain = append(chain, tlBoxChain(tlGrow(box, w, h, room), w+2*room, h+2*room, boxBg)...)
	} else if cw != w || ch != h {
		chain = append(chain, fmt.Sprintf("scale=%d:%d:force_original_aspect_ratio=decrease,pad=%d:%d:(ow-iw)/2:(oh-ih)/2:color=%s", w, h, w, h, boxBg))
	}
	if !anim {
		unsoft()
	}
	late := anim || c.Keys.fxKeyed() // эффекты с ключами считаются после выбора кадров клипа: у них время в кадрах клипа
	effects := func() {
		chain = append(chain, tlFxChain(c, w, h, room, fps, work, !anim && box.W > 0)...)
		if bg == "black" { // под слоем ничего нет: прозрачное становится чёрным
			chain = append(chain, "premultiply=inplace=1", tlUntag)
		}
		chain = append(chain, "format="+pix)
	}
	if fx && !late {
		effects()
	}
	rate := rateStr(fps)
	chain = append(chain, "setsar=1")
	chain = append(chain, "fps="+rate)
	if c.Reverse {
		chain = append(chain, "reverse")
	}
	if c.Speed != 1 {
		chain = append(chain, tlSpeed(c.Speed, c.lead(fps), rate)...)
	}
	pad := ""
	if c.pad > 0 { // начало стыка, на которое не хватило файла
		pad = "start_mode=clone:start_duration=" + secs(float64(c.pad)/fps) + ":"
	}
	chain = append(chain,
		"tpad="+pad+"stop_mode=clone:stop_duration="+secs(float64(c.shown()+1)/fps),
		fmt.Sprintf("trim=end_frame=%d", c.shown()),
		"setpts=PTS-STARTPTS")
	if anim {
		box.Keys = c.Keys
		chain = append(chain, kfPlace(tlClip{Clip: box, montClip: c.montClip, head: c.head - c.tin.ext()}, layer, w, h, room, fps)...)
		unsoft()
	}
	if fx && late {
		effects()
	}
	if faded { // после эффектов: тень гаснет вместе со слоем, как opacity в просмотре
		chain = append(chain, tlOpChain(c, w, h, fps, pix, deep, bg == "black")...)
	}
	// у нижней дорожки под клипом чёрный фон, у верхней слой уходит в прозрачность
	chain = append(chain, tlFades(c, fps, "fade", "setpts", bg != "black")...)
	return strings.Join(chain, ",")
}

// tlSpeed: в кадре n стоит кадр файла, который к этому моменту уже начался, — floor(n·speed), как в просмотре.
// После fps время идёт целыми кадрами: без settb метки после деления слипались бы, и fps брал бы последний из слипшихся,
// на кадр-два позже. Тысячная кадра — запас на округление меток, чтобы кадр ровно на границе не ушёл в следующий.
// lead: сколько секунд файла прочитано до начала клипа (tlClip.lead).
func tlSpeed(speed, lead float64, rate string) []string {
	s, fps := strconv.FormatFloat(speed, 'f', -1, 64), "fps="+rate+":round=up"
	if lead > 0 {
		return []string{"settb=AVTB", fmt.Sprintf("setpts=(PTS-%s/TB)/%s-0.001/(%s*TB)", secs(lead), s, rate), fps + ":start_time=0"}
	}
	return []string{"settb=AVTB", fmt.Sprintf("setpts=PTS/%s-0.001/(%s*TB)", s, rate), fps}
}

// hold: как читать файл, если клип заходит туда, где картинки ещё или уже нет (hold.go)
func (c tlClip) hold(fps float64) srcHold {
	lead := c.lead(fps)
	return c.si.hold(c.from-lead, c.cut+lead, fps, c.Reverse)
}

// held: фильтры первого и последнего кадра. У фото, масок и композиций картинка есть всегда.
func (c tlClip) held(fps float64) []string {
	if c.photo || c.Adj != nil || c.sub != nil {
		return nil
	}
	return c.hold(fps).video
}

// lead: у клипа со скоростью метка вывода или стык с переходом попадают и между кадрами файла. Показывать надо кадр, который уже идёт,
// а -ss взял бы следующий, поэтому файл читается с начала этого кадра. Сетка кадров идёт от начала клипа.
func (c tlClip) lead(fps float64) float64 {
	if c.photo || c.Reverse || c.Speed == 1 {
		return 0
	}
	x := (c.from - c.From) * fps
	d := (x - math.Floor(x+1e-3)) / fps
	if d < 1e-3/fps || d > c.from {
		return 0
	}
	return d
}

// tlOpChain: непрозрачность слоя, своя или по ключам. Множитель считает geq раз в кадр на картинке 2×2 и растягивает до кадра,
// потом он умножает прозрачность слоя: geq на весь кадр считал бы выражение в каждой точке, а это в сотни раз дольше.
// flat: под слоем чёрный фон без прозрачности, слой темнеет к чёрному, как плавность (tlFades).
// Время как у kfPlace: номер кадра от начала клипа, с учётом метки начала вывода и запаса перехода.
func tlOpChain(c tlClip, w, h int, fps float64, pix string, deep, flat bool) []string {
	work, gray, top := "yuva444p", "gray", 255
	if deep {
		work, gray, top = "yuva444p10le", "gray10le", 1023
	}
	val := kfNum(c.opacity())
	if c.Keys != nil && len(c.Keys.O) > 0 {
		val = kfExpr(c.kfTrack(c.Keys.O), fps, fmt.Sprintf("(N+%d)", c.head-c.tin.ext()))
	}
	// запятые внутри выражения экранированы для графа ffmpeg
	val = strings.ReplaceAll(fmt.Sprintf("%d*clip(%s,0,1)", top, val), ",", `\,`)
	l := func(s string) string { return fmt.Sprintf("[%s%d]", s, c.input) }
	chain := []string{fmt.Sprintf("format=%s,split=3%s%s%s;%sscale=2:2,format=%s,geq=lum=%s,scale=%d:%d:flags=neighbor%s;%salphaextract,format=%s%s;%s%sblend=all_mode=multiply%s;%s%salphamerge",
		work, l("oa"), l("ob"), l("oc"), l("oc"), gray, val, w, h, l("om"), l("ob"), gray, l("ox"), l("ox"), l("om"), l("oy"), l("oa"), l("oy"))}
	if flat {
		chain = append(chain, "premultiply=inplace=1", tlUntag)
	}
	if pix != "" {
		chain = append(chain, "format="+pix)
	}
	return chain
}

// tlRoom: поле вокруг кадра для размытия и тени. Слой, который заходит за край кадра, раньше обрезался по кадру ещё до них, и у края
// он таял, а тень оттуда пропадала. С полем эффекты видят слой целиком, как в просмотре, лишнее срезается после. 0 — поле не нужно.
func tlRoom(c tlClip, box Clip, w, h int, anim bool) int {
	k := c.Keys
	peak := func(list []Key, static float64) float64 {
		for i, x := range list {
			if v := math.Abs(x.V); i == 0 || v > static {
				static = v
			}
		}
		return math.Abs(static)
	}
	blur, shade := peak(k.blur(), c.Blur), 0.0
	if c.ShadowA > 0 || len(k.shadowA()) > 0 {
		shade = 3.5*peak(k.shadowB(), c.ShadowB) + max(peak(k.shadowX(), c.ShadowX), peak(k.shadowY(), c.ShadowY))
	}
	if blur == 0 && shade == 0 {
		return 0
	}
	if !anim {
		a := box.Rot * math.Pi / 180
		bw, bh := box.W*float64(w), box.H*float64(h)
		dx := (math.Abs(bw*math.Cos(a)) + math.Abs(bh*math.Sin(a))) / 2
		dy := (math.Abs(bw*math.Sin(a)) + math.Abs(bh*math.Cos(a))) / 2
		cx, cy := (box.X+box.W/2)*float64(w), (box.Y+box.H/2)*float64(h)
		// размытый слой, уходящий за кадр дальше 2σ, верно считается и без поля (tlFxChain)
		far := 2 * blur * float64(h)
		if shade > 0 || len(k.blur()) > 0 || box.Rot != 0 || box.cropped() {
			far = math.Inf(1)
		}
		fine := func(out float64) bool { return out < 1 || out >= far }
		if fine(dx-cx) && fine(cx+dx-float64(w)) && fine(dy-cy) && fine(cy+dy-float64(h)) {
			return 0
		}
	}
	return int(math.Ceil((3.5*blur+shade)*float64(h)/2))*2 + 2
}

// tlGrow: та же рамка в долях кадра с полем room
func tlGrow(c Clip, w, h, room int) Clip {
	if room == 0 {
		return c
	}
	m, fw, fh := float64(room), float64(w+2*room), float64(h+2*room)
	c.X, c.W = (c.X*float64(w)+m)/fw, c.W*float64(w)/fw
	c.Y, c.H = (c.Y*float64(h)+m)/fh, c.H*float64(h)/fh
	return c
}

const tlMaxBlur = 0.2 // размытие и мягкость тени: σ не больше этой доли высоты кадра

// tlFxChain: размытие, потом тень, в том же порядке, что filter в просмотре (mvFx). На входе кадр с прозрачностью.
// Поля вокруг кадра нужны, чтобы край размывался в прозрачность, как в браузере: gblur сам повторил бы крайние точки.
// Ключи (Keys.B, SA, SX, SY, SB): смещение тени — выражение в crop (x и y он считает на каждом кадре), σ размытия и непрозрачность
// тени шлёт sendcmd на ходу (gblur и lutrgb принимают новые значения), см. tlFxCmds. Фильтры с командами названы через @, чтобы команды не задели чужие.
// still — рамка слоя на месте (без ключей): с тех сторон, где он выходит за кадр, край не тает, как в просмотре.
func tlFxChain(c tlClip, w, h, room int, fps float64, pix string, still bool) []string {
	var chain []string
	k := c.Keys
	fw, fh := w+2*room, h+2*room                                                                        // кадр вместе с полем
	sigma := func(v float64) string { return strconv.FormatFloat(max(v*float64(h), 0.01), 'f', 3, 64) } // нулевое σ gblur считает ошибкой
	margin := func(s, off float64) int { return int(math.Ceil((3.5*s+math.Abs(off))*float64(h))) + 2 }
	var cmds []fxCmd
	// track: значение свойства по кадрам клипа: ключи, а без них число из полей клипа
	track := func(list []Key, static float64) func(n int) float64 {
		if len(list) == 0 {
			return func(int) float64 { return static }
		}
		tr := c.kfTrack(list)
		return func(n int) float64 { return kfAt(tr, float64(n+c.head-c.tin.ext())/fps) }
	}
	// top: наибольшее по модулю значение: от него считаются поля
	top := func(list []Key, static float64) float64 {
		if len(list) == 0 {
			return math.Abs(static)
		}
		v := 0.0
		for _, x := range list {
			v = max(v, math.Abs(x.V))
		}
		return v
	}
	if c.Blur > 0 || len(k.blur()) > 0 {
		f := track(k.blur(), c.Blur)
		m := margin(top(k.blur(), c.Blur), 0)
		if room > 0 { // поле уже есть, и в нём сам слой
			m = 0
		}
		// без поля gblur повторяет крайние точки: для слоя, уходящего за кадр дальше 2σ, это и есть вид из браузера
		ml, mr, mt, mb := m, m, m, m
		if over := 2 * c.Blur; still && room == 0 && len(k.blur()) == 0 && c.Rot == 0 && c.CropL+c.CropT+c.CropR+c.CropB == 0 {
			ox := over * float64(h) / float64(w) // σ считается от высоты кадра
			if c.X <= -ox {
				ml = 0
			}
			if c.X+c.W >= 1+ox {
				mr = 0
			}
			if c.Y <= -over {
				mt = 0
			}
			if c.Y+c.H >= 1+over {
				mb = 0
			}
		}
		name := "gblur"
		if len(k.blur()) > 0 {
			name = fmt.Sprintf("gblur@b%d", c.input)
			cmds = append(cmds, fxCmd{name, []string{"sigma", "sigmaV"}, func(n int) string { return sigma(f(n)) }})
		}
		chain = append(chain, "premultiply=inplace=1", // иначе цвет прозрачных полей затемняет край
			fmt.Sprintf("pad=%d:%d:%d:%d:color=black@0", fw+ml+mr, fh+mt+mb, ml, mt),
			name+"=sigma="+sigma(f(0))+":sigmaV="+sigma(f(0))+":steps=3",
			fmt.Sprintf("crop=%d:%d:%d:%d", fw, fh, ml, mt),
			"unpremultiply=inplace=1")
	}
	if c.ShadowA > 0 || len(k.shadowA()) > 0 {
		var r, g, b int
		fmt.Sscanf(c.ShadowC, "#%02x%02x%02x", &r, &g, &b)
		fa, fb := track(k.shadowA(), c.ShadowA), track(k.shadowB(), c.ShadowB)
		m := margin(top(k.shadowB(), c.ShadowB), max(top(k.shadowX(), c.ShadowX), top(k.shadowY(), c.ShadowY)))
		// смещение в точках: число, а с ключами выражение от номера кадра клипа n
		shift := func(list []Key, static float64) string {
			if len(list) == 0 {
				return strconv.Itoa(m - int(math.Round(static*float64(h))))
			}
			e := kfExpr(c.kfTrack(list), fps, fmt.Sprintf("(n+%d)", c.head-c.tin.ext()))
			return strings.ReplaceAll(fmt.Sprintf("%d-round((%s)*%d)", m, e, h), ",", `\,`) // запятые в выражении экранированы для графа ffmpeg
		}
		// тень: сплошной цвет, прозрачность от слоя; цвет везде одинаковый, поэтому размывать можно без premultiply
		lut, soft := "lutrgb", ""
		if len(k.shadowA()) > 0 {
			lut = fmt.Sprintf("lutrgb@a%d", c.input)
			cmds = append(cmds, fxCmd{lut, []string{"a"}, func(n int) string { return "val*" + strconv.FormatFloat(fa(n), 'f', 4, 64) }})
		}
		if c.ShadowB > 0 || len(k.shadowB()) > 0 {
			name := "gblur"
			if len(k.shadowB()) > 0 {
				name = fmt.Sprintf("gblur@s%d", c.input)
				cmds = append(cmds, fxCmd{name, []string{"sigma", "sigmaV"}, func(n int) string { return sigma(fb(n)) }})
			}
			soft = "," + name + "=sigma=" + sigma(fb(0)) + ":sigmaV=" + sigma(fb(0)) + ":steps=3"
		}
		a, s, o := fmt.Sprintf("[fa%d]", c.input), fmt.Sprintf("[fb%d]", c.input), fmt.Sprintf("[fc%d]", c.input)
		over := o + s + "overlay=format=auto"
		if strings.Contains(pix, "10") {
			over = tlOver10(o, s, strconv.Itoa(c.input))
		}
		chain = append(chain, fmt.Sprintf("split=2%s%s;%sformat=rgba,pad=%d:%d:%d:%d:color=black@0,%s=r=%d:g=%d:b=%d:a=val*%s%s,crop=%d:%d:%s:%s,format=%s%s;%s,format=%s",
			a, s, a, fw+2*m, fh+2*m, m, m, lut, r, g, b, strconv.FormatFloat(fa(0), 'f', 4, 64), soft, fw, fh,
			shift(k.shadowX(), c.ShadowX), shift(k.shadowY(), c.ShadowY), pix, o, over, pix))
	}
	if room > 0 {
		chain = append(chain, fmt.Sprintf("crop=%d:%d:%d:%d", w, h, room, room))
	}
	if cmd := tlFxCmds(cmds, c.shown(), fps, 0); cmd != "" {
		chain = append([]string{cmd}, chain...)
	}
	return chain
}

// fxCmd: команда фильтру на ходу: имя фильтра, какие его параметры меняются (все получают одно значение) и значение по номеру кадра клипа
type fxCmd struct {
	target string
	names  []string
	val    func(n int) string
}

// tlFxCmds: sendcmd для эффектов с ключами. Команды идут в тот кадр, где значение стало другим (первое задано в самом фильтре),
// метка времени чуть раньше кадра, потому что команда действует на кадры с меткой не меньше своей.
// from — секунда потока, с которой идёт клип: у обычных клипов ноль, у корректировки её место в ролике.
func tlFxCmds(cmds []fxCmd, frames int, fps, from float64) string {
	if len(cmds) == 0 {
		return ""
	}
	last := make([]string, len(cmds))
	for i, c := range cmds {
		last[i] = c.val(0)
	}
	var b strings.Builder
	for n := 1; n < frames; n++ {
		var now []string
		for i, c := range cmds {
			if v := c.val(n); v != last[i] {
				last[i] = v
				for _, name := range c.names {
					now = append(now, c.target+" "+name+" "+v)
				}
			}
		}
		if len(now) > 0 {
			fmt.Fprintf(&b, "%s %s;", kfNum(from+(float64(n)-0.25)/fps), strings.Join(now, ","))
		}
	}
	if b.Len() == 0 {
		return ""
	}
	return "sendcmd=c='" + b.String() + "'"
}

var tlKeyRe = regexp.MustCompile(`^#[0-9a-fA-F]{6}$`)

// tlKeepsAlpha: хранит ли формат результата прозрачность
func tlKeepsAlpha(f Format) bool {
	switch f.codec() {
	case "libvpx-vp9", "libvpx", "qtrle", "apng", "libwebp_anim":
		return true
	}
	return f.Ext == "png" || f.Ext == "webp" || slices.Contains(f.Args, "yuva444p10le")
}

// tlKeyChain: удаление фона по цвету. Считается в RGB, те же формулы в просмотре (web/js/chroma.js).
// Отсвет убирается у того канала, который в цвете фона главный: зелёного или синего.
func tlKeyChain(c Clip) []string {
	hex := strings.ToLower(c.KeyColor[1:])
	chain := []string{"format=rgba", fmt.Sprintf("colorkey=0x%s:%s:%s", hex, secs(c.KeySim), secs(c.KeyBlend))}
	if c.KeySpill > 0 {
		var r, g, b int
		fmt.Sscanf(hex, "%02x%02x%02x", &r, &g, &b)
		if g >= r && g >= b {
			chain = append(chain, fmt.Sprintf("despill=type=green:mix=0.5:expand=0:red=0:green=%s:blue=0", secs(-c.KeySpill)))
		} else if b >= r {
			chain = append(chain, fmt.Sprintf("despill=type=blue:mix=0.5:expand=0:red=0:green=0:blue=%s", secs(-c.KeySpill)))
		}
	}
	return chain
}

// keyChain: удаление фона клипа. colorkey пишет прозрачность заново, а у композиции и у файла с прозрачностью она своя: их надо перемножить, как в просмотре.
func (c tlClip) keyChain() []string {
	chain := tlKeyChain(c.Clip)
	if c.sub == nil && !c.si.alpha {
		return chain
	}
	l := func(s string) string { return fmt.Sprintf("[%s%d]", s, c.input) }
	chain[1] = "split=2" + l("ka") + l("kb") + ";" + l("ka") + chain[1] + ",split=2" + l("kc") + l("kd") + ";" +
		l("kd") + "alphaextract" + l("ke") + ";" + l("kb") + "alphaextract" + l("kf") + ";" +
		l("ke") + l("kf") + "blend=all_mode=multiply" + l("kg") + ";" + l("kc") + l("kg") + "alphamerge"
	return chain
}

func (c Clip) graded() bool {
	return c.ColBri != 0 || c.ColCon != 0 || c.ColMid != 0 || c.ColSat != 0 || c.ColTemp != 0 || c.ColTint != 0 || c.Keys.gradeKeyed() || c.hasLut()
}

// tlGradeChain: цветокоррекция в RGB, те же формулы и тот же порядок в просмотре (CHROMA_FRAG в web/js/chroma.js):
// баланс белого, средние тона, контраст, яркость, насыщенность, в конце LUT (tlLuts). Прозрачность не трогается.
// С ключами (Keys.GB…GN) значения меняются по времени: lutrgb и colorchannelmixer принимают новые выражения и числа на ходу,
// sendcmd шлёт их с шагом по времени файла (tlGradeCmds). Цвет считается до скорости и реверса, где время кадра — время файла.
func tlGradeChain(c tlClip, fps float64, deep bool) []string {
	num := func(v float64) string { return strconv.FormatFloat(v, 'f', 5, 64) }
	pix := "format=rgba"
	if deep {
		pix = "format=rgba64le"
	}
	k := c.Keys
	keyed := k.gradeKeyed()
	var tracks [6][]Key
	for i := range tracks {
		tracks[i] = c.kfTrack(k.pickG(i))
	}
	// значения в секунду t от начала кадров клипа
	at := func(t float64) (bri, con, mid, sat, temp, tint float64) {
		s := c.keyTime(t, fps)
		v := func(i int, static float64) float64 {
			if len(tracks[i]) == 0 {
				return static
			}
			return kfAt(tracks[i], s)
		}
		return v(0, c.ColBri), v(1, c.ColCon), v(2, c.ColMid), v(3, c.ColSat), v(4, c.ColTemp), v(5, c.ColTint)
	}
	curve := func(gain, bri, con, mid float64) string {
		return fmt.Sprintf("maxval*clip((pow(clip(val/maxval*%s,0,1),%s)-0.5)*%s+0.5+(%s),0,1)+0.5",
			num(gain), num(math.Pow(2, -mid)), num(math.Pow(2, 2*con)), num(bri/2))
	}
	mixer := func(sat float64) []string {
		const lr, lg, lb = 0.2126, 0.7152, 0.0722 // вклад каналов в яркость
		s := 1 + sat
		return []string{num(lr*(1-s) + s), num(lg * (1 - s)), num(lb * (1 - s)),
			num(lr * (1 - s)), num(lg*(1-s) + s), num(lb * (1 - s)),
			num(lr * (1 - s)), num(lg * (1 - s)), num(lb*(1-s) + s)}
	}
	curves := func(bri, con, mid, temp, tint float64) [3]string {
		return [3]string{curve(1+0.3*temp, bri, con, mid), curve(1-0.3*tint, bri, con, mid), curve(1-0.3*temp, bri, con, mid)}
	}
	esc := func(s string, by string) string { return strings.ReplaceAll(s, ",", by) } // запятые в выражении экранированы для графа ffmpeg
	chain := []string{pix}
	bri, con, mid, sat, temp, tint := at(0)
	if !keyed {
		bri, con, mid, sat, temp, tint = c.ColBri, c.ColCon, c.ColMid, c.ColSat, c.ColTemp, c.ColTint
	}
	var cmds []string
	if keyed { // время от первого кадра, команды по сетке
		chain = append(chain, "setpts=PTS-STARTPTS")
		step := max(2/fps, c.cut/300) // обновление каждые два кадра и не больше 300 на клип: каждое пересчитывает таблицу цвета
		var b strings.Builder
		lastC, lastM := curves(bri, con, mid, temp, tint), mixer(sat)
		for t := step; t < c.cut+step; t += step {
			bri, con, mid, sat, temp, tint := at(t)
			cc, mm := curves(bri, con, mid, temp, tint), mixer(sat)
			var now []string
			for i, ch := range []string{"r", "g", "b"} {
				if cc[i] != lastC[i] {
					now = append(now, fmt.Sprintf("lutrgb@g%d%s %s %s", c.input, ch, ch, esc(cc[i], `\\,`)))
				}
			}
			for i, name := range []string{"rr", "rg", "rb", "gr", "gg", "gb", "br", "bg", "bb"} {
				if mm[i] != lastM[i] {
					now = append(now, fmt.Sprintf("colorchannelmixer@g%d %s %s", c.input, name, mm[i]))
				}
			}
			lastC, lastM = cc, mm
			if len(now) > 0 {
				fmt.Fprintf(&b, "%s %s;", kfNum(c.cmdAt+max(t-step/2, 0.0001)), strings.Join(now, ","))
			}
		}
		if b.Len() > 0 {
			cmds = append(cmds, "sendcmd=c='"+b.String()+"'")
		}
		bri, con, mid, sat, temp, tint = at(0)
	}
	chain = append(chain, cmds...)
	if keyed { // у каждого канала свой lutrgb: новая кривая одного канала пересчитывает только его таблицу, это втрое быстрее одного на всех
		cc := curves(bri, con, mid, temp, tint)
		for i, ch := range []string{"r", "g", "b"} {
			chain = append(chain, fmt.Sprintf("lutrgb@g%d%s=%s=%s", c.input, ch, ch, esc(cc[i], `\,`)))
		}
	} else if bri != 0 || con != 0 || mid != 0 || temp != 0 || tint != 0 {
		cc := curves(bri, con, mid, temp, tint)
		chain = append(chain, fmt.Sprintf("lutrgb=r=%s:g=%s:b=%s", esc(cc[0], `\,`), esc(cc[1], `\,`), esc(cc[2], `\,`)))
	}
	if keyed || sat != 0 {
		m := mixer(sat)
		name := "colorchannelmixer"
		if keyed {
			name = fmt.Sprintf("colorchannelmixer@g%d", c.input)
		}
		chain = append(chain, fmt.Sprintf("%s=rr=%s:rg=%s:rb=%s:gr=%s:gg=%s:gb=%s:br=%s:bg=%s:bb=%s", name, m[0], m[1], m[2], m[3], m[4], m[5], m[6], m[7], m[8]))
	}
	if c.lut != "" {
		chain = append(chain, "lut3d=file="+subsFilterPath(c.lut)+":interp=tetrahedral")
	}
	return chain
}

// tlFades: плавное появление и исчезание клипа. Время считается от начала целого клипа: если метка вывода срезала
// его голову, метки времени на это время сдвигаются вперёд, и плавность идёт с того же места, что на дорожке.
func tlFades(c tlClip, fps float64, fade, setpts string, alpha bool) []string {
	whole := float64(c.whole) / fps
	head := float64(c.head) / fps
	shownTo := head + float64(c.frames())/fps
	in, out := min(c.FadeIn, whole), min(c.FadeOut, whole)
	if c.joinIn { // край с переходом: плавность заменяет он
		in = 0
	}
	if c.joinOut {
		out = 0
	}
	shift := float64(c.head-c.tin.ext()) / fps // у стыка клип начинается раньше своего места
	outAt := whole - out
	if shift < 0 { // метки меньше нуля fade и afade не понимают: уход начинался бы сразу. Появления тут нет, его заменил переход
		outAt, shift = outAt-shift, 0
	}
	wantIn, wantOut := in > head, out > 0 && whole-out < shownTo
	if !wantIn && !wantOut {
		return nil
	}
	tail := ""
	if alpha {
		tail = ":alpha=1"
	}
	var chain []string
	if shift != 0 {
		chain = append(chain, fmt.Sprintf("%s=PTS+(%s)/TB", setpts, secs(shift)))
	}
	if wantIn {
		chain = append(chain, fmt.Sprintf("%s=t=in:st=0:d=%s%s", fade, secs(in), tail))
	}
	if wantOut {
		chain = append(chain, fmt.Sprintf("%s=t=out:st=%s:d=%s%s", fade, secs(outAt), secs(out), tail))
	}
	if shift != 0 {
		chain = append(chain, setpts+"=PTS-STARTPTS")
	}
	return chain
}

// tlFitBox: рамка слоя, вписанного в кадр по центру, в долях кадра
func tlFitBox(cw, ch, w, h int) (x, y, bw, bh float64) {
	s := min(float64(w)/float64(cw), float64(h)/float64(ch))
	bw, bh = float64(cw)*s/float64(w), float64(ch)*s/float64(h)
	return (1 - bw) / 2, (1 - bh) / 2, bw, bh
}

// tlBoxChain: слой в своей рамке на кадре w×h. Порядок как в предпросмотре (mvPlace в web/js/viewport.js): кадрирование, поворот вокруг
// середины рамки, место на кадре. Что вышло за край кадра, отрезается, вокруг остаётся фон.
// Числа чётные: у yuv420p цветность на два пикселя, нечётное значение фильтры всё равно округлили бы.
func tlBoxChain(c Clip, w, h int, bg string) []string {
	even := func(v float64) int { return int(math.Round(v/2)) * 2 }
	bw, bh := max(even(c.W*float64(w)), 2), max(even(c.H*float64(h)), 2)
	// что осталось от слоя после кадрирования, в пикселях слоя
	cl, ct := even(c.CropL*float64(bw)), even(c.CropT*float64(bh))
	sw, sh := max(even((1-c.CropL-c.CropR)*float64(bw)), 2), max(even((1-c.CropT-c.CropB)*float64(bh)), 2)
	sw, sh = min(sw, bw-cl), min(sh, bh-ct)
	chain := []string{fmt.Sprintf("scale=%d:%d", bw, bh)}
	// место куска на кадре: rx, ry, rw, rh; ox, oy — откуда его брать после предыдущих шагов
	rx, ry, rw, rh, ox, oy := even(c.X*float64(w))+cl, even(c.Y*float64(h))+ct, sw, sh, cl, ct
	if c.Rot != 0 {
		if sw != bw || sh != bh {
			chain = append(chain, fmt.Sprintf("crop=%d:%d:%d:%d", sw, sh, cl, ct))
		}
		a := c.Rot * math.Pi / 180
		sin, cos := math.Sin(a), math.Cos(a)
		rw = max(even(math.Abs(float64(sw)*cos)+math.Abs(float64(sh)*sin)+1), 2)
		rh = max(even(math.Abs(float64(sw)*sin)+math.Abs(float64(sh)*cos)+1), 2)
		chain = append(chain, fmt.Sprintf("rotate=a=%s:ow=%d:oh=%d:c=%s", strconv.FormatFloat(a, 'f', 6, 64), rw, rh, bg))
		// середина рамки стоит на месте, середина куска поворачивается вокруг неё
		dx, dy := float64(cl)+float64(sw)/2-float64(bw)/2, float64(ct)+float64(sh)/2-float64(bh)/2
		px := (c.X+c.W/2)*float64(w) + dx*cos - dy*sin
		py := (c.Y+c.H/2)*float64(h) + dx*sin + dy*cos
		rx, ry, ox, oy = even(px-float64(rw)/2), even(py-float64(rh)/2), 0, 0
	}
	vx, vy := min(max(rx, 0), max(w-2, 0)), min(max(ry, 0), max(h-2, 0))
	vw, vh := min(rx+rw, w)-vx, min(ry+rh, h)-vy
	gone := vw <= 0 || vh <= 0 // кусок целиком за кадром: кадр собрать всё равно надо, но без него
	vw, vh = max(vw, 2), max(vh, 2)
	vw, vh = min(vw, rw), min(vh, rh)
	// до этого шага у кадра размер целого слоя, а после поворота размер rw×rh
	inW, inH := bw, bh
	if c.Rot != 0 {
		inW, inH = rw, rh
	}
	if vw != inW || vh != inH {
		chain = append(chain, fmt.Sprintf("crop=%d:%d:%d:%d", vw, vh, ox+min(max(vx-rx, 0), rw-vw), oy+min(max(vy-ry, 0), rh-vh)))
	}
	if gone {
		chain = append(chain, "drawbox=t=fill:c="+bg+":replace=1")
	}
	return append(chain, fmt.Sprintf("pad=%d:%d:%d:%d:color=%s", w, h, vx, vy, bg))
}

// tlEven: метки времени звука подряд, по счёту отсчётов. adelay даёт всей добавленной тишине одну метку, дальше её отбрасывали,
// и звук ролика начинался с дыры: плеер её пропускал по меткам, а другие программы сдвигали весь звук к началу.
const tlEven = "asetpts=N/SR/TB"

// tlAudioGraph: каждый клип встаёт на своё место задержкой, потом всё смешивается. Сумма не приглушается:
// громкость клипа не должна зависеть от числа клипов на других дорожках. Где звуки накладываются, пики сдерживает лимитер.
// tag — как у tlVideoGraph. Во вложенной композиции лимитера нет: сумму сдержит внешний монтаж.
func tlAudioGraph(tracks [][]tlClip, fps float64, total int, tag string) []string {
	var graph, mix []string
	var sounds []tlClip
	samples := func(frames int) int { return tlSamples(frames, fps) }
	for _, list := range tracks {
		for _, c := range list {
			if !c.si.audio {
				continue
			}
			sounds = append(sounds, c)
			// дыры в звуке файла и его поздний старт становятся тишиной: иначе скорость и реверс сдвинули бы остальное
			chain := []string{fmt.Sprintf("aresample=%d:async=1:first_pts=0", tlAudioHz), fmt.Sprintf("aformat=sample_rates=%d:channel_layouts=stereo", tlAudioHz)}
			if h := c.hold(fps); !c.photo && c.sub == nil { // файл прочитан с запасом или его звук начинается позже
				if h.shift != "" {
					chain = append([]string{h.shift}, chain...)
				}
				chain = append(chain, h.sound...)
			}
			if lead := c.lead(fps); lead > 0 { // картинке нужен целый кадр, звуку лишнее
				chain = append(chain, "atrim=start="+secs(lead), "asetpts=PTS-STARTPTS")
			}
			if fix := c.noise.chain(c.Denoise); fix != nil { // до реверса и скорости: профиль снят с файла как есть
				chain = append(append(chain, soundFormat), fix...)
			}
			if c.Reverse {
				chain = append(chain, "areverse")
			}
			chain = append(chain, atempoChain(c.Speed)...)
			chain = append(chain,
				fmt.Sprintf("atrim=end_sample=%d", samples(c.shown()-c.pad)),
				"asetpts=PTS-STARTPTS")
			if c.pad > 0 { // начало стыка, на которое не хватило файла: тишина
				chain = append(chain, fmt.Sprintf("adelay=delays=%dS:all=1,"+tlEven, samples(c.pad)))
			}
			chain = append(chain, levelChain(c.Level)...)
			if c.Keys != nil && len(c.Keys.V) > 0 {
				chain = append(chain, tlVolKeys(c, fps)...)
			} else if v := c.volume(); v != 1 {
				chain = append(chain, "volume="+strconv.FormatFloat(v, 'f', 4, 64))
			}
			chain = append(chain, tlFades(c, fps, "afade", "asetpts", false)...)
			chain = append(chain, tlTransFades(c, fps)...)
			chain = append(chain, fmt.Sprintf("adelay=delays=%dS:all=1,"+tlEven, samples(c.start-c.tin.ext())))
			label := fmt.Sprintf("[s%s%d]", tag, len(mix))
			graph = append(graph, c.audio()+strings.Join(chain, ",")+label)
			mix = append(mix, label)
		}
	}
	end := secs(float64(total) / fps)
	tail := "apad=whole_dur=" + end + ",atrim=end=" + end + "[a" + tag + "]"
	if len(mix) == 0 { // композиция, в нужном куске которой тишина
		return append(graph, fmt.Sprintf("anullsrc=r=%d:cl=stereo,%s", tlAudioHz, tail))
	}
	loud := tag == "" && slices.ContainsFunc(sounds, func(c tlClip) bool { return c.sub != nil && c.sub.loud })
	if len(mix) == 1 && !loud {
		return append(graph, mix[0]+tail)
	}
	limiter := ""
	if tag == "" && (loud || tlSoundsMeet(sounds)) {
		// Тишина до конца ролика добавляется до лимитера и с запасом: после него apad не срабатывал, звук кончался раньше картинки,
		// а MXF вместе с ним терял последние кадры. Последние 5 мс лимитер с latency оставляет у себя.
		limiter = "apad=whole_dur=" + secs(float64(total)/fps+0.1) + ",alimiter=level=0:limit=0.95:latency=1,"
	}
	return append(graph, fmt.Sprintf("%samix=inputs=%d:duration=longest:normalize=0,%s%s", strings.Join(mix, ""), len(mix), limiter, tail))
}

func tlSamples(frames int, fps float64) int { return int(float64(frames)/fps*tlAudioHz + 0.5) }

// tlSoundsMeet: звучат ли какие-нибудь два клипа одновременно
func tlSoundsMeet(list []tlClip) bool {
	for i, a := range list {
		for _, b := range list[i+1:] {
			if a.start-a.tin.ext() < b.end+b.tout.ext() && b.start-b.tin.ext() < a.end+a.tout.ext() { // со стыками-переходами
				return true
			}
		}
	}
	return false
}

// montRow: строка монтажа в очереди конвертера. Формат и качество у неё общие со всей пачкой.
// Если выбранный формат монтажу не подходит, ошибку получает только эта строка: остальные файлы идут своим чередом.
func montRow(key string, p Project, req StartReq, f Format, used map[string]bool) *FileState {
	lead := p.lead()
	st := &FileState{Path: key, Name: tr("mont.rowName", fileStem(lead)), Status: "pending", f: f, project: &p}
	for _, path := range p.paths() {
		st.SrcSize += fileSize(path)
	}
	if f.Kind == "compress" {
		st.f, _ = compressFormat("montage.mp4", req)
	}
	why := ""
	switch {
	case lead == "":
		why = tr("mont.noClips")
	case !st.f.forMontage():
		why = tr("mont.rowFormat")
	default:
		st.Dst = outPathNamed(lead, fileStem(lead)+tr("mont.suffix"), "."+st.f.Ext, req, used)
	}
	if why != "" {
		st.Status, st.Msg, st.Hint = "error", why, why
	}
	return st
}
