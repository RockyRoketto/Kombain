package main

import (
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"strings"
	"testing"
)

// Старые проекты собираются тем же графом, что и до слоя-корректировки: суммы сняты с кода до неё.
// Если граф поменяли намеренно, суммы обновить.
func TestOldGraphs(t *testing.T) {
	v := srcInfo{w: 1920, h: 1080, fps: 30, dur: 20, video: true, audio: true, matrix: "bt709"}
	deep, clear := v, srcInfo{w: 800, h: 600, dur: 5, video: true, alpha: true}
	deep.deep = true
	half := 0.5
	keys := &Keys{X: []Key{{S: 0, V: 0.2}, {S: 2, V: 0.8}}, O: []Key{{S: 0, V: 0}, {S: 1, V: 1}}, B: []Key{{S: 0, V: 0}, {S: 2, V: 0.05}},
		GB: []Key{{S: 0, V: 0}, {S: 2, V: 0.5}}, SA: []Key{{S: 0, V: 0}, {S: 2, V: 1}}}
	type item struct {
		c  Clip
		si srcInfo
	}
	want := map[string]string{
		"10 бит/mp4":  "bcc5d83ad223",
		"10 бит/webm": "3d44fa5f7afc",
		"ключи/mp4":   "a9506a937279",
		"ключи/webm":  "acce106373fc",
		"один/mp4":    "fd226a3200e2",
		"один/webm":   "fd226a3200e2",
		"режим/mp4":   "730c1e4829e5",
		"режим/webm":  "730c1e4829e5",
		"слои/mp4":    "b68408e6fe5b",
		"слои/webm":   "b68408e6fe5b",
	}
	for name, rows := range map[string][][]item{
		"один":   {{{Clip{Path: "a.mp4", Len: 5}, v}, {Clip{Path: "b.mp4", At: 7, Len: 3, ColBri: 0.2, FadeIn: 1}, v}}},
		"слои":   {{{Clip{Path: "a.mp4", Len: 5}, v}}, {{Clip{Path: "p.png", At: 1, Len: 3, X: 0.1, Y: 0.1, W: 0.5, H: 0.5, Rot: 20, Op: &half, Blur: 0.02, ShadowA: 0.5}, clear}}},
		"ключи":  {{{Clip{Path: "a.mp4", Len: 5}, v}}, {{Clip{Path: "b.mp4", At: 2, Len: 3, W: 0.5, H: 0.5, Keys: keys}, v}}},
		"режим":  {{{Clip{Path: "a.mp4", Len: 5}, v}}, {{Clip{Path: "b.mp4", At: 1, Len: 2, Blend: "multiply"}, v}, {Clip{Path: "b.mp4", At: 3, Len: 2, TrIn: &Trans{Kind: "fade", Dur: 0.5}}, v}}},
		"10 бит": {{{Clip{Path: "a.mov", Len: 5, KeyColor: "#00ff00"}, deep}}, {{Clip{Path: "b.mov", At: 1, Len: 2, ColSat: -1}, deep}}},
	} {
		for _, ext := range []string{"mp4", "webm"} {
			var p Project
			for _, r := range rows {
				var tr Track
				for _, i := range r {
					tr.Clips = append(tr.Clips, i.c)
				}
				p.Tracks = append(p.Tracks, tr)
			}
			p.In, p.Out = 0.5, 4.5
			p.fit()
			var list [][]tlClip
			for t1, r := range rows {
				var l []tlClip
				for i := range r {
					c, err := tlPrepare(p.Tracks[t1].Clips[i], r[i].si)
					if err != nil {
						t.Fatal(err)
					}
					l = append(l, c)
				}
				list = append(list, l)
			}
			si, err := tlPlan(list, p, formats[ext])
			if err != nil {
				t.Fatal(err)
			}
			sum := sha256.Sum256([]byte(fmt.Sprint(strings.Join(si.inputs, " "), si.graph, si.alpha)))
			key := name + "/" + ext
			if got := hex.EncodeToString(sum[:6]); got != want[key] {
				t.Errorf("%q: %q,", key, got)
			}
		}
	}
}
