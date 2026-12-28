package main

import (
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strings"
	"testing"
)

func TestHWWants(t *testing.T) {
	mp4 := formats["mp4"]
	for _, c := range []struct {
		name      string
		f         Format
		req       StartReq
		w, h, thr int
		want      bool
	}{
		{"авто, 4K", mp4, StartReq{HW: "auto", CRF: 23}, 3840, 2160, 32, true},
		{"авто, 1440p", mp4, StartReq{HW: "auto", CRF: 23}, 2560, 1440, 32, true},
		{"авто, 1080p на мощном процессоре", mp4, StartReq{HW: "auto", CRF: 23}, 1920, 1080, 32, false},
		{"авто, 1080p на слабом", mp4, StartReq{HW: "auto", CRF: 23}, 1920, 1080, 8, true},
		{"видеокарта, 1080p", mp4, StartReq{HW: "gpu", CRF: 23}, 1920, 1080, 32, true},
		{"процессор", mp4, StartReq{HW: "cpu", CRF: 23}, 3840, 2160, 4, false},
		{"без настройки", mp4, StartReq{CRF: 23}, 3840, 2160, 4, false},
		{"сжать", formats["mp4h265"], StartReq{HW: "gpu", CRF: 23, Format: "small"}, 3840, 2160, 4, false},
		{"размер в МБ", mp4, StartReq{HW: "gpu", CRF: 23, TargetMB: 20}, 3840, 2160, 4, false},
		{"свои аргументы", mp4, StartReq{HW: "gpu", CRF: 23, Extra: "-tune film"}, 3840, 2160, 4, false},
		{"без потерь", mp4, StartReq{HW: "gpu"}, 3840, 2160, 4, false},
		{"x264 без CRF", formats["x264ll"], StartReq{HW: "gpu", CRF: 23}, 3840, 2160, 4, false},
		{"AV1", formats["mp4av1"], StartReq{HW: "gpu", CRF: 23}, 3840, 2160, 4, false},
	} {
		if got := hwWants(c.f, c.req, c.w, c.h, c.thr); got != c.want {
			t.Errorf("%s: %v", c.name, got)
		}
	}
	if w, h := hwFrame(srcInfo{w: 3840, h: 2160}, StartReq{Height: "1080"}); w != 1920 || h != 1080 {
		t.Errorf("4K с высотой 1080: %d×%d", w, h)
	}
}

// у каждого формата с H.264 или H.265 и ползунком качества кусок кодека узнаётся и меняется целиком
func TestHWSwap(t *testing.T) {
	n := 0
	for key, f := range formats {
		if !hwWants(f, StartReq{HW: hwGPU, CRF: 23}, 640, 360, 4) {
			continue
		}
		n++
		args := buildArgs(f, StartReq{CRF: 23, ABR: 128, Preset: "slow"}, "a.mov", "b."+f.Ext, srcInfo{w: 640, h: 360}, false, nil)
		for _, e := range hwKinds {
			got := e.swap(args, 23)
			if slices.Contains(got, "-crf") || slices.Contains(got, "libx264") || slices.Contains(got, "libx265") {
				t.Errorf("%s, %s: кодек не заменён: %v", key, e.Kind, got)
			}
			if got[len(got)-1] != args[len(args)-1] || slices.Contains(got, "-tag:v") != slices.Contains(args, "-tag:v") {
				t.Errorf("%s, %s: потеряны остальные аргументы: %v", key, e.Kind, got)
			}
		}
	}
	if n < 10 {
		t.Fatalf("подошло только %d форматов", n)
	}
	if a := strings.Join(hwKinds[0].codecArgs("libx264", "medium", 23), " "); !strings.Contains(a, "-c:v h264_nvenc -preset p4") || !strings.Contains(a, "-cq 28 ") {
		t.Error(a)
	}
	if a := strings.Join(hwKinds[0].codecArgs("libx265", "medium", 51), " "); !strings.Contains(a, "-cq 51 ") {
		t.Error(a)
	}
}

// Кодировщик, который не запускается, не мешает: файл доделывает процессор, а в строке об этом сказано.
// Настоящая видеокарта проверяется, если она есть.
func TestHWConvert(t *testing.T) {
	ffm, err := exec.LookPath("ffmpeg")
	if err != nil {
		t.Skip("нет ffmpeg")
	}
	if b, _ := exec.Command(ffm, "-hide_banner", "-encoders").Output(); !strings.Contains(string(b), "libx264") {
		t.Skip("ffmpeg без x264")
	}
	found := hwFind(ffm)
	dir := t.TempDir()
	src := filepath.Join(dir, "a.mov")
	if b, err := exec.Command(ffm, "-v", "error", "-f", "lavfi", "-i", "testsrc2=s=640x360:d=1", "-pix_fmt", "yuv420p", "-c:v", "libx264", src).CombinedOutput(); err != nil {
		t.Fatal(err, string(b))
	}
	run := func(format string) *FileState {
		s := &Server{ffmpeg: ffm}
		s.run(StartReq{Files: []string{src}, Format: format, CRF: 23, ABR: 128, Preset: "medium", SameDir: true, Overwrite: true, HW: hwGPU}, ffm)
		return s.files[0]
	}
	encoder := func(p string) string { // x264 и x265 подписывают поток, видеокарта нет
		b, _ := os.ReadFile(p)
		if strings.Contains(string(b), "x264 - core") || strings.Contains(string(b), "x265 (build") {
			return "cpu"
		}
		return "gpu"
	}
	for format, codec := range map[string]string{"mp4": "libx264", "mp4h265": "libx265"} {
		if found[codec].Kind == "" {
			continue
		}
		if fs := run(format); fs.Status != "ok" || fs.Msg != "" || encoder(fs.Dst) != "gpu" {
			t.Errorf("%s видеокартой: %s %q %s", format, fs.Status, fs.Msg, encoder(fs.Dst))
		}
	}

	hwFound.Lock()
	hwFound.enc = map[string]hwEnc{"libx264": {Kind: "broken"}}
	hwFound.Unlock()
	defer func() { hwFound.Lock(); hwFound.enc = found; hwFound.Unlock() }()
	if fs := run("mp4"); fs.Status != "ok" || fs.Msg != tr("conv.gpuFailed") || encoder(fs.Dst) != "cpu" {
		t.Errorf("возврат на процессор: %s %q %s", fs.Status, fs.Msg, fs.Hint)
	}
}
