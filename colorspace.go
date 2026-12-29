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

var yuvLineRe = regexp.MustCompile(`\b(?:yuv[aj]?4\d\dp\w*|nv\d\d\w*|p[024]1\d\w*|uyvy422|yuyv422|yvyu422|y21\d\w*)(?:\(([^)]*)\))?`)

var fullRangeRe = regexp.MustCompile(`\(pc[,)]`)

var yuvMatrices = []string{"bt709", "bt470bg", "smpte170m", "bt2020nc", "bt2020c", "smpte240m", "fcc", "ycgco", "ictcp"}

// matrixGuess: какую матрицу назначить видеопотоку из строки ffmpeg -i. Пусто — метка уже есть или это не YUV.
func matrixGuess(line string, h int) string {
	matrix, _, _, yuv := colorTags(line)
	if !yuv || matrix != "" {
		return ""
	}
	return matrixByLines(h)
}

// matrixByLines: какой матрицей браузер читает видео без метки
func matrixByLines(h int) string {
	if h >= hdLines {
		return "bt709"
	}
	return "smpte170m"
}

// colorTags: метка цвета видеопотока из строки ffmpeg -i: матрица, основные цвета, яркость. Чего в метке нет, то пусто.
func colorTags(line string) (matrix, prim, trc string, yuv bool) {
	m := yuvLineRe.FindStringSubmatch(line)
	if m == nil {
		return "", "", "", false
	}
	for _, token := range strings.Split(m[1], ", ") {
		names := strings.Split(token, "/") // матрица/основные цвета/яркость, одно слово — все три одинаковые
		if len(names) == 3 {
			for i, n := range names {
				if n == "unknown" || n == "reserved" {
					names[i] = ""
				}
			}
			return names[0], names[1], names[2], true
		}
		if slices.Contains(yuvMatrices, names[0]) {
			return names[0], names[0], names[0], true
		}
	}
	return "", "", "", true
}

// tagMisread: браузер берёт метку H.264 и H.265, только если в ней все три части, а неполную не замечает и решает по высоте кадра.
// Вместе с меткой пропадает и полный диапазон яркости (pc). Когда решение выходит другим, в просмотре нужна копия: у неё метка полная.
// VP8 и VP9 хранят матрицу и диапазон в самом потоке.
func tagMisread(line string, h int) bool {
	matrix, prim, trc, yuv := colorTags(line)
	if !yuv || (matrix != "" && prim != "" && trc != "") || strings.Contains(line, "Video: vp") {
		return false
	}
	if fullRangeRe.MatchString(line) {
		return true
	}
	if matrix == "bt470bg" { // та же матрица BT.601
		matrix = "smpte170m"
	}
	return matrix != "" && matrix != matrixByLines(h)
}

// copyColor: фильтры для копии просмотра до и после масштаба и добавка к нему. Копия меньше оригинала, и без полной метки браузер
// угадывал бы матрицу по её высоте: HD в половинном качестве меняло оттенок.
func copyColor(line string, h int) (before, scale, after string) {
	matrix, prim, trc, yuv := colorTags(line)
	if !yuv { // RGB: перевод в YUV делаем сами
		return "", ":out_color_matrix=bt709:out_range=tv", ",setparams=colorspace=bt709:color_primaries=bt709:color_trc=bt709"
	}
	var tag []string
	if matrix == "" {
		matrix = matrixByLines(h)
		tag = append(tag, "colorspace="+matrix)
	}
	base := "bt709"
	if matrix == "smpte170m" || matrix == "bt470bg" {
		base = "smpte170m"
	}
	if prim == "" {
		tag = append(tag, "color_primaries="+base)
	}
	if trc == "" {
		tag = append(tag, "color_trc="+base)
	}
	if tag == nil {
		return "", "", ""
	}
	return "setparams=" + strings.Join(tag, ":") + ",", "", ""
}

// hdrRe: у файла яркость HDR: PQ или HLG
var hdrRe = regexp.MustCompile(`\b(?:smpte2084|arib-std-b67)\b`)

// gamutOf: основные цвета из строки ffmpeg -i, если просмотр переводит их в цвета экрана: телефоны с PAL, P3, BT.2020.
// Остальные метки (BT.709, NTSC, без метки) браузер показывает как есть.
func gamutOf(line string) string {
	matrix, prim, _, _ := colorTags(line)
	if matrix != "" && slices.Contains([]string{"bt470bg", "bt2020", "smpte431", "smpte432"}, prim) {
		return prim
	}
	return ""
}

// pngColor: метка цвета для кадра в PNG. ffmpeg переносит в PNG яркость видео (BT.709), и браузер с фоторедакторами
// показывали такой кадр темнее самого видео, а стоп-кадр на дорожке менял цвет. Числа в кадре те же, метка — sRGB.
// Кадр HDR остаётся со своей меткой: без неё он выглядел бы серым.
func pngColor(hdr bool, gamut string) string {
	if hdr {
		return ""
	}
	if gamut == "" {
		gamut = "bt709"
	}
	return "setparams=color_trc=iec61966-2-1:color_primaries=" + gamut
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

// matrixTag: назначить кадрам матрицу. scale после метки HD обязателен (сам он ничего не меняет): без него ffmpeg ставит перевод
// в RGB перед меткой, и HD-видео без метки после удаления фона или цветокоррекции меняло цвета.
func matrixTag(matrix string) string {
	tag := "setparams=colorspace=" + matrix
	if matrix == "bt709" { // SD ffmpeg и без метки читает как BT.601
		tag += ",scale"
	}
	return tag
}
