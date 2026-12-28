package main

import (
	"fmt"
	"testing"
)

// Кадр n клипа со скоростью — кадр файла floor(n·speed), как в просмотре: на дорожке, в композиции и в куске между метками вывода
func TestSpeedFrames(t *testing.T) {
	m := newMontFixture(t)
	t.Setenv("LOCALAPPDATA", t.TempDir())
	// яркость кадра — его номер, шаг 3
	src := m.make("steps.mp4", "-f", "lavfi", "-i", "color=black:s=64x64:r=30:d=2,format=yuv420p,geq=lum='16+3*N':cb=128:cr=128",
		"-c:v", "libx264", "-preset", "ultrafast", "-crf", "1", "-pix_fmt", "yuv420p")
	mp4 := formats["mp4"]
	file, _ := m.adjFrames(tracks([]Clip{{Path: src, Len: 2}}), mp4)
	if len(file) != 60 {
		t.Fatalf("в файле %d кадров", len(file))
	}
	check := func(name string, p Project, first, count int, speed float64) {
		t.Helper()
		got, _ := m.adjFrames(p, mp4)
		if len(got) != count {
			t.Errorf("%s: кадров %d, нужно %d", name, len(got), count)
			return
		}
		var want [][]byte
		for n := range got {
			want = append(want, file[min(int(float64(first+n)*speed+1e-6), 59)])
		}
		m.worst(name, want, got, 2, 1)
	}
	for _, s := range []float64{0.5, 1.5, 2, 3} {
		clip := Clip{Path: src, Len: 2, Speed: s}
		count := int(60/s + 0.5)
		check(fmt.Sprintf("клип %g", s), tracks([]Clip{clip}), 0, count, s)
		check(fmt.Sprintf("композиция %g", s), withComps(tracks([]Clip{{Comp: 1, Len: 2, Speed: s}}), inComp(1, []Clip{{Path: src}})), 0, count, s)
		for _, a := range []int{4, 5} {
			p := tracks([]Clip{clip})
			p.In, p.Out = float64(a)/30, float64(a+8)/30
			check(fmt.Sprintf("клип %g с кадра %d", s, a), p, a, 8, s)
			p = withComps(tracks([]Clip{{Comp: 1, Len: 2, Speed: s}}), inComp(1, []Clip{{Path: src}}))
			p.In, p.Out = float64(a)/30, float64(a+8)/30
			check(fmt.Sprintf("композиция %g с кадра %d", s, a), p, a, 8, s)
		}
	}
}

// Картинка у метки между кадрами файла берётся раньше, а звук не сдвигается: щелчок стоит на своём месте
func TestSpeedSound(t *testing.T) {
	m := newMontFixture(t)
	src := m.make("beep.mkv", "-f", "lavfi", "-i", "color=black:s=64x64:r=30:d=2", "-f", "lavfi", "-i", "aevalsrc='if(gte(t,1),0.5*sin(2*PI*500*t),0)':s=48000:d=2",
		"-c:v", "libx264", "-preset", "ultrafast", "-c:a", "pcm_s16le")
	start := func(frame float64) float64 { // на какой секунде дорожки начался звук
		p := tracks([]Clip{{Path: src, Len: 2, Speed: 0.5}})
		p.In, p.Out = frame/30, 3
		s, at := m.sound(p), 0
		for at < len(s) && s[at] < 0.1 && s[at] > -0.1 {
			at++
		}
		return p.In + float64(at)/48000
	}
	// с 30-го и 32-го кадра файл режется ровно, с 31-го посередине кадра. atempo сам сдвигает начало, поэтому сверка с соседями
	even := (start(30) + start(32)) / 2
	nearly(t, "начало звука", start(31), even, 0.012)
}
