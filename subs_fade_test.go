package main

import (
	"bytes"
	"fmt"
	"math"
	"os/exec"
	"strings"
	"testing"
)

func TestSubsFxFadeFit(t *testing.T) {
	s := Subs{Fx: SubFx{K: "fade", Dur: 9, Out: true, Str: 1}}.fit()
	if s.Fx.Dur != 0.6 || !s.Fx.Out || s.Fx.Cps != subsFxCps || s.Fx.Str != 0 {
		t.Fatalf("fade %+v", s.Fx)
	}
	s = Subs{Fx: SubFx{K: "blur", Out: true, Cps: 5}}.fit()
	if s.Fx.Str != subsStrDef || s.Fx.Dur != subsFxDur || s.Fx.Out || s.Fx.Cps != 0 {
		t.Fatalf("blur %+v", s.Fx)
	}
}

func TestSubsFadeTimes(t *testing.T) {
	fx := SubFx{Cps: 20, Dur: 0.3, Out: true}
	if step, one := subsFadeTimes(fx, 10, 4); step != 0.05 || one != 0.3 {
		t.Fatalf("длинная реплика: %v %v", step, one)
	}
	// короткая: проступание и угасание вместе не длиннее реплики
	step, one := subsFadeTimes(fx, 30, 1)
	if in := 29*step + one; math.Abs(in-subsFadeBoth) > 1e-9 {
		t.Fatalf("короткая реплика: %v", in)
	}
	if step, _ = subsFadeTimes(fx, 1, 1); step != 0 {
		t.Fatalf("одна буква: %v", step)
	}
}

func TestSubsFxFade(t *testing.T) {
	c := []SubCue{{Start: 1, End: 3, Text: "да {я}"}}
	out := subsASS(c, Subs{Fx: SubFx{K: "fade", Cps: 10, Dur: 0.2, Out: true}}.fit(), 640, 360)
	for _, want := range []string{
		"0:00:01.00,0:00:03.00,Default",
		// 5 знаков: шаг 0,1 с, угасание начинается за 0,6 с до конца, последний гаснет ровно к концу
		`{\1a&HFF&\3a&HFF&\t(0,200,\1a&H00&\3a&H00&)\t(1400,1600,\1a&HFF&\3a&HFF&)}д`,
		`\t(400,600,\1a&H00&\3a&H00&)\t(1800,2000,\1a&HFF&\3a&HFF&)}\}`,
	} {
		if !strings.Contains(out, want) {
			t.Fatalf("%q: %s", want, out)
		}
	}
	// с подложкой обводка букв спрятана, без «Гаснет в конце» второго перехода нет
	out = subsASS(c, Subs{Back: "#000000", Fx: SubFx{K: "fade", Cps: 10, Dur: 0.2}}.fit(), 640, 360)
	if !strings.Contains(out, `{\1a&HFF&\t(0,200,\1a&H00&)}д`) || !strings.Contains(out, `\q2\3a&HFF&\pos(`) {
		t.Fatalf("подложка: %s", out)
	}
	if out = subsASS([]SubCue{{Start: 0, End: 1, Text: " "}}, Subs{Fx: SubFx{K: "fade"}}.fit(), 640, 360); strings.Count(out, "Dialogue") != 1 {
		t.Fatalf("пустая реплика: %s", out)
	}
}

