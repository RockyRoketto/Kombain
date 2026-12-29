package main

// Аргументы ffmpeg: разбор исходника (probe), расчёт битрейта под размер (planRate), сборка командной строки (buildArgs).

import (
	"context"
	"fmt"
	"math"
	"os/exec"
	"path/filepath"
	"regexp"
	"slices"
	"strconv"
	"strings"
)

var durRe = regexp.MustCompile(`Duration: (\d+):(\d+):(\d+(?:\.\d+)?)`)
var numRe = regexp.MustCompile(`^\d+(\.\d+)?$`)

var alphaRe = regexp.MustCompile(`\b(yuva\w*|rgba\w*|argb|bgra|abgr|gbrap\w*|ya8|ya16\w*|pal8)\b`)

var rotatedRe = regexp.MustCompile(`rotation of -?(90|270)\.`)
var deepRe = regexp.MustCompile(`\b\w*(p|gbr|gray|rgb|bgr|rgba|bgra)(9|1[0-6]|48|64)(le|be)\b`)

type srcInfo struct {
	dur   float64
	alpha bool
	w, h  int
	fps   float64
	audio bool
	still int // снимок кадра монтажа: сколько кадров графа стоит до нужного

	decoder string // чем открыть файл, чтобы не потерять прозрачность (VP8, VP9)
	pngFmt  string // в каком формате писать кадры PNG; пусто — ffmpeg подберёт сам
	joinFPS string // не пусто: вход — список кадров (writeFrameList), значение — кадров в секунду

	video   bool // есть настоящая картинка, а не обложка
	ahz     int  // частота звука
	ach     string
	rotated bool   // в файле метка поворота на 90°: кадр ляжет боком к тому, что написано в w и h
	deep    bool   // больше 8 бит на канал: кадр занимает больше памяти
	matrix  string // у файла нет метки матрицы: какую считать его цветом (matrixGuess)
	hdr     bool   // яркость HDR (PQ, HLG)
	gamut   string // метка основных цветов, которые браузер переводит в свои (gamutOf); пусто — обычные
	line    string // строка видеопотока из ffmpeg -i
	movText bool   // субтитры MP4 (mov_text): в MKV копией не ложатся

	// Начало картинки и звука и последний кадр, в секундах от начала файла (hold.go); start — само начало по меткам файла
	late, lateA, last, start float64
	discont                  bool // MPEG-TS, MPEG-PS

	inputs  []string // монтаж: все входы вместе с их параметрами вместо одного src (montPlan)
	graph   string   // монтаж: граф фильтров с выходами [v] и [a]
	subsMap []string // монтаж: как взять дорожку субтитров из входов и чем её записать
}

func probe(ctx context.Context, ffm, src string) srcInfo {
	cmd := exec.CommandContext(ctx, ffm, "-hide_banner", "-i", src)
	hide(cmd)
	out, _ := cmd.CombinedOutput()
	mi := parseMediaInfo(string(out))
	si := srcInfo{dur: mi.Dur, w: mi.W, h: mi.H, fps: mi.FPS, audio: mi.ACodec != "", video: mi.VCodec != "" && !mi.Cover, ahz: mi.AHz, ach: mi.ACh, late: mi.late, lateA: mi.lateA, start: mi.start, discont: mi.discont}
	si.rotated = rotatedRe.Match(out)
	si.movText = strings.Contains(string(out), "Subtitle: mov_text")
	for _, line := range strings.Split(string(out), "\n") {
		if strings.Contains(line, "Stream #") && strings.Contains(line, "Video:") {
			si.line = line
			si.alpha = alphaRe.MatchString(line)
			si.deep = deepRe.MatchString(line)
			si.matrix = matrixGuess(line, mi.H)
			si.hdr, si.gamut = hdrRe.MatchString(line), gamutOf(line)
			break
		}
	}
	si.decoder, si.pngFmt = snapPlan(string(out))
	if si.decoder != "" {
		si.alpha = true
	}
	return si
}

// gifFilter: палитра на весь ролик или своя на каждый кадр (лучше при смене сцен, файл больше)
func gifFilter(fps, h string, perFrame bool) string {
	gen, use := "palettegen", "paletteuse"
	if perFrame {
		gen, use = "palettegen=stats_mode=single", "paletteuse=new=1"
	}
	return fmt.Sprintf("[0:v]fps=%s,scale=-1:%s:flags=lanczos,split[s0][s1];[s0]%s[p];[s1][p]%s", fps, h, gen, use)
}

