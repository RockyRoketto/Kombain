package main

import (
	"bytes"
	"context"
	"image"
	"image/png"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"testing"

	"github.com/pdfcpu/pdfcpu/pkg/pdfcpu/types"
)

// Правки по итогам проверки 2026-12-29: каждая проверка держит одну найденную ошибку

func TestFitSource(t *testing.T) {
	base := func(codec string) []string { return []string{"-c:a", codec, "-b:a", "128k"} }
	for _, c := range []struct {
		codec, want string
		si          srcInfo
	}{
		{"libopus", "-af " + opusLayouts, srcInfo{audio: true, ahz: 48000, ach: "5.1(side)"}},
		{"libvorbis", "-ar 44100", srcInfo{audio: true, ahz: 22050, ach: "mono"}},
		{"libvorbis", "-ar 44100 -ac 6", srcInfo{audio: true, ahz: 96000, ach: "7.1"}},
		{"libvorbis", "", srcInfo{audio: true, ahz: 48000, ach: "stereo"}},
		{"wmav2", "-ar 48000", srcInfo{audio: true, ahz: 96000, ach: "stereo"}},
		{"aac", "", srcInfo{audio: true, ahz: 96000, ach: "stereo"}},
		{"libopus", "", srcInfo{audio: true, graph: "[0]x[v]"}},
	} {
		if got := strings.Join(fitSource(base(c.codec), c.si)[4:], " "); got != c.want {
			t.Errorf("%s %+v: %q, want %q", c.codec, c.si, got, c.want)
		}
	}
}

func TestFitSourceMonoRate(t *testing.T) {
	for codec, want := range map[string]string{"libopus": "256k", "libvorbis": "192k", "aac": "320k"} {
		a := fitSource([]string{"-c:a", codec, "-b:a", "320k"}, srcInfo{audio: true, ahz: 44100, ach: "mono"})
		if a[3] != want {
			t.Errorf("%s: %s, want %s", codec, a[3], want)
		}
	}
}

func TestBuildArgsCoverAndHeight(t *testing.T) {
	cover := buildArgs(formats["mp4"], StartReq{}, "a.mp3", "a.mp4", srcInfo{audio: true, dur: 3}, false, nil)
	if !slices.Contains(cover, "-vn") {
		t.Errorf("cover: %v", cover)
	}
	odd := buildArgs(formats["mp4"], StartReq{Height: "721"}, "a.mov", "a.mp4", srcInfo{audio: true, video: true, w: 1280, h: 720}, false, nil)
	if slices.Contains(odd, "-vn") || !slices.Contains(odd, "scale=-2:720") {
		t.Errorf("odd: %v", odd)
	}
	sub := buildArgs(formats["mkv"], StartReq{}, "a.mp4", "a.mkv", srcInfo{audio: true, video: true, movText: true}, false, nil)
	if i := slices.Index(sub, "-c:s"); i < 0 || sub[i+1] != "srt" {
		t.Errorf("mov_text: %v", sub)
	}
}

func TestPlanRateRotated(t *testing.T) {
	flat := srcInfo{dur: 60, w: 1080, h: 1920, fps: 30, audio: true}
	side := srcInfo{dur: 60, w: 1920, h: 1080, fps: 30, audio: true, rotated: true}
	a, err := planRate(10<<20, flat, StartReq{ABR: 128})
	b, err2 := planRate(10<<20, side, StartReq{ABR: 128})
	if err != nil || err2 != nil || a.height == "" || a != b {
		t.Fatalf("%+v %v, %+v %v", a, err, b, err2)
	}
}

