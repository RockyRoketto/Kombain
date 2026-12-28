package main

import (
	"context"
	"os/exec"
	"testing"
)

// Клип с переходом собрали в композицию, а сосед остался файлом: ролик в 4:2:0, как в mp4, вне перехода совпадает точка в точку,
// внутри расходится только на округление. Сразу в RGB сравнивать нельзя: дорожка без композиции идёт после xfade в 4:4:4.
func TestCompTransFile(t *testing.T) {
	m := newMontFixture(t)
	a := m.movie("a.mov", "testsrc2=s=320x240:r=10", 2, 440, compX264...)
	b := m.movie("b.mov", "smptebars=s=320x240:r=10", 2, 660, compX264...)
	const size = 320 * 240 * 3 / 2
	yuv := func(p Project) []byte {
		t.Helper()
		si, err := timelineInfo(context.Background(), m.ffm, p, formats["mp4"])
		if err != nil {
			t.Fatal(err)
		}
		args := append([]string{"-nostdin", "-v", "error"}, si.inputs...)
		out, err := exec.Command(m.ffm, append(args, "-filter_complex", si.graph+";[v]format=yuv420p[z];[a]anullsink", "-map", "[z]", "-f", "rawvideo", "-")...).Output()
		if err != nil || len(out) != 20*size {
			t.Fatalf("%d байт, %v", len(out), err)
		}
		return out
	}
	for _, kind := range []string{"fade", "wipeleft"} {
		first, second := Clip{Path: a, Len: 1}, Clip{Path: b, From: 0.5, Len: 1, At: 1, TrIn: &Trans{Kind: kind, Dur: 0.6}}
		flat := yuv(tracks([]Clip{first, second}))
		pack := func(c Clip) Clip {
			c.Path, c.Comp = "", 1
			return c
		}
		for name, p := range map[string]Project{
			"второй": withComps(tracks([]Clip{first, pack(second)}), inComp(1, []Clip{{Path: b}})),
			"первый": withComps(tracks([]Clip{pack(first), second}), inComp(1, []Clip{{Path: a}})),
		} {
			got := yuv(p)
			for n := range 20 {
				top := 0
				if n >= 7 && n <= 13 { // переход по 3 кадра в обе стороны от стыка, округление заходит ещё на кадр
					top = 3
				}
				for i := n * size; i < (n+1)*size; i++ {
					if d := int(got[i]) - int(flat[i]); d > top || -d > top {
						t.Fatalf("%s, %s клип в композиции: кадр %d расходится на %d", kind, name, n, d)
					}
				}
			}
		}
	}
}