// скорость VP9: чем больше cpu-used, тем быстрее (по умолчанию libvpx жутко медленный)
var vp9Speed = map[string]string{"ultrafast": "5", "veryfast": "4", "fast": "3", "medium": "2", "slow": "1"}

// скорость AV1: libaom ещё медленнее, на малых значениях минуты превращаются в часы
var aomSpeed = map[string]string{"ultrafast": "8", "veryfast": "8", "fast": "7", "medium": "6", "slow": "5"}

// MPEG-1, MPEG-2 и MXF знают только телевизионные частоты кадров
func isStandardFPS(v float64) bool {
	for _, s := range []float64{24000.0 / 1001, 24, 25, 30000.0 / 1001, 30, 50, 60000.0 / 1001, 60} {
		if math.Abs(v-s) < 0.01 {
			return true
		}
	}
	return false
}

// Какой битрейт звука принимает кодек, кбит/с. Меньше минимума AC3 и Vorbis падают на многоканальном звуке.
var audioRateLimits = map[string][2]int{"ac3": {192, 640}, "eac3": {192, 640}, "libvorbis": {128, 480}}

// MP2 принимает только значения из стандарта
var mp2Rates = []int{64, 80, 96, 112, 128, 160, 192, 224, 256, 320, 384}

// fitCodecLimits подгоняет настройки из интерфейса к тому, что кодек вообще принимает
func fitCodecLimits(a []string) {
	value := func(key string) int {
		if i := slices.Index(a, key); i >= 0 && i+1 < len(a) {
			return i + 1
		}
		return -1
	}
	if c, b := value("-c:a"), value("-b:a"); c > 0 && b > 0 {
		if k, err := strconv.Atoi(strings.TrimSuffix(a[b], "k")); err == nil {
			if lim, ok := audioRateLimits[a[c]]; ok {
				k = min(max(k, lim[0]), lim[1])
			} else if a[c] == "mp2" {
				pick := mp2Rates[0]
				for _, r := range mp2Rates {
					if r <= k {
						pick = r
					}
				}
				k = pick
			}
			a[b] = strconv.Itoa(k) + "k"
		}
	}
	if c, q := value("-c:v"), value("-crf"); c > 0 && q > 0 && a[c] == "libvpx" { // у VP8 CRF от 4
		if v, err := strconv.Atoi(a[q]); err == nil && v < 4 {
			a[q] = "4"
		}
	}
}

// opusLayouts: раскладки, которые принимает Opus. Звук AC3 из фильмов — «5.1(side)», на нём кодек не открывается
const opusLayouts = "aformat=channel_layouts=7.1|6.1|5.1|5.0|quad|3.0|stereo|mono"

// fitSource подгоняет звук исходника к тому, что кодек вообще принимает: частота, число каналов, раскладка
func fitSource(a []string, si srcInfo) []string {
	i := slices.Index(a, "-c:a")
	if i < 0 || i+1 >= len(a) || slices.Contains(a, "-an") || !si.audio || si.graph != "" {
		return a
	}
	// моно: потолок битрейта у Opus и Vorbis вдвое ниже, выше него кодек не открывается
	if top := map[string]int{"libopus": 256, "libvorbis": 192}[a[i+1]]; top > 0 && (si.ach == "mono" || si.ach == "1 channels") {
		if j := slices.Index(a, "-b:a"); j >= 0 && j+1 < len(a) {
			if k, err := strconv.Atoi(strings.TrimSuffix(a[j+1], "k")); err == nil && k > top {
				a[j+1] = strconv.Itoa(top) + "k"
			}
		}
	}
	switch a[i+1] {
	case "libopus":
		a = append(a, "-af", opusLayouts)
	case "libvorbis":
		if si.ahz > 0 && (si.ahz < 32000 || si.ahz > 48000) {
			a = append(a, "-ar", "44100")
		}
		if manyChannels(si.ach) {
			a = append(a, "-ac", "6")
		}
	case "wmav2":
		if si.ahz > 48000 {
			a = append(a, "-ar", "48000")
		}
	}
	return a
}

