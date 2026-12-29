package main

import (
	"context"
	"fmt"
	"math"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
)

// Картинка короче звука с начала или с конца, и MPEG-TS с редкими опорными кадрами: в ролике стоит тот же кадр, что в браузере,
// и звук на своём месте. Номер кадра записан яркостью: 40 + 2n, писк в звуке — на каждой целой секунде файла.
func TestHoldFrames(t *testing.T) {
	m := newMontFixture(t)
	pic := m.make("pic.mp4", "-f", "lavfi", "-i", "color=gray:s=320x240:r=25:d=3", "-vf", "geq=lum=40+2*N:cb=128:cr=128,format=yuv420p",
		"-c:v", "libx264", "-g", "50", "-keyint_min", "50", "-sc_threshold", "0", "-crf", "8")
	snd := m.make("snd.wav", "-f", "lavfi", "-i", "aevalsrc='0.5*sin(2*PI*1000*t)*lt(mod(t,1),0.1)':s=48000:d=4")
	type file struct {
		path      string
		late, end float64 // начало картинки и её последний кадр
	}
	mux := func(name string, late float64) file {
		return file{m.make(name, "-itsoffset", fmt.Sprint(late), "-i", pic, "-i", snd, "-map", "0:v", "-map", "1:a", "-c:v", "copy", "-c:a", "aac"), late, late + 2.96}
	}
	files := []file{mux("late.mp4", 1), mux("late.mkv", 1), mux("late.ts", 1), mux("tail.mp4", 0), mux("tail.mkv", 0), mux("tail.ts", 0)}
	for _, f := range files {
		name := filepath.Base(f.path)
		si := m.info(f.path)
		if math.Abs(si.late-f.late) > 0.05 {
			t.Errorf("%s: картинка с %.3f, ждали %.3f", name, si.late, f.late)
		}
		if last := lastFrame(context.Background(), m.ffm, f.path, si.dur, si.start); math.Abs(last-f.end) > 0.05 {
			t.Errorf("%s: последний кадр на %.3f, ждали %.3f", name, last, f.end)
		}
		for _, c := range []Clip{
			{Len: 3.8}, {From: 0.6, Len: 2}, {From: 0.2, Len: 0.6}, {From: 1.2, Len: 1.6}, {From: 3.2, Len: 0.6},
			{From: 0.4, Len: 3.2, Reverse: true}, {From: 3.2, Len: 0.6, Reverse: true}, {From: 0.4, Len: 3.2, Speed: 2},
		} {
			c.Path = f.path
			if c.Speed == 0 {
				c.Speed = 1
			}
			v, a := c, c
			v.Part, a.Part = "v", "a"
			p := tracks([]Clip{v})
			p.Tracks = append(p.Tracks, Track{Clips: []Clip{a}})
			label := fmt.Sprintf("%s с %.1f длина %.1f ×%g назад %v", name, c.From, c.Len, c.Speed, c.Reverse)
			out, err := m.tryRender(p, "mp4")
			if err != nil {
				t.Errorf("%s: %v", label, err)
				continue
			}
			raw, _ := exec.Command(m.ffm, "-v", "error", "-i", out, "-vf", "crop=16:16:152:112,scale=1:1,format=gray", "-f", "rawvideo", "-").Output()
			if want := int(c.Len/c.Speed*25 + 0.5); len(raw) != want {
				t.Errorf("%s: кадров %d, ждали %d", label, len(raw), want)
			}
			for n, y := range raw {
				at := c.From + float64(n)/25*c.Speed
				if c.Reverse {
					at = c.From + c.Len - float64(n+1)/25
				}
				at = min(max(at, si.late), si.late+2.96)
				if got := (float64(y)*219/255 + 16 - 40) / 2; math.Abs(got-(at-si.late)*25) > 1.4 { // яркость округлена, а у TS метки не на сетке
					t.Errorf("%s: на кадре %d стоит кадр файла %.1f, ждали %.1f", label, n, got, (at-si.late)*25)
					break
				}
			}
			if c.Reverse || c.Speed != 1 {
				continue
			}
			pcm := m.pcm(out)
			const rate = 48000.0
			for s := math.Ceil(c.From); s+0.1 < c.From+c.Len; s++ { // писк на целой секунде файла, перед ним тихо
				loud := func(from, to float64) (top float64) {
					for _, v := range pcm[min(max(int(from*rate), 0), len(pcm)):min(max(int(to*rate), 0), len(pcm))] {
						top = max(top, math.Abs(v))
					}
					return top
				}
				if on, off := loud(s-c.From+0.03, s-c.From+0.07), loud(s-c.From-0.1, s-c.From-0.04); on < 0.2 || off > 0.05 {
					t.Errorf("%s: писк на %.0f с не на месте: %.2f, перед ним %.2f", label, s, on, off)
				}
			}
		}
	}
}

