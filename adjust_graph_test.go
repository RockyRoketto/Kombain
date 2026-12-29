package main

import (
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"path/filepath"
	"strings"
	"testing"
)

// Проекты без композиций собираются тем же графом, что и до них: суммы сняты с кода до корректировки (mp4, webm) и до композиций (остальное). «Режим» обновлён 2026-12-28: переход на прозрачном слое больше не темнит дважды.
// Если граф поменяли намеренно, суммы обновить.
func TestOldGraphs(t *testing.T) {
	tmp := t.TempDir()
	t.Setenv("LOCALAPPDATA", tmp)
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
		"один/wav":           "5b978f8b888e",
		"один/gif":           "5d05d2a19ade",
		"один/кадр":          "9af536fc9e01",
		"слои/wav":           "5b978f8b888e",
		"слои/gif":           "496324659a4d",
		"слои/кадр":          "af3a2ad0d590",
		"ключи/wav":          "4b28e4683daf",
		"ключи/gif":          "fbe5562ac049",
		"ключи/кадр":         "6f3f0ddd9cde",
		"режим/wav":          "518ec23d5c49",
		"режим/gif":          "dbe90208fce1",
		"режим/кадр":         "b1304ba04fcd",
		"10 бит/wav":         "4d646c8f901a",
		"10 бит/gif":         "64861b1ccf74",
		"10 бит/кадр":        "07cfd126ed49",
		"корректировка/mp4":  "7f478464806c",
		"корректировка/webm": "edf705566579",
		"корректировка/wav":  "5b978f8b888e",
		"корректировка/gif":  "550a190a38ea",
		"корректировка/кадр": "1d720af166bc",
		"10 бит/mp4":         "c7205b6d5e2b",
		"10 бит/webm":        "6ce94740acd4",
		"ключи/mp4":          "55eb961c90c2",
		"ключи/webm":         "8e45ae76c9be",
		"один/mp4":           "a908de38a61e",
		"один/webm":          "a908de38a61e",
		"режим/mp4":          "9d6dd2a8be48",
		"режим/webm":         "9d6dd2a8be48",
		"слои/mp4":           "052e88519305",
		"слои/webm":          "5f99d335ceff",
	}
	for name, rows := range map[string][][]item{
		"один":          {{{Clip{Path: "a.mp4", Len: 5}, v}, {Clip{Path: "b.mp4", At: 7, Len: 3, ColBri: 0.2, FadeIn: 1}, v}}},
		"слои":          {{{Clip{Path: "a.mp4", Len: 5}, v}}, {{Clip{Path: "p.png", At: 1, Len: 3, X: 0.1, Y: 0.1, W: 0.5, H: 0.5, Rot: 20, Op: &half, Blur: 0.02, ShadowA: 0.5}, clear}}},
		"ключи":         {{{Clip{Path: "a.mp4", Len: 5}, v}}, {{Clip{Path: "b.mp4", At: 2, Len: 3, W: 0.5, H: 0.5, Keys: keys}, v}}},
		"режим":         {{{Clip{Path: "a.mp4", Len: 5}, v}}, {{Clip{Path: "b.mp4", At: 1, Len: 2, Blend: "multiply"}, v}, {Clip{Path: "b.mp4", At: 3, Len: 2, TrIn: &Trans{Kind: "fade", Dur: 0.5}}, v}}},
		"10 бит":        {{{Clip{Path: "a.mov", Len: 5, KeyColor: "#00ff00"}, deep}}, {{Clip{Path: "b.mov", At: 1, Len: 2, ColSat: -1}, deep}}},
		"корректировка": {{{Clip{Path: "a.mp4", Len: 5}, v}}, {{Clip{At: 1, Len: 3, Adj: &Adj{K: "ell", F: 0.5, Px: 0.02}, ColBri: 0.2, Blur: 0.02}, srcInfo{}}}, {{Clip{Path: "p.png", At: 1, Len: 3}, clear}}},
	} {
		for _, ext := range []string{"mp4", "webm", "wav", "gif", "кадр"} {
			var p Project
			for _, r := range rows {
				var tr Track
				for _, i := range r {
					tr.Clips = append(tr.Clips, i.c)
				}
				p.Tracks = append(p.Tracks, tr)
			}
			p.In, p.Out = 0.5, 4.5
			f := formats[ext]
			if ext == "кадр" { // как в saveMontFrame; 3 с — внутри перехода у «режим»
				f, p.In, p.Out, p.still = Format{Kind: "anim"}, 3, 3+1e-6, true
			}
			p.fit()
			var list [][]tlClip
			for t1, r := range rows {
				var l []tlClip
				for i := range r {
					if r[i].c.Adj != nil {
						l = append(l, tlAdjClip(p.Tracks[t1].Clips[i]))
						continue
					}
					c, err := tlPrepare(p.Tracks[t1].Clips[i], r[i].si)
					if err != nil {
						t.Fatal(err)
					}
					l = append(l, c)
				}
				list = append(list, l)
			}
			si, err := tlPlan(list, p, f)
			if err != nil {
				t.Fatal(err)
			}
			text := fmt.Sprint(strings.Join(si.inputs, " "), si.graph, si.alpha)
			if si.still > 0 {
				text += fmt.Sprint(si.still)
			}
			// путь к маске корректировки у каждой системы свой (папка кэша и разделитель), в сумму он не входит
			text = strings.ReplaceAll(text, subsDir()+string(filepath.Separator), "SUBS/")
			sum := sha256.Sum256([]byte(strings.ReplaceAll(text, tmp, "TMP")))
			key := name + "/" + ext
			if got := hex.EncodeToString(sum[:6]); got != want[key] {
				t.Errorf("%q: %q,", key, got)
			}
		}
	}
}