// manyChannels: каналов больше шести («7.1», «6.1(back)», «8 channels»)
func manyChannels(ach string) bool {
	if n, ok := strings.CutSuffix(ach, " channels"); ok {
		v, _ := strconv.Atoi(n)
		return v > 6
	}
	return strings.HasPrefix(ach, "7.") || strings.HasPrefix(ach, "6.1")
}

// evenH: нечётную высоту кодеки с yuv420p не принимают
func evenH(h string) string {
	if v, err := strconv.ParseFloat(h, 64); err == nil && v >= 2 {
		return strconv.Itoa(int(v) / 2 * 2)
	}
	return h
}

func num(s string) string {
	s = strings.TrimSpace(s)
	if numRe.MatchString(s) {
		return s
	}
	return ""
}

// ---------- «уложить в N МБ»: два прохода с рассчитанным битрейтом ----------

type rate struct {
	vk, ak int    // битрейт видео и звука, кбит/с
	height string // уменьшенная высота, если битрейта мало для исходного разрешения
	pass   int    // 1 или 2
	dir    string // папка для журналов первого прохода
}

// planRate: битрейт, при котором видео длиной si.dur уложится в target байт
func planRate(target int64, si srcInfo, req StartReq) (rate, error) {
	if si.dur <= 0 {
		return rate{}, errT("rate.noDuration")
	}
	total := float64(target) * 8 / 1000 / si.dur * 0.96 // кбит/с, 4% — запас на контейнер
	ak := req.ABR
	if ak <= 0 {
		ak = 128
	}
	if lim := int(total * 0.12); ak > lim { // звуку — не больше 12% места
		ak = max(lim, 32)
	}
	vk := int(total)
	if si.audio {
		vk -= ak
	}
	if vk < 60 {
		need := (60 + float64(ak)) * 1000 / 8 * si.dur / 0.96 / (1 << 20)
		return rate{}, errT("rate.tooSmall", mbStr(float64(target)/(1<<20)), need+1)
	}
	if si.rotated { // размер в файле записан до поворота, а высота применяется к повёрнутому кадру
		si.w, si.h = si.h, si.w
	}
	r := rate{vk: vk, ak: ak, height: num(req.Height)}
	if r.height != "" || si.w <= 0 || si.h <= 0 {
		return r, nil
	}
	fps := si.fps
	if v, err := strconv.ParseFloat(num(req.FPS), 64); err == nil && v > 0 {
		fps = v
	}
	if fps <= 0 || fps > 120 {
		fps = 30
	}
	// мало бит на пиксель — картинка развалится на квадраты, лучше уменьшить разрешение
	short0 := min(si.w, si.h) // меньшая сторона: у вертикального видео это ширина
	cur := short0
	for _, s := range []int{1080, 720, 540, 480, 360} {
		k := float64(cur) / float64(short0)
		if float64(vk)*1000/(float64(si.w*si.h)*k*k*fps) >= 0.045 {
			break
		}
		if s < cur {
			cur = s
			r.height = strconv.Itoa(si.h * s / short0 / 2 * 2)
		}
	}
	return r, nil
}

// planSound: битрейт звука, при котором файл без видео уложится в target байт; больше выбранного не берёт
func planSound(target int64, dur float64, abr int) (int, error) {
	if dur <= 0 {
		return 0, errT("rate.noDuration")
	}
	if abr <= 0 {
		abr = 128
	}
	k := int(float64(target)*8/1000/dur*0.96) / 8 * 8
	if k < 32 {
		return 0, errT("rate.tooSmallSound", mbStr(float64(target)/(1<<20)), mbStr(math.Ceil(32*1000/8*dur/0.96/(1<<20)*10+1)/10))
	}
	return min(abr, k), nil
}

func mbStr(mb float64) string {
	s := strconv.FormatFloat(math.Round(mb*100)/100, 'f', -1, 64) // лимит переведён в байты и обратно: без округления «0,0999994»
	if currentLang() == langRU {
		s = strings.Replace(s, ".", ",", 1)
	}
	return s
}

