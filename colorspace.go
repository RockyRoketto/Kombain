package main

import (
	"regexp"
	"slices"
	"strings"
)

// Цвет в монтаже. Видео без метки матрицы браузер читает по высоте кадра (от 720 строк BT.709, ниже BT.601), а ffmpeg
// всегда как BT.601: без правки HD-ролик из картинок и текста выходил с другими цветами, чем в просмотре.
// Поэтому непомеченные входы получают метку, а HD-результат переводится в BT.709 с меткой. SD остаётся в BT.601:
// так его читают все.

const hdLines = 720

var yuvLineRe = regexp.MustCompile(`\b(?:yuva?4\d\dp\w*|nv12)(?:\(([^)]*)\))?`)

var yuvMatrices = []string{"bt709", "bt470bg", "smpte170m", "bt2020nc", "bt2020c", "smpte240m", "fcc", "ycgco", "ictcp"}

// matrixGuess: какую матрицу назначить видеопотоку из строки ffmpeg -i. Пусто — метка уже есть или это не YUV.
func matrixGuess(line string, h int) string {
	m := yuvLineRe.FindStringSubmatch(line)
	if m == nil {
		return ""
	}
	for _, token := range strings.Split(m[1], ", ") {
		if first, _, _ := strings.Cut(token, "/"); slices.Contains(yuvMatrices, first) {
			return ""
		}
	}
	if h >= hdLines {
		return "bt709"
	}
	return "smpte170m"
}

// tlColorOut: конец видеографа HD-монтажа. Список форматов оставляет тот, что ближе к пришедшему.
func tlColorOut(alpha, deep bool) string {
	format := "yuv420p|yuv422p|yuv444p"
	switch {
	case alpha && deep:
		format = "yuva444p10le"
	case alpha:
		format = "yuva420p|yuva422p|yuva444p"
	case deep:
		format = "yuv420p10le|yuv422p10le|yuv444p10le"
	}
	return "scale=out_color_matrix=bt709:out_range=tv,format=" + format
}
