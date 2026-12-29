package main

import (
	"context"
	"math"
	"os/exec"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"time"
)

// Картинка в файле бывает короче звука: начинается позже или кончается раньше. Браузер в эти моменты держит первый
// или последний кадр, а ffmpeg не отдаёт ничего: ролик съезжал к началу, а клип, взятый целиком из такого места, не собирался.

// srcHold: как прочитать кусок файла, чтобы картинка и звук встали на свои места
type srcHold struct {
	back  float64  // на сколько секунд раньше начать чтение
	read  float64  // сколько секунд читать, вместе с back
	video []string // фильтры картинки вместо обычного fps; пусто — кадры и так на месте
	shift string   // фильтр звука до всего остального
	sound []string // фильтры звука: лишнее прочитанное долой
}

// hold: кусок from..from+cut, fps — частота результата. У si выключено то, что из файла не берётся.
func (si srcInfo) hold(from, cut, fps float64, rev bool) srcHold {
	h := srcHold{read: cut}
	step := 1.0 / 25
	if si.fps > 0 {
		step = 1 / si.fps
	}
	if fps <= 0 {
		fps = 1 / step
	}
	// Когда из MPEG-TS или MPEG-PS берётся одна дорожка, ffmpeg отсчитывает время от её начала, а не от начала файла
	alone := si.discont && si.video != si.audio
	short := si.video && rev && si.last > 0 && from+cut > si.last+1.5*step
	if si.video && si.last > 0 && from > si.last-1e-3 { // картинка уже кончилась: читать с последнего кадра
		h.back, short = from-max(si.last-1.5*step, 0), true
	}
	if si.video && si.discont && from > 0 { // здесь ffmpeg встаёт не на опорный кадр, и до следующего опорного картинки нет
		h.back = min(from, h.back+holdGOP)
	}
	if from < si.late { // ffmpeg ищет место по картинке и пропустил бы звук до её начала: файл читается сначала, без -ss
		h.back = from
	}
	if si.audio && alone && si.lateA > from-h.back {
		h.shift = "asetpts=PTS+" + secs(si.lateA-from+h.back) + "/TB"
	}
	if h.back > 0 {
		h.sound = []string{"atrim=start=" + secs(h.back) + ":end=" + secs(h.back+cut), "asetpts=PTS-STARTPTS"}
	}
	if !si.video {
		h.read += h.back
		return h
	}
	gap := si.late - (from - h.back)
	late := gap*fps > 0.5
	if !late && !short && h.back == 0 {
		return h
	}
	// кадры стоят на сетке от from, а не от начала чтения
	skip := math.Floor(h.back*fps+1e-6) / fps
	move := skip - h.back
	if alone && gap > 0 {
		move += gap
	}
	if math.Abs(move) > 1e-6 {
		h.video = append(h.video, "setpts=PTS+("+secs(move)+")/TB")
	}
	h.video = append(h.video, "fps="+rateStr(fps)+":start_time=0")
	h.read += h.back
	if short { // дальше стоит последний кадр
		h.video = append(h.video, "tpad=stop_mode=clone:stop_duration="+secs(h.read))
	}
	if late {
		h.read = max(h.read, gap+2*step) // первый кадр должен попасть
	}
	end := secs(skip + cut - 0.25/fps)
	if h.back > 0 {
		h.video = append(h.video, "trim=start="+secs(max(skip-0.25/fps, 0))+":end="+end, "setpts=PTS-STARTPTS")
		return h
	}
	h.video = append(h.video, "trim=end="+end)
	if h.read > cut {
		h.sound = []string{"atrim=end=" + secs(cut)}
	}
	return h
}

// holdGOP: на сколько секунд раньше начинать чтение MPEG-TS и MPEG-PS, чтобы попался опорный кадр. Обычно он там раз в полсекунды,
// у x264 с настройками по умолчанию — раз в 10 секунд.
const holdGOP = 10.5

var (
	lastMu    sync.Mutex
	lastKnown = map[string]float64{} // по fileKey
	tbRe      = regexp.MustCompile(`#tb 0: (\d+)/(\d+)`)
)

// lastFrame: на какой секунде от начала файла стоит последний кадр; 0 — узнать не вышло. Читается только конец файла, без декодирования.
func lastFrame(ctx context.Context, ffm, src string, dur, start float64) float64 {
	key, ok := fileKey(src)
	if !ok || dur <= 0 {
		return 0
	}
	lastMu.Lock()
	last, hit := lastKnown[key]
	lastMu.Unlock()
	if hit {
		return last
	}
	for tail := 2.0; ; tail *= 4 {
		if last = lastIn(ctx, ffm, src, min(tail, dur)); last > 0 || tail >= dur {
			break
		}
	}
	if last > 0 {
		last = max(last-start, 0)
	}
	if ctx.Err() != nil {
		return 0
	}
	lastMu.Lock()
	if len(lastKnown) > 2000 {
		lastKnown = map[string]float64{}
	}
	lastKnown[key] = last
	lastMu.Unlock()
	return last
}

func lastIn(ctx context.Context, ffm, src string, tail float64) float64 {
	ctx, cancel := context.WithTimeout(ctx, 20*time.Second)
	defer cancel()
	cmd := exec.CommandContext(ctx, ffm, "-hide_banner", "-nostdin", "-v", "error", "-sseof", "-"+secs(tail), "-i", src,
		"-map", "0:v:0", "-c", "copy", "-copyinkf", "-copypriorss", "1", "-copyts", "-f", "framecrc", "-")
	hide(cmd)
	out, _ := cmd.Output()
	m := tbRe.FindSubmatch(out)
	if m == nil {
		return 0
	}
	num, _ := strconv.ParseFloat(string(m[1]), 64)
	den, _ := strconv.ParseFloat(string(m[2]), 64)
	last := 0.0
	for _, line := range strings.Split(string(out), "\n") {
		if f := strings.Split(line, ","); len(f) > 3 && f[0] == "0" {
			if pts, err := strconv.ParseFloat(strings.TrimSpace(f[2]), 64); err == nil && den > 0 { // у MPEG-PS метка есть не у каждого кадра
				last = max(last, pts*num/den)
			}
		}
	}
	return last
}

// soundCut: аргументы до -i и начало цепочки -af, чтобы прочитать только звук с места from. Когда картинка в файле начинается позже,
// -ss перепрыгнул бы на её первый кадр вместе со звуком.
func soundCut(mi MediaInfo, from, length float64) (in []string, af string) {
	h := srcInfo{audio: true, late: mi.late, lateA: mi.lateA, discont: mi.discont}.hold(from, length, 0, false)
	if ss := from - h.back; ss > 0 {
		in = []string{"-ss", secs(ss)}
	}
	if length > 0 {
		in = append(in, "-t", secs(h.read))
	}
	if h.shift != "" {
		af = h.shift + ","
	}
	af += "aresample=async=1:first_pts=0"
	if h.back > 0 {
		af += "," + strings.Join(h.sound, ",")
	}
	return in, af
}
