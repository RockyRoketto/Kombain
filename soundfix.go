package main

// «Убрать шум» и «Выровнять громкость» у звукового клипа.
// Шум: программа находит в файле тихое место, снимает с него профиль и отдаёт его фильтру afftdn.
// Просмотр играет копию звука, посчитанную этой же цепочкой (proxy.go), поэтому слышно то же, что будет в результате.
// Громкость: один замер куска по EBU R128, дальше это обычная прибавка в децибелах (Clip.Level).

import (
	"bufio"
	"context"
	"encoding/binary"
	"io"
	"math"
	"os/exec"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"sync"
	"time"
)

const (
	noiseHz     = 8000 // для поиска тихого места хватает
	noiseFrames = 7    // тихое место: столько отрезков по 0,1 с подряд
	noiseBase   = -65  // к такой громкости шум подводится перед фильтром, дБ: там у профиля есть запас в обе стороны
	noiseDelay  = 1200 // afftdn отдаёт звук позже на полокна: 25 мс при 48 кГц

	levelTarget = -14.0 // LUFS: к этой громкости приводят ролики YouTube и соцсети
	levelTop    = -1.0  // выше пики не пускает лимитер, дБ
	levelSquash = 10.0  // сильнее лимитер не давит: дальше слышны искажения
	levelMax    = 30.0  // предел прибавки и убавки, дБ
)

// noiseCut: на сколько децибел опускается шум на каждой ступени. 0 — выключено.
var noiseCut = [...]int{0, 12, 20, 30}

func noiseLevel(n int) int { return min(max(n, 0), len(noiseCut)-1) }

// noiseProfile: шум файла. Один на файл: куски разрезанного клипа чистятся одинаково.
type noiseProfile struct {
	gain  float64 // дБ, прибавка перед фильтром, после него она снимается
	bands string  // 15 полос для afftdn; пусто — шума в файле нет
}

type noiseSlot struct {
	mu   sync.Mutex
	done bool
	p    noiseProfile
}

var (
	noiseMu    sync.Mutex
	noiseKnown = map[string]*noiseSlot{}

	noiseBandsRe = regexp.MustCompile(`\bbn=([-\d. ]+)`)
	noiseMeanRe  = regexp.MustCompile(`mean_volume: (-?[\d.]+) dB`)
	loudRe       = regexp.MustCompile(`I:\s+(-?[\d.]+|-inf) LUFS`)
	peakRe       = regexp.MustCompile(`Peak:\s+(-?[\d.]+|-inf) dBFS`)
)

// noiseOf измеряет шум файла. Второй вызов для того же файла ждёт первого и берёт готовое.
func noiseOf(ctx context.Context, ffm, src string) (noiseProfile, error) {
	key, ok := fileKey(src)
	if !ok {
		return noiseProfile{}, errT("media.notFound")
	}
	noiseMu.Lock()
	s := noiseKnown[key]
	if s == nil {
		s = &noiseSlot{}
		noiseKnown[key] = s
	}
	noiseMu.Unlock()
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.done {
		return s.p, nil
	}
	p, err := measureNoise(ctx, ffm, src)
	if err == nil {
		s.p, s.done = p, true
	}
	return p, err
}

func measureNoise(ctx context.Context, ffm, src string) (noiseProfile, error) {
	cmd := exec.CommandContext(ctx, ffm, "-hide_banner", "-loglevel", "error", "-nostdin", "-i", src,
		"-map", "0:a:0", "-vn", "-ac", "1", "-ar", strconv.Itoa(noiseHz), "-c:a", "pcm_s16le", "-f", "s16le", "-")
	hide(cmd)
	out, err := cmd.StdoutPipe()
	if err == nil {
		err = startTied(cmd)
	}
	if err != nil {
		return noiseProfile{}, err
	}
	levels := frameLevels(out)
	if err := cmd.Wait(); err != nil {
		return noiseProfile{}, err
	}
	at, ok := quietPlace(levels)
	if !ok {
		return noiseProfile{}, nil
	}
	const span = noiseFrames * 0.1
	log, err := soundLog(ctx, ffm, src, at, span, []string{"volumedetect"})
	if err != nil {
		return noiseProfile{}, err
	}
	m := noiseMeanRe.FindStringSubmatch(log)
	if m == nil {
		return noiseProfile{}, nil
	}
	mean, _ := strconv.ParseFloat(m[1], 64)
	p := noiseProfile{gain: min(max(noiseBase-mean, -60), 30)}
	// afftdn сам печатает снятый профиль. Замер надо закончить до конца куска: команда срабатывает на следующем отсчёте.
	log, err = soundLog(ctx, ffm, src, at, span, []string{
		"volume=" + dbStr(p.gain), "asendcmd=c='0 afftdn sn start;" + dbNum(span-0.1) + " afftdn sn stop'", "afftdn"})
	if err != nil {
		return noiseProfile{}, err
	}
	if m := noiseBandsRe.FindStringSubmatch(log); m != nil {
		if f := strings.Fields(m[1]); len(f) == 15 {
			p.bands = strings.Join(f, " ")
		}
	}
	return p, nil
}