func TestPDFCropRotated(t *testing.T) {
	const mm = 72 / 25.4
	src := filepath.Join(t.TempDir(), "a.pdf")
	pdfMiniW(t, src, 300)
	c := context.Background()
	for _, k := range []struct {
		rot  int
		want [4]float64 // сколько срезано: слева, снизу, справа, сверху на неповёрнутом листе
	}{{0, [4]float64{4, 3, 2, 1}}, {90, [4]float64{1, 4, 3, 2}}, {180, [4]float64{2, 1, 4, 3}}, {270, [4]float64{3, 2, 1, 4}}, {-90, [4]float64{3, 2, 1, 4}}} {
		ctx, err := pdfOpen(c, src, "")
		if err != nil {
			t.Fatal(err)
		}
		d, _, inh, err := ctx.PageDict(c, 1, false)
		if err != nil {
			t.Fatal(err)
		}
		m := inh.MediaBox
		d.Update("Rotate", types.Integer(k.rot))
		d.Update("CropBox", types.NewRectangle(m.LL.X+10, m.LL.Y+10, m.UR.X-10, m.UR.Y-10).Array())
		if err := pdfCropPage(c, ctx, 1, 1, 2, 3, 4); err != nil {
			t.Fatal(err)
		}
		_, _, inh, _ = ctx.PageDict(c, 1, false)
		b := inh.CropBox
		got := [4]float64{b.LL.X - m.LL.X - 10, b.LL.Y - m.LL.Y - 10, m.UR.X - 10 - b.UR.X, m.UR.Y - 10 - b.UR.Y}
		for i := range got {
			if d := got[i] - k.want[i]*mm; d > .01 || d < -.01 {
				t.Errorf("rotate %d: %v, want %v mm", k.rot, got, k.want)
				break
			}
		}
		if err := pdfCropPage(c, ctx, 1, 0, 150, 0, 150); err == nil || !strings.Contains(pdfErrText(err), "1") {
			t.Error("margins wider than the page: no error")
		}
	}
}

func TestSportWords(t *testing.T) {
	for req, ball := range map[string]string{
		"football ball on a table": "soccer", "table tennis": "table tennis", "ping pong": "table tennis", "boxing": "boxing gloves"} {
		if m := sportMatches(req); len(m) == 0 || !strings.Contains(m[0].items[0], ball) {
			t.Errorf("%s: %v", req, m)
		}
	}
	if m := sportMatches("gift box"); len(m) != 0 {
		t.Errorf("gift box: %v", m)
	}
	if got := sportFixSoccer("футбол", "a football jersey near a football stadium and a football"); got != "a soccer jersey near a soccer stadium and a soccer ball" {
		t.Error(got)
	}
}

func TestBoardItemsNull(t *testing.T) {
	var l boardItems
	if err := l.UnmarshalJSON([]byte("null")); err != nil || len(l) != 0 {
		t.Fatal(l, err)
	}
}

func TestGenInitFit(t *testing.T) {
	enc := func(w, h int) []byte {
		var b bytes.Buffer
		png.Encode(&b, image.NewNRGBA(image.Rect(0, 0, w, h)))
		return b.Bytes()
	}
	_, w, h, err := genInitFit(enc(1344, 768), 1344, 768, 1024, 1024)
	if err != nil || w != 1344 || h != 768 {
		t.Fatal(w, h, err)
	}
	b, w, h, err := genInitFit(enc(4096, 2048), 4096, 2048, 1024, 1024)
	cfg, _ := png.DecodeConfig(bytes.NewReader(b))
	if err != nil || w != 1448 || h != 728 || cfg.Width != w || cfg.Height != h {
		t.Fatal(w, h, cfg, err)
	}
}

// «Сжать» с «Перезаписать» без выигрыша: чужой файл с именем будущего результата цел
func TestCompressNoGainKeepsNeighbour(t *testing.T) {
	ffm, err := exec.LookPath("ffmpeg")
	if err != nil {
		t.Skip("нет ffmpeg")
	}
	dir := t.TempDir()
	src, mine := filepath.Join(dir, "clip.mov"), filepath.Join(dir, "clip.mp4")
	if out, err := exec.Command(ffm, "-v", "error", "-f", "lavfi", "-i", "testsrc2=s=640x360:d=2", "-pix_fmt", "yuv420p", "-c:v", "libx264", "-crf", "51", src).CombinedOutput(); err != nil {
		t.Skipf("%s", out)
	}
	os.WriteFile(mine, []byte("mine"), 0o644)
	s := &Server{}
	s.run(StartReq{Files: []string{src}, Format: "small", Codec: "h264", CRF: 10, ABR: 128, Preset: "ultrafast", SameDir: true, Overwrite: true, Jobs: 1}, ffm)
	if s.files[0].Status != "kept" {
		t.Fatalf("%+v", s.files[0])
	}
	if b, _ := os.ReadFile(mine); string(b) != "mine" {
		t.Errorf("сосед испорчен: %q", b)
	}
}

