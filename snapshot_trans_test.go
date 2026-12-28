package main

import (
	"math"
	"os/exec"
	"testing"
)

// Снимок кадра посреди перехода совпадает с тем же кадром ролика: стык, свободные края, короткие клипы, реверс, скорость, фото, слои
func TestMontFrameTrans(t *testing.T) {
	m := newMontFixture(t)
	a := m.make("a.mp4", "-f", "lavfi", "-i", "color=s=160x120:r=10:d=4,format=yuv420p,geq=lum=126+90*sin((X+N*6)/30):cb=128+50*sin((Y+N*3)/20):cr=150", "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p")
	b := m.make("b.mp4", "-f", "lavfi", "-i", "color=s=160x120:r=10:d=4,format=yuv420p,geq=lum=126+90*cos((Y+N*6)/25):cb=110:cr=128+50*sin((X-N*3)/20)", "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p")
	pic := m.png("pic.png", "color=red:s=160x120")
	tr := func(kind string, d float64) *Trans { return &Trans{Kind: kind, Dur: d} }
	anim := Format{Kind: "anim"}
	for _, c := range []struct {
		name string
		p    Project
		at   []int // номера кадров
	}{
		{"стык", tracks([]Clip{{Path: a, From: 1, Len: 1.5}, {Path: b, From: 1, Len: 2, At: 1.5, TrIn: tr("fade", 1)}}), []int{5, 9, 10, 13, 15, 19, 20, 30}},
		{"шторка без запаса", tracks([]Clip{{Path: a, From: 2.5}, {Path: b, Len: 1.5, At: 1.5, TrIn: tr("wipeleft", 1)}}), []int{11, 14, 18}},
		{"свободные края", tracks([]Clip{{Path: a, Len: 2, TrIn: tr("circleopen", 0.8), TrOut: tr("fadeblack", 0.6)}}), []int{0, 3, 7, 8, 15, 19}},
		{"короткие клипы", tracks([]Clip{{Path: a, Len: 1}, {Path: b, From: 1, Len: 0.6, At: 1, TrIn: tr("fade", 2)}, {Path: a, From: 2, Len: 1, At: 1.6, TrIn: tr("slideup", 2)}}), []int{8, 11, 13, 15, 17}},
		{"реверс, скорость, фото", tracks([]Clip{{Path: a, From: 1, Len: 2, Speed: 2, Reverse: true}, {Path: pic, Len: 1, At: 1, TrIn: tr("fade", 0.8)}, {Path: b, From: 1, Len: 1, At: 2, TrIn: tr("zoomin", 0.8)}}), []int{4, 8, 11, 17, 21}},
		{"слои с ключами", tracks([]Clip{{Path: b, Len: 3}}, []Clip{{Path: a, Len: 1.5, W: 0.5, H: 0.5}, {Path: b, From: 1, Len: 1.5, At: 1.5, W: 0.5, H: 0.5, TrIn: tr("fade", 1), FadeOut: 1,
			Keys: &Keys{X: []Key{{S: 1, V: 0}, {S: 2.5, V: 0.5}}}}}), []int{8, 12, 16, 19, 25}},
	} {
		all, _ := m.adjFrames(c.p, anim)
		for _, n := range c.at {
			shot, err := saveMontFrame(m.ffm, c.p, float64(n)/10)
			if err != nil {
				t.Fatalf("%s: кадр %d: %v", c.name, n, err)
			}
			got, err := exec.Command(m.ffm, "-v", "error", "-i", shot, "-f", "rawvideo", "-pix_fmt", "rgba", "-").Output()
			if err != nil || len(got) != len(all[n]) {
				t.Fatalf("%s: кадр %d: %d байт вместо %d, %v", c.name, n, len(got), len(all[n]), err)
			}
			off := func(f []byte) float64 {
				sum := 0.0
				for i := range got {
					sum += math.Abs(float64(got[i]) - float64(f[i]))
				}
				return sum / float64(len(got))
			}
			d := off(all[n])
			if d > 1.5 { // около единицы даёт округление цвета
				t.Errorf("%s: кадр %d отличается от ролика в среднем на %.1f", c.name, n, d)
			}
			for _, k := range []int{n - 1, n + 1} {
				if k >= 0 && k < len(all) && off(all[k]) < d {
					t.Errorf("%s: снимок кадра %d больше похож на кадр %d", c.name, n, k)
				}
			}
		}
	}
}
