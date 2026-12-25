package main

// «Тише под голос»: где в файле говорят. Решает громкость в полосе речи: порог ставится между фоном записи и самой речью,
// поэтому тихая запись и запись с шумом меряются каждая по себе. Ключи громкости ставит web/js/duck.js.

import (
	"context"
	"math"
	"os/exec"
	"slices"
	"strconv"
	"sync"
)

const (
	voiceStep  = 0.1   // длина одного замера frameLevels, секунды
	voiceFloor = -60.0 // тише этого голоса не бывает, дБ
	voiceSpan  = 6.0   // фон и громкие места ближе друг к другу: это ровный шум, а не речь, дБ
	voiceHold  = 4.0   // конец фразы на столько ниже порога её начала, дБ: тихие концы слов не теряются
	voiceGap   = 4     // провал внутри фразы короче стольких замеров не считается
	voiceMin   = 2     // звук короче стольких замеров: щелчок
	voiceKeep  = 64    // сколько файлов помнить
)

// voiceSens: «Что считать голосом». Сколько децибел ниже громкой речи ещё голос и какая доля пути от фона до речи отрезается.
var voiceSens = [...]struct{ down, part float64 }{{14, 0.65}, {24, 0.45}, {34, 0.25}}

// voiceSpans: отрезки с голосом, секунды файла. lv — громкость каждых 0,1 с
func voiceSpans(lv []float64, sens int) [][2]float64 {
	out := [][2]float64{}
	if len(lv) == 0 {
		return out
	}
	s := voiceSens[min(max(sens, 0), len(voiceSens)-1)]
	sorted := slices.Clone(lv)
	slices.Sort(sorted)
	top := sorted[len(sorted)-1-min(20, len(sorted)/10)] // не самый громкий замер: им бывает щелчок
	low := max(sorted[len(sorted)/10], top-45)           // полная тишина между фразами не должна утащить порог вниз
	if top < voiceFloor || top-low < voiceSpan {
		return out
	}
	on := max(top-s.down, low+(top-low)*s.part, voiceFloor)
	off := max(on-voiceHold, (on+low)/2)
	type run struct{ a, b int }
	var runs []run
	for i := 0; i < len(lv); i++ {
		if lv[i] < on {
			continue
		}
		a, b := i, i+1
		for a > 0 && lv[a-1] >= off {
			a--
		}
		for b < len(lv) && lv[b] >= off {
			b++
		}
		i = b - 1
		if n := len(runs); n > 0 && a-runs[n-1].b < voiceGap {
			runs[n-1].b = b
		} else {
			runs = append(runs, run{a, b})
		}
	}
	for _, r := range runs {
		if r.b-r.a >= voiceMin {
			out = append(out, [2]float64{math.Round(float64(r.a)*voiceStep*10) / 10, math.Round(float64(r.b)*voiceStep*10) / 10})
		}
	}
	return out
}

var (
	voiceMu    sync.Mutex
	voiceKnown = map[string][]float64{} // громкость уже измеренных файлов: настройку в окне меняют много раз
)

// voiceLevels: громкость файла в полосе речи, каждые 0,1 с
func voiceLevels(ctx context.Context, ffm, src string) ([]float64, error) {
	key, ok := fileKey(src)
	if !ok {
		return nil, errT("media.notFound")
	}
	voiceMu.Lock()
	defer voiceMu.Unlock() // по одному: второй запрос к тому же файлу возьмёт готовое
	if lv, ok := voiceKnown[key]; ok {
		return lv, nil
	}
	// aresample: звук, который в файле начинается позже картинки, остаётся на своём месте, как в ролике
	cmd := exec.CommandContext(ctx, ffm, "-hide_banner", "-loglevel", "error", "-nostdin", "-i", src, "-map", "0:a:0", "-vn",
		"-af", "aresample=async=1:first_pts=0,highpass=f=150,lowpass=f=3500", "-ac", "1", "-ar", strconv.Itoa(noiseHz), "-c:a", "pcm_s16le", "-f", "s16le", "-")
	hide(cmd)
	pipe, err := cmd.StdoutPipe()
	if err == nil {
		err = startTied(cmd)
	}
	if err != nil {
		return nil, errT("mont.levelFail")
	}
	lv := frameLevels(pipe)
	if cmd.Wait() != nil {
		return nil, errT("mont.levelFail")
	}
	if len(voiceKnown) >= voiceKeep {
		clear(voiceKnown)
	}
	voiceKnown[key] = lv
	return lv, nil
}