// rateArgs: аргументы кодека с CRF → с битрейтом и номером прохода.
// В первом проходе звука и настоящего файла нет — убираем всё, что к ним относится.
func rateArgs(a []string, r *rate) []string {
	var out []string
	x265 := false
	for j := 0; j < len(a); j++ {
		k := a[j]
		switch k {
		case "-crf", "-b:v":
			j++
			continue
		case "-c:a", "-movflags", "-tag:v":
			if r.pass == 1 {
				j++
				continue
			}
		case "-b:a":
			j++
			if r.pass == 2 {
				out = append(out, k, strconv.Itoa(r.ak)+"k")
			}
			continue
		case "-c:v":
			x265 = j+1 < len(a) && a[j+1] == "libx265"
		}
		out = append(out, k)
	}
	out = append(out, "-b:v", strconv.Itoa(r.vk)+"k")
	if x265 { // у libx265 свои параметры; путь без «C:», он ломает x265-params — журнал лежит в рабочей папке
		out = append(out, "-x265-params", fmt.Sprintf("pass=%d:stats=x265.log", r.pass))
	} else {
		out = append(out, "-pass", strconv.Itoa(r.pass), "-passlogfile", filepath.Join(r.dir, "pass"))
	}
	if r.pass == 1 {
		out = append(out, "-an", "-f", "null")
	}
	return out
}