// frameLevels: громкость каждых 0,1 с, дБ
func frameLevels(r io.Reader) []float64 {
	br, buf := bufio.NewReaderSize(r, 1<<16), make([]byte, noiseHz/10*2)
	var lv []float64
	for {
		if _, err := io.ReadFull(br, buf); err != nil {
			return lv // хвост короче 0,1 с не нужен
		}
		sum := 0.0
		for i := 0; i < len(buf); i += 2 {
			v := float64(int16(binary.LittleEndian.Uint16(buf[i:]))) / 32768
			sum += v * v
		}
		lv = append(lv, 10*math.Log10(sum/float64(len(buf)/2)+1e-12))
	}
}

// quietPlace: секунда, с которой начинается тихое место. Полная тишина не подходит: шума в ней нет.
// Берётся не самое тихое, а чуть громче (5% мест тише): самым тихим часто бывает затухание в начале или в конце.
func quietPlace(lv []float64) (float64, bool) {
	type place struct {
		at int
		db float64
	}
	var all []place
	for i := 0; i+noiseFrames <= len(lv); i++ {
		loud, quiet := slices.Max(lv[i:i+noiseFrames]), slices.Min(lv[i:i+noiseFrames])
		if quiet > -85 {
			all = append(all, place{i, loud})
		}
	}
	if len(all) == 0 {
		return 0, false
	}
	slices.SortStableFunc(all, func(a, b place) int {
		switch {
		case a.db < b.db:
			return -1
		case a.db > b.db:
			return 1
		}
		return 0
	})
	return float64(all[len(all)/20].at) / 10, true
}

func dbNum(v float64) string { return strconv.FormatFloat(v, 'f', 2, 64) }
func dbStr(v float64) string { return dbNum(v) + "dB" }

// soundFormat: общий вид звука перед обработкой. Дробные отсчёты: иначе убавка перед фильтром съела бы тихие места.
const soundFormat = "aformat=sample_fmts=fltp:sample_rates=48000:channel_layouts=stereo"

// chain: фильтры, которые убирают шум. Длина и место звука не меняются. Вход уже в soundFormat.
func (p noiseProfile) chain(level int) []string {
	cut := noiseCut[noiseLevel(level)]
	if cut == 0 || p.bands == "" {
		return nil
	}
	return []string{
		"apad=pad_len=" + strconv.Itoa(noiseDelay),
		"volume=" + dbStr(p.gain),
		"afftdn=nr=" + strconv.Itoa(cut) + ":nf=-50:rf=-80:nt=custom:bn=" + p.bands,
		"volume=" + dbStr(-p.gain),
		"atrim=start_sample=" + strconv.Itoa(noiseDelay),
		"asetpts=PTS-STARTPTS",
	}
}

// soundLog прогоняет кусок звука через фильтры и отдаёт то, что напечатал ffmpeg
func soundLog(ctx context.Context, ffm, src string, from, length float64, filters []string) (string, error) {
	args := []string{"-hide_banner", "-nostdin", "-nostats"}
	pre := []string{soundFormat}
	if length > 0 {
		in, af := soundCut(getMediaInfo(ffm, src), from, length)
		args, pre = append(args, in...), []string{af, soundFormat}
	}
	args = append(args, "-i", src, "-map", "0:a:0", "-vn", "-af", strings.Join(append(pre, filters...), ","), "-f", "null", "-")
	cmd := exec.CommandContext(ctx, ffm, args...)
	hide(cmd)
	var log strings.Builder
	cmd.Stderr = &log
	err := startTied(cmd)
	if err == nil {
		err = cmd.Wait()
	}
	return log.String(), err
}

// soundLevel: сколько децибел прибавить куску, чтобы он зазвучал на levelTarget. Шум перед замером убирается, как в клипе.
func soundLevel(ctx context.Context, ffm, src string, from, length float64, dn int) (float64, error) {
	var chain []string
	if noiseLevel(dn) > 0 {
		p, err := noiseOf(ctx, ffm, src)
		if err != nil {
			return 0, errT("mont.levelFail")
		}
		chain = p.chain(dn)
	}
	log, err := soundLog(ctx, ffm, src, from, length, append(chain, "ebur128=peak=sample:framelog=quiet"))
	if err != nil {
		return 0, errT("mont.levelFail")
	}
	loud, peak := loudRe.FindStringSubmatch(log), peakRe.FindStringSubmatch(log)
	if loud == nil || peak == nil {
		return 0, errT("mont.levelFail")
	}
	i, err1 := strconv.ParseFloat(loud[1], 64)
	top, err2 := strconv.ParseFloat(peak[1], 64)
	if err1 != nil || err2 != nil || i <= -69 || math.IsInf(i, 0) || math.IsInf(top, 0) { // -70: замер не нашёл ничего громче тишины
		return 0, errT("mont.levelQuiet")
	}
	gain := min(levelTarget-i, levelTop-top+levelSquash)
	return math.Round(min(max(gain, -levelMax), levelMax)*10) / 10, nil
}

// levelChain: прибавка «Выровнять громкость» с лимитером на пиках. Просмотр: mvFixNodes в web/js/soundfix.js
func levelChain(gain float64) []string {
	if gain == 0 {
		return nil
	}
	chain := []string{"volume=" + dbStr(gain)}
	if gain > 0 {
		chain = append(chain, "alimiter=level=0:limit="+strconv.FormatFloat(math.Pow(10, levelTop/20), 'f', 3, 64)+":latency=1")
	}
	return chain
}

// soundLevelTimeout: длинный файл с диска по сети
const soundLevelTimeout = 5 * time.Minute
