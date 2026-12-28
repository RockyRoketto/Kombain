package main

import (
	"crypto/sha256"
	"encoding/hex"
	"fmt"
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
		"один/wav":           "27f152ccce3c",
		"один/gif":           "196a61c2a37e",
		"один/кадр":          "31272980499d",
		"слои/wav":           "27f152ccce3c",
		"слои/gif":           "6fc5a1cd3a26",
		"слои/кадр":          "3fc7e7a4f156",
		"ключи/wav":          "3110f0692f06",
		"ключи/gif":          "9f96ad0ddb39",
		"ключи/кадр":         "ce970fe85eda",
		"режим/wav":          "69637db43ebf",
		"режим/gif":          "e71a0cb98129",
		"режим/кадр":         "05a5c237cde8",
		"10 бит/wav":         "6a768b7e70ee",
		"10 бит/gif":         "e823839fa1c4",
		"10 бит/кадр":        "fd8d73d39955",
		"корректировка/mp4":  "10156e0f7b27",
		"корректировка/webm": "d15a2cee3b6b",
		"корректировка/wav":  "27f152ccce3c",
		"корректировка/gif":  "b647905303fd",
		"корректировка/кадр": "1bdc3dc39274",
		"10 бит/mp4":         "bcc5d83ad223",
		"10 бит/webm":        "3d44fa5f7afc",
		"ключи/mp4":          "a9506a937279",
		"ключи/webm":         "acce106373fc",
		"один/mp4":           "fd226a3200e2",
		"один/webm":          "fd226a3200e2",
		"режим/mp4":          "710c7257fd7b",
		"режим/webm":         "710c7257fd7b",
		"слои/mp4":           "b68408e6fe5b",
		"слои/webm":          "b68408e6fe5b",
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
			sum := sha256.Sum256([]byte(strings.ReplaceAll(text, tmp, "TMP")))
			key := name + "/" + ext
			if got := hex.EncodeToString(sum[:6]); got != want[key] {
				t.Errorf("%q: %q,", key, got)
			}
		}
	}
}
