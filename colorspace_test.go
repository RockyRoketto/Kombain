package main

import "testing"

func TestMatrixGuess(t *testing.T) {
	for _, c := range []struct {
		line string
		h    int
		want string
	}{
		{"Video: h264 (High), yuv420p(progressive), 1920x1080", 1080, "bt709"},
		{"Video: h264 (High), yuv420p, 640x480", 480, "smpte170m"},
		{"Video: vp9, yuva420p(tv, progressive), 1280x720", 720, "bt709"},
		{"Video: h264, yuv420p(tv, unknown/bt709/iec61966-2-1, progressive), 1920x1080", 1080, "bt709"},
		{"Video: h264, yuv420p(tv, bt709, progressive), 1920x1080", 1080, ""},
		{"Video: hevc, yuv420p10le(tv, bt2020nc/bt2020/smpte2084), 3840x2160", 2160, ""},
		{"Video: h264, yuv420p(tv, smpte170m/unknown/unknown), 640x480", 480, ""},
		{"Video: mjpeg, yuvj420p(pc, bt470bg/unknown/unknown), 4000x3000", 3000, ""},
		{"Video: png, rgba(pc), 1920x1080", 1080, ""},
	} {
		if got := matrixGuess(c.line, c.h); got != c.want {
			t.Errorf("%s: %q, ждали %q", c.line, got, c.want)
		}
	}
}

// Цвета картинки и видео без метки в результате те же, что в просмотре: HD уходит в BT.709 с меткой
func TestTimelineColorMatrix(t *testing.T) {
	m := newMontFixture(t)
	green := func(what, out string) {
		t.Helper()
		if got := m.rgbOf(out); got[0] > 6 || got[1] < 249 || got[2] > 6 {
			t.Errorf("%s: %v, ждали чистый зелёный", what, got)
		}
	}
	picture := func(name, size string) string {
		return m.make(name, "-f", "lavfi", "-i", "color=c=0x00ff00:s="+size, "-vf", "format=rgb24", "-frames:v", "1")
	}
	hd, sd := picture("hd.png", "1280x720"), picture("sd.png", "640x480")
	one := func(path string) []Clip { return []Clip{{Path: path, Len: 0.2}} }
	green("картинка HD", m.render(tracks(one(hd)), "mp4"))
	green("картинка SD", m.render(tracks(one(sd)), "mp4"))
	green("две дорожки HD", m.render(tracks(one(hd), []Clip{{Path: hd, Len: 0.2, X: 0.1, Y: 0.1, W: 0.5, H: 0.5}}), "mp4"))
	// видео без метки: браузер читает HD как BT.709, значит результат показывает те же числа
	video := m.make("plain.mp4", "-f", "lavfi", "-i", "color=c=0x00ff00:s=1280x720:r=30:d=0.2",
		"-vf", "scale=out_color_matrix=bt709:out_range=tv,format=yuv420p,setparams=colorspace=unknown", "-c:v", "libx264", "-preset", "ultrafast")
	if m.info(video).matrix != "bt709" {
		t.Fatal("тестовый файл должен быть без метки")
	}
	green("видео без метки", m.render(tracks([]Clip{{Path: video}}), "mp4"))
}