func TestSubsFxBlur(t *testing.T) {
	c := []SubCue{{Start: 0, End: 2, Text: "раз два", W: []float64{0, 1}}}
	out := subsASS(c, Subs{Size: 0.1, Fx: SubFx{K: "blur", Dur: 0.3, Str: 0.5}}.fit(), 640, 360)
	for _, want := range []string{
		"Dialogue: 0,0:00:01.00,0:00:01.30,Default", // силуэт
		`\blur5.40\1a&HFE&\3a&HFF&\4a&HFF&\shad0.01\t(0,300,\blur0)\t(0,300,2,\4a&H00&)}два`,
		"Dialogue: 1,0:00:01.00,0:00:01.30,Default", // заливка
		`\bord0\blur5.40\1a&HFF&\t(0,300,\blur0\1a&H00&)}два`,
		"Dialogue: 1,0:00:01.30,0:00:02.00,Default",
	} {
		if !strings.Contains(out, want) {
			t.Fatalf("%q: %s", want, out)
		}
	}
	// с подложкой силуэта нет
	out = subsASS(c, Subs{Back: "#000000", Fx: SubFx{K: "blur"}}.fit(), 640, 360)
	if strings.Contains(out, `\shad`) || strings.Contains(out, `\bord0`) {
		t.Fatalf("подложка: %s", out)
	}
	// больше предела libass не просим
	out = subsASS(c, Subs{Size: 0.2, Fx: SubFx{K: "blur", Str: 1}}.fit(), 3840, 2160)
	if !strings.Contains(out, `\blur100.00`) {
		t.Fatalf("предел: %s", out)
	}
}

// Реплика, начатая до метки вывода (или до снимка кадра), сохраняет настоящее время: эффект не начинается заново
func TestSubsWhole(t *testing.T) {
	cues := []SubCue{{Start: 0, End: 4, Text: "а б", W: []float64{0, 2}}, {Start: 5, End: 7, Text: "в"}, {Start: 9, End: 10, Text: "г"}}
	got, shift := subsWhole(cues, 3, 3)
	if shift != 3 || len(got) != 2 || got[0].Start != 0 || got[0].W[1] != 2 || got[1].End != 7 {
		t.Fatalf("разрезана: %v %+v", shift, got)
	}
	// начало не разрезано: времена от начала результата, конец не обрезан, исходные реплики не тронуты
	got, shift = subsWhole(cues, 4.5, 1)
	if shift != 0 || len(got) != 1 || got[0].Start != 0.5 || got[0].End != 2.5 || cues[1].Start != 5 {
		t.Fatalf("целая: %v %+v %+v", shift, got, cues)
	}
}

// Кадр посреди реплики и кусок от метки совпадают с тем же кадром полного ролика
func TestSubsCutFrame(t *testing.T) {
	ffm, err := exec.LookPath("ffmpeg")
	if err != nil {
		t.Skip("нет ffmpeg")
	}
	base := t.TempDir()
	t.Setenv("LOCALAPPDATA", base)
	t.Setenv("XDG_CACHE_HOME", base)
	run := func(args ...string) []byte {
		t.Helper()
		out, err := exec.Command(ffm, append([]string{"-v", "error", "-y"}, args...)...).Output()
		if err != nil {
			t.Fatalf("%v: %v", args, err)
		}
		return out
	}
	cues := []SubCue{{Start: 0.2, End: 1.9, Text: "раз два три"}}
	for _, k := range []string{"word", "type", "fade", "blur"} {
		for _, fps := range []float64{25, 29.97} {
			frame := func(offset float64, n int) []byte {
				si := srcInfo{w: 320, h: 180, dur: 2 - offset, graph: "color=c=0x305080:s=320x180:d=" + secs(2-offset) + ":r=" + rateStr(fps) + "[v]"}
				at := float64(int(offset*fps+0.5)) / fps
				if err := subsPlan(&si, Subs{Cues: cues, Mode: subsModeBurn, Size: 0.15, Pos: "center", Fx: SubFx{K: k, Out: true}}, Format{}, at, 0); err != nil {
					t.Fatal(err)
				}
				return run("-filter_complex", si.graph+fmt.Sprintf(";[v]select=eq(n\\,%d)[o]", n), "-map", "[o]", "-frames:v", "1", "-pix_fmt", "gray", "-f", "rawvideo", "-")
			}
			full, cut := frame(0, 25), frame(0.8, 25-int(0.8*fps+0.5))
			if len(full) != 320*180 || !bytes.Equal(full, cut) {
				t.Errorf("%s, %v к/с: кадр от метки не такой, как в полном ролике (%d, %d байт)", k, fps, len(full), len(cut))
			}
		}
	}
}
