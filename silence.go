package main

// «Вырезать паузы»: громкость всего файла частыми замерами и порог, который подходит этой записи.
// Сами паузы считает web/js/silence.js: порог и отступы двигают ползунком, ответ нужен сразу.

import (
	"context"
	"encoding/binary"
	"io"
	"math"
	"os/exec"
	"slices"
	"strconv"
	"sync"
)

const (
	quietRate = 50     // замеров в секунду
	quietHz   = 16000  // частота звука для замера
	quietLow  = -100.0 // тише не различаем, дБ
	quietMin  = -70.0  // пределы порога, те же, что у ползунка в окне
	quietMax  = -10.0
	quietPart = 0.35 // порог на этой доле пути от фона до речи
)

type quietInfo struct {
	Rate int   `json:"rate"`
	Lv   []int `json:"lv"`   // дБ, целые
	Auto int   `json:"auto"` // порог тишины, дБ
}

// quietAuto: порог между фоном записи и речью. Ровный звук (музыка, шум) оставляет порог ниже всего: вырезать нечего.
func quietAuto(lv []int) int {
	if len(lv) == 0 {
		return int(quietMin)
	}
	s := slices.Clone(lv)
	slices.Sort(s)
	top := float64(s[len(s)-1-len(s)/20])
	low := max(float64(s[len(s)/20]), top-50) // цифровая тишина не должна утащить порог вниз
	th := low + (top-low)*quietPart
	if top-low < 8 {
		th = low - 6
	}
	return int(math.Round(min(max(th, quietMin), quietMax)))
}

// quietFrames: громкость каждого замера, дБ. Хвост короче замера тоже считается.
func quietFrames(r io.Reader) ([]int, error) {
	buf := make([]byte, quietHz/quietRate*2)
	lv := []int{}
	for {
		n, err := io.ReadFull(r, buf)
		if n >= 2 {
			sum := 0.0
			for i := 0; i+1 < n; i += 2 {
				v := float64(int16(binary.LittleEndian.Uint16(buf[i:]))) / 32768
				sum += v * v
			}
			lv = append(lv, int(math.Round(max(10*math.Log10(sum/float64(n/2)+1e-12), quietLow))))
		}
		if err == io.EOF || err == io.ErrUnexpectedEOF {
			return lv, nil
		}
		if err != nil {
			return nil, err
		}
	}
}

var (
	quietMu    sync.Mutex
	quietKnown = map[string]quietInfo{}
)

func quietLevels(ctx context.Context, ffm, src string) (quietInfo, error) {
	key, ok := fileKey(src)
	if !ok {
		return quietInfo{}, errT("media.notFound")
	}
	quietMu.Lock()
	defer quietMu.Unlock() // по одному: второй запрос к тому же файлу возьмёт готовое
	if q, ok := quietKnown[key]; ok {
		return q, nil
	}
	// aresample: звук, который начинается позже картинки, остаётся на своём месте. highpass: гул и толчки по столу не речь
	cmd := exec.CommandContext(ctx, ffm, "-hide_banner", "-loglevel", "error", "-nostdin", "-i", src, "-map", "0:a:0", "-vn",
		"-af", "aresample=async=1:first_pts=0,highpass=f=80", "-ac", "1", "-ar", strconv.Itoa(quietHz), "-c:a", "pcm_s16le", "-f", "s16le", "-")
	hide(cmd)
	pipe, err := cmd.StdoutPipe()
	if err == nil {
		err = startTied(cmd)
	}
	if err != nil {
		return quietInfo{}, errT("mont.levelFail")
	}
	lv, err := quietFrames(pipe)
	if cmd.Wait() != nil || err != nil {
		return quietInfo{}, errT("mont.levelFail")
	}
	if len(quietKnown) >= voiceKeep {
		clear(quietKnown)
	}
	q := quietInfo{quietRate, lv, quietAuto(lv)}
	quietKnown[key] = q
	return q, nil
}