// Копия для просмотра и метка цвета: браузер понимает только полную
func TestCopyColor(t *testing.T) {
	const h264 = "Video: h264 (High) (avc1), "
	for _, c := range []struct {
		line string
		h    int
		want bool
	}{
		{h264 + "yuv420p(tv, smpte170m/unknown/unknown, progressive), 1920x1080", 1080, true},
		{h264 + "yuv420p(tv, smpte170m/bt709/unknown, progressive), 1920x1080", 1080, true},
		{h264 + "yuv420p(tv, smpte170m, progressive), 1920x1080", 1080, false},
		{h264 + "yuv420p(tv, bt709/unknown/unknown, progressive), 1920x1080", 1080, false},
		{h264 + "yuv420p(tv, bt709/unknown/unknown, progressive), 640x360", 360, true},
		{h264 + "yuv420p(tv, bt470bg/unknown/unknown, progressive), 640x360", 360, false},
		{h264 + "yuvj420p(pc, progressive), 1920x1080", 1080, true},
		{h264 + "yuvj420p(pc, bt709, progressive), 1920x1080", 1080, false},
		{h264 + "yuv420p(progressive), 1920x1080", 1080, false},
		{"Video: vp9 (Profile 0), yuv420p(tv, smpte170m/unknown/unknown), 1920x1080", 1080, false},
	} {
		if got := tagMisread(c.line, c.h); got != c.want {
			t.Errorf("%s: %v", c.line, got)
		}
	}
	m := newMontFixture(t)
	red := "color=c=0xc83c28:s=1280x720:r=25:d=0.2"
	for name, args := range map[string][]string{
		"hd.mp4":  {"-vf", "scale=out_color_matrix=bt709,format=yuv420p", "-c:v", "libx264"},
		"601.mp4": {"-vf", "scale=out_color_matrix=bt601,format=yuv420p,setparams=colorspace=smpte170m", "-c:v", "libx264"},
		"rgb.mov": {"-pix_fmt", "rgb24", "-c:v", "qtrle"},
	} {
		src := m.make(name, append([]string{"-f", "lavfi", "-i", red}, args...)...)
		for _, scale := range []int{0, 2, 4} {
			out := filepath.Join(t.TempDir(), "copy.mp4")
			o := proxyOpts{video: true, scale: scale, si: m.info(src)}
			if msg, err := exec.Command(m.ffm, proxyArgs(src, out, o)...).CombinedOutput(); err != nil {
				t.Fatalf("%s: %s", name, msg)
			}
			line := m.info(out).line
			if matrix, prim, trc, _ := colorTags(line); matrix == "" || prim == "" || trc == "" {
				t.Errorf("%s, качество %d: метка неполная: %s", name, scale, strings.TrimSpace(line))
			}
			for i, v := range [3]float64{200, 60, 40} {
				nearly(t, fmt.Sprint(name, scale), m.rgbOf(out)[i], v, 5)
			}
		}
	}
}

// Звук с места читают «Разделить», речь, замеры: до начала картинки он тоже есть
func TestSoundCut(t *testing.T) {
	m := newMontFixture(t)
	for _, ext := range []string{"mp4", "mkv", "ts"} {
		src := m.make("late."+ext, "-itsoffset", "1", "-f", "lavfi", "-i", "color=gray:s=64x64:r=25:d=2", "-f", "lavfi", "-i", "aevalsrc='0.5*sin(2*PI*1000*t)*between(t,0.5,0.8)':s=48000:d=3",
			"-c:v", "libx264", "-c:a", "aac")
		for _, from := range []float64{0, 0.3} {
			out := filepath.Join(t.TempDir(), "cut.wav")
			if msg, err := exec.Command(m.ffm, speechCutArgs(m.mi(src), src, from, from+2, "48000", out)...).CombinedOutput(); err != nil {
				t.Fatalf("%s", msg)
			}
			s := m.pcm(out)
			if on, off := rms(s, 0.55-from, 0.75-from), rms(s, 0.35-from, 0.45-from); on < 0.3 || off > 0.02 || math.Abs(float64(len(s))/48000-2) > 0.05 {
				t.Errorf("%s с %.1f: писк %.2f, перед ним %.2f, длина %.2f", ext, from, on, off, float64(len(s))/48000)
			}
		}
	}
}

func (m *montFixture) mi(p string) MediaInfo { return getMediaInfo(m.ffm, p) }