// Лимит в МБ у файла без видео: звук и песня с обложкой укладываются, слишком малый лимит — понятная ошибка
func TestTargetSoundOnly(t *testing.T) {
	ffm, err := exec.LookPath("ffmpeg")
	if err != nil {
		t.Skip("нет ffmpeg")
	}
	dir := t.TempDir()
	wav, song := filepath.Join(dir, "a.wav"), filepath.Join(dir, "song.mp3")
	for _, a := range [][]string{
		{"-f", "lavfi", "-i", "anoisesrc=d=60:r=44100:a=0.3", "-ac", "2", wav},
		{"-f", "lavfi", "-i", "color=red:s=64x64", "-frames:v", "1", filepath.Join(dir, "c.jpg")},
		{"-i", wav, "-i", filepath.Join(dir, "c.jpg"), "-map", "0:a", "-map", "1:v", "-c:v", "mjpeg", "-disposition:v", "attached_pic", "-b:a", "192k", song},
	} {
		if out, err := exec.Command(ffm, append([]string{"-v", "error"}, a...)...).CombinedOutput(); err != nil {
			t.Fatalf("%s", out)
		}
	}
	for _, f := range []string{"mp4", "mp4h265", "webm", "avi264"} {
		for _, mb := range []float64{0.5, 0.1} {
			s := &Server{}
			s.run(StartReq{Files: []string{wav, song}, Format: f, CRF: 23, ABR: 192, OutDir: filepath.Join(dir, f), TargetMB: mb, Overwrite: true, Jobs: 2}, ffm)
			for _, x := range s.files {
				if mb < 0.2 {
					if x.Status != "error" || !strings.Contains(x.Hint, "в 0,1 МБ") {
						t.Errorf("%s %s: %+v", f, x.Name, x)
					}
				} else if x.Status != "ok" || x.DstSize > 1<<19 || x.DstSize < 1<<18 {
					t.Errorf("%s %s: %+v", f, x.Name, x)
				}
			}
		}
	}
}

// «Баннеры»: JPG и WebP большого PNG делаются из полноцветной картинки нужного размера, а не из ужатой до 256 цветов
func TestBannersFullColour(t *testing.T) {
	ffm, err := exec.LookPath("ffmpeg")
	if err != nil {
		t.Skip("нет ffmpeg")
	}
	dir := t.TempDir()
	src, ref := filepath.Join(dir, "800x260_R.png"), filepath.Join(dir, "ref.png")
	run := func(a ...string) string {
		out, err := exec.Command(ffm, a...).CombinedOutput()
		if err != nil {
			t.Fatalf("%s", out)
		}
		return string(out)
	}
	run("-v", "error", "-f", "lavfi", "-i", "gradients=s=1600x520:c0=red:c1=blue:c2=lime:n=3:x0=0:y0=0:x1=1600:y1=520,noise=alls=12", "-frames:v", "1", src)
	run("-v", "error", "-i", src, "-vf", "scale=800:260:flags=lanczos", ref)
	if fileSize(ref) <= bannerLimit {
		t.Skipf("PNG нужного размера и так мал: %d", fileSize(ref))
	}
	s := &Server{}
	jpg := filepath.Join(dir, "jpg")
	s.runBanners(BannerReq{Files: []string{src}, JpgDir: jpg, WebpDir: filepath.Join(dir, "webp")}, ffm)
	if s.files[0].Status != "ok" {
		t.Fatalf("%+v", s.files[0])
	}
	psnr := func(p string) float64 {
		out := run("-i", p, "-i", ref, "-lavfi", "[0]format=rgb24[a];[1]format=rgb24[b];[a][b]psnr", "-f", "null", "-")
		_, v, _ := strings.Cut(out, "average:")
		n, _ := strconv.ParseFloat(strings.Fields(v)[0], 64)
		return n
	}
	pal, full := psnr(src), psnr(filepath.Join(jpg, "800x260_R.jpg"))
	t.Logf("PNG %.1f dB, JPG %.1f dB", pal, full)
	if full <= pal {
		t.Errorf("JPG (%.1f dB) не лучше PNG в 256 цветах (%.1f dB)", full, pal)
	}
}