func buildArgs(f Format, req StartReq, src, dst string, si srcInfo, safe bool, rc *rate) []string {
	preset := req.Preset
	if !presets[preset] {
		preset = "medium"
	}
	rep := strings.NewReplacer("{crf}", strconv.Itoa(req.CRF), "{abr}", strconv.Itoa(req.ABR), "{preset}", preset)
	var fargs []string
	for _, a := range f.Args {
		fargs = append(fargs, rep.Replace(a))
	}
	h, fps := num(req.Height), num(req.FPS)
	if rc != nil && f.Kind == "video" {
		fargs = rateArgs(fargs, rc)
		h = rc.height
	}
	fitCodecLimits(fargs)
	fargs = fitSource(fargs, si)
	if f.Ext == "aac" && manyChannels(si.ach) { // файл .aac больше шести каналов не описывает
		fargs = append(fargs, "-ac", "6")
	}
	if f.moving() {
		h = evenH(h)
	}
	if si.joinFPS != "" && fps == "" {
		fps = si.joinFPS // ровная частота кадров: список кадров сам её не задаёт
	}
	if f.standardFPS() {
		want := si.fps
		if v, err := strconv.ParseFloat(fps, 64); err == nil {
			want = v
		}
		if want > 0 && !isStandardFPS(want) {
			fps = "25"
		}
	}

	args := []string{"-hide_banner", "-nostdin", "-loglevel", "error", "-progress", "pipe:1", "-nostats"}
	if req.Overwrite || (rc != nil && rc.pass == 1) {
		args = append(args, "-y")
	} else if fileExists(dst) && fileSize(dst) == 0 {
		args = append(args, "-y") // пустой огрызок от прошлой попытки
	} else {
		args = append(args, "-n")
	}
	if si.joinFPS != "" {
		args = append(args, "-r", si.joinFPS, "-f", "concat", "-safe", "0")
	} else if si.decoder != "" && f.Kind != "copy" {
		args = append(args, "-c:v", si.decoder) // встроенные декодеры VP8 и VP9 отбрасывают прозрачность
	}
	start, length, trimmed := req.trim(src)
	if trimmed {
		args = append(args, "-ss", strconv.FormatFloat(start, 'f', 3, 64))
		if f.Kind != "seq" { // -t до -i неточен: для кадров граница задаётся фильтром trim
			args = append(args, "-t", strconv.FormatFloat(length, 'f', 3, 64)) // до -i: быстро и точно, при копировании потоков — по ключевым кадрам
		}
	}
	if si.inputs != nil {
		args = append(args, si.inputs...)
	} else {
		args = append(args, "-i", src)
	}
	// фильтры кадра: у обычной конвертации -vf, у монтажа они дописываются к его графу
	videoFilters := func(vf []string) {
		if si.graph != "" {
			args = append(args, montGraphArgs(si, strings.Join(vf, ","))...)
		} else if len(vf) > 0 {
			args = append(args, "-vf", strings.Join(vf, ","))
		}
	}

	switch f.Kind {
	case "gif":
		if fps == "" {
			fps = "15"
		}
		if h == "" {
			h = "480"
		}
		if si.graph != "" {
			args = append(args, montGraphArgs(si, strings.TrimPrefix(gifFilter(fps, h, req.GifPalette == "frame"), "[0:v]"))...)
		} else {
			args = append(args, "-filter_complex", gifFilter(fps, h, req.GifPalette == "frame"))
		}
		args = append(args, "-loop", "0")
	case "seq":
		var vf []string
		if trimmed {
			vf = append(vf, "trim=duration="+strconv.FormatFloat(length, 'f', 6, 64))
		}
		if h != "" {
			vf = append(vf, "scale=-1:"+h)
		}
		if fps != "" {
			vf = append(vf, "fps="+fps)
		}
		if len(vf) > 0 {
			args = append(args, "-vf", strings.Join(vf, ","))
		}
		if si.pngFmt != "" {
			args = append(args, "-pix_fmt", si.pngFmt)
		}
		args = append(args, "-fps_mode", "passthrough", "-start_number", "1", "-c:v", "png", "-f", "image2")
		dst = seqPattern(dst, src)
	case "image":
		args = append(args, "-frames:v", "1")
		var vf []string
		if h != "" {
			vf = append(vf, "scale=-1:"+h)
		}
		if f.Filter != "" {
			vf = append(vf, f.Filter)
		}
		if len(vf) > 0 {
			args = append(args, "-vf", strings.Join(vf, ","))
		}
		args = append(args, fargs...)
	case "anim":
		var vf []string
		if h != "" {
			vf = append(vf, "scale=-2:"+h)
		}
		if fps != "" {
			vf = append(vf, "fps="+fps)
		}
		videoFilters(vf)
		args = append(args, fargs...)
	case "video", "vfix", "pro":
		args = append(args, fargs...)
		if si.audio && !si.video && si.graph == "" { // обложка песни — не видео: ffmpeg видит в ней 90000 кадров в секунду и падает
			args = append(args, "-vn")
		}
		switch f.codec() {
		case "libvpx-vp9", "libvpx":
			// 8 бит (profile 0): работает в любой сборке ffmpeg и в любом браузере.
			// 10-битные исходники (HDR с iPhone) иначе падают с "Invalid argument"
			pf := "yuv420p"
			if si.alpha {
				pf = "yuva420p"
			}
			args = append(args, "-pix_fmt", pf, "-deadline", "good", "-cpu-used", vp9Speed[preset])
			if f.codec() == "libvpx-vp9" {
				args = append(args, "-row-mt", "1")
			} else if si.alpha {
				args = append(args, "-auto-alt-ref", "0") // без этого VP8 с прозрачностью не запускается
			}
		case "libaom-av1":
			args = append(args, "-row-mt", "1", "-cpu-used", aomSpeed[preset])
		}
		if safe {
			// повтор: ровная частота кадров и стандартный формат пикселей
			args = append(args, "-fps_mode", "cfr", "-max_muxing_queue_size", "4096")
			if f.Ext != "webm" && f.Kind != "pro" {
				args = append(args, "-pix_fmt", "yuv420p")
			}
		}
		var vf []string
		if h != "" {
			vf = append(vf, "scale=-2:"+h)
		} else if f.Filter == "" && (si.w%2 != 0 || si.h%2 != 0) {
			vf = append(vf, "scale=trunc(iw/2)*2:trunc(ih/2)*2") // нечётный размер кадра многие кодеки не принимают
		}
		if fps != "" {
			vf = append(vf, "fps="+fps)
		}
		if f.Filter != "" {
			vf = append(vf, f.Filter)
		}
		videoFilters(vf)
	default:
		wv := slices.Contains(fargs, "wavpack")
		if si.graph != "" { // только звук
			if wv {
				si.graph = strings.Replace(si.graph, "[a]", ","+wvBlock+"[a]", 1)
			}
			args = append(args, montGraphArgs(si, "")...)
		} else if wv {
			args = append(args, "-af", wvBlock)
		}
		args = append(args, fargs...)
		if f.Kind == "copy" && si.movText {
			args = append(args, "-c:s", "srt")
		}
	}
	if e := strings.TrimSpace(req.Extra); e != "" {
		args = append(args, strings.Fields(e)...)
	}
	return append(args, dst)
}

// wvBlock: WavPack берёт размер блока по первому куску звука, а у MP3 и монтажа он бывает короче разрешённого, и файл не собирался
const wvBlock = "asetnsamples=n=4096:p=0"
