package main

import (
	"context"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"
)

// a.mov → a.mp4 не должен затереть a.mp4 из той же пачки, даже с «перезаписать»
func TestOutPathKeepsOtherSources(t *testing.T) {
	dir := t.TempDir()
	mov, mp4 := filepath.Join(dir, "a.mov"), filepath.Join(dir, "a.mp4")
	used := map[string]bool{strings.ToLower(mov): true, strings.ToLower(mp4): true}
	got := outPath(mov, StartReq{SameDir: true, Overwrite: true}, "mp4", used)
	if want := filepath.Join(dir, "a_converted.mp4"); got != want {
		t.Fatalf("получили %s, ждали %s", got, want)
	}
}

// обрезка: -ss и -t стоят перед -i; у других файлов пачки их нет; пустой кусок значит «файл целиком»
func TestBuildArgsTrim(t *testing.T) {
	req := StartReq{CRF: 23, ABR: 128, Trims: map[string]Trim{"a.mp4": {Start: 1.5, End: 4}, "bad.mp4": {Start: 5, End: 2}}}
	args := strings.Join(buildArgs(formats["mp4"], req, "a.mp4", "o.mp4", srcInfo{}, false, nil), " ")
	if !strings.Contains(args, "-ss 1.500 -t 2.500 -i a.mp4") {
		t.Errorf("a.mp4: %s", args)
	}
	for _, src := range []string{"other.mp4", "bad.mp4"} {
		if args := strings.Join(buildArgs(formats["mp4"], req, src, "o.mp4", srcInfo{}, false, nil), " "); strings.Contains(args, "-ss") {
			t.Errorf("%s: %s", src, args)
		}
	}
}

// с настоящим ffmpeg: длительность результата равна куску, и видео, и звук
func TestConvertTrim(t *testing.T) {
	ffm, err := exec.LookPath("ffmpeg")
	if err != nil {
		t.Skip("ffmpeg не найден")
	}
	dir := t.TempDir()
	vid, aud := filepath.Join(dir, "v.mov"), filepath.Join(dir, "a.wav")
	for _, c := range [][]string{
		{"-f", "lavfi", "-i", "testsrc=d=6:s=160x120:r=10", "-f", "lavfi", "-i", "sine=d=6", "-c:v", "libx264", "-c:a", "aac", vid},
		{"-f", "lavfi", "-i", "sine=d=6", aud},
	} {
		if out, err := exec.Command(ffm, append([]string{"-y", "-loglevel", "error"}, c...)...).CombinedOutput(); err != nil {
			t.Fatalf("%v: %s", err, out)
		}
	}
	for _, c := range []struct{ src, format, dst string }{{vid, "mp4", "v.mp4"}, {aud, "mp3", "a.mp3"}, {vid, "small", "v.mp4"}, {aud, "small", "a.mp3"}} {
		s := &Server{}
		req := StartReq{Files: []string{c.src}, Format: c.format, CRF: 28, ABR: 128, Preset: "ultrafast", SameDir: true, Overwrite: true, Jobs: 1,
			Trims: map[string]Trim{c.src: {Start: 1, End: 3}}}
		s.run(req, ffm)
		if fs := s.files[0]; fs.Status != "ok" {
			t.Fatalf("%s %s: %s %s", c.src, c.format, fs.Status, fs.Hint)
		}
		if d := getMediaInfo(ffm, filepath.Join(dir, c.dst)).Dur; d < 1.8 || d > 2.3 {
			t.Errorf("%s %s: длительность %.2f, ждали около 2", c.src, c.format, d)
		}
	}
}

// файлы снаружи: папки разворачиваются, не медиафайлы отсекаются, страница забирает список один раз
func TestAddIncoming(t *testing.T) {
	dir := t.TempDir()
	os.MkdirAll(filepath.Join(dir, "sub"), 0o755)
	for _, n := range []string{"a.mp4", "notes.txt", filepath.Join("sub", "b.png")} {
		os.WriteFile(filepath.Join(dir, n), []byte("x"), 0o644)
	}
	s := &Server{}
	s.addIncoming([]string{filepath.Join(dir, "a.mp4"), filepath.Join(dir, "notes.txt"), filepath.Join(dir, "sub"), filepath.Join(dir, "нет.mp4")})
	if len(s.incoming) != 2 || s.incoming[0].Path != filepath.Join(dir, "a.mp4") || s.incoming[1].Path != filepath.Join(dir, "sub", "b.png") {
		t.Errorf("%+v", s.incoming)
	}
}

func TestOutPathAbsolute(t *testing.T) {
	src := filepath.Join(t.TempDir(), "a.mov")
	wd, _ := os.Getwd()
	rel := "testdata-out-" + strings.ReplaceAll(t.Name(), "/", "_")
	defer os.RemoveAll(filepath.Join(wd, rel))
	got := outPath(src, StartReq{OutDir: rel}, "mp4", map[string]bool{})
	if !filepath.IsAbs(got) {
		t.Fatalf("путь не абсолютный: %s", got)
	}
}

// «Стоп» до начала файла: прошлый результат остаётся на месте даже с «перезаписать»
func TestConvertCanceledKeepsResult(t *testing.T) {
	dir := t.TempDir()
	dst := filepath.Join(dir, "a.mp4")
	if err := os.WriteFile(dst, []byte("old"), 0o644); err != nil {
		t.Fatal(err)
	}
	s := &Server{files: []*FileState{{Path: filepath.Join(dir, "a.mov"), Dst: dst, Status: "pending", f: formats["mp4"]}}}
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	s.convert(ctx, 0, StartReq{Format: "mp4", Overwrite: true}, "ffmpeg-not-used")
	if s.files[0].Status != "canceled" {
		t.Errorf("статус %q", s.files[0].Status)
	}
	if !fileExists(dst) {
		t.Error("прошлый результат удалён")
	}
}

// «перезаписать» и ошибка ffmpeg: прошлый результат цел, временного файла не осталось
func TestConvertFailedOverwriteKeepsResult(t *testing.T) {
	dir := t.TempDir()
	src, dst := filepath.Join(dir, "a.mov"), filepath.Join(dir, "a.mp4")
	os.WriteFile(src, []byte("not a video"), 0o644)
	if err := os.WriteFile(dst, []byte("old"), 0o644); err != nil {
		t.Fatal(err)
	}
	s := &Server{files: []*FileState{{Path: src, Dst: dst, Status: "pending", f: formats["mp4"]}}}
	s.convert(context.Background(), 0, StartReq{Format: "mp4", Overwrite: true}, filepath.Join(dir, "нет-ffmpeg.exe"))
	if s.files[0].Status != "error" {
		t.Errorf("статус %q", s.files[0].Status)
	}
	if b, _ := os.ReadFile(dst); string(b) != "old" {
		t.Errorf("прошлый результат испорчен: %q", b)
	}
	if fileExists(partPath(dst)) {
		t.Error("остался временный файл")
	}
}

// «перезаписать» с настоящим ffmpeg: новый результат встаёт на место старого
func TestConvertOverwriteReplaces(t *testing.T) {
	ffm, err := exec.LookPath("ffmpeg")
	if err != nil {
		t.Skip("ffmpeg не найден")
	}
	dir := t.TempDir()
	src, dst := filepath.Join(dir, "a.wav"), filepath.Join(dir, "a.mp3")
	if out, err := exec.Command(ffm, "-y", "-loglevel", "error", "-f", "lavfi", "-i", "sine=d=2", src).CombinedOutput(); err != nil {
		t.Fatalf("%v: %s", err, out)
	}
	os.WriteFile(dst, []byte("old"), 0o644)
	s := &Server{}
	s.run(StartReq{Files: []string{src}, Format: "mp3", ABR: 128, SameDir: true, Overwrite: true, Jobs: 1}, ffm)
	if fs := s.files[0]; fs.Status != "ok" {
		t.Fatalf("%s %s", fs.Status, fs.Hint)
	}
	if d := getMediaInfo(ffm, dst).Dur; d < 1.5 {
		t.Errorf("результат не заменён, длительность %.2f", d)
	}
	if fileExists(partPath(dst)) {
		t.Error("остался временный файл")
	}
}

// из одновременных запусков проходит ровно один
func TestBeginOnlyOnce(t *testing.T) {
	s := &Server{ffmpeg: "ffmpeg", files: []*FileState{{Status: "ok"}}}
	var mu sync.Mutex
	ok := 0
	var wg sync.WaitGroup
	for i := 0; i < 20; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			if _, err := s.begin("занято"); err == nil {
				mu.Lock()
				ok++
				mu.Unlock()
			}
		}()
	}
	wg.Wait()
	if ok != 1 {
		t.Fatalf("запустилось %d раз", ok)
	}
	if s.files != nil {
		t.Error("статусы прошлой пачки не сброшены")
	}
}

func TestDownloadStall(t *testing.T) {
	old := dlStall
	dlStall = 100 * time.Millisecond
	defer func() { dlStall = old }()
	release := make(chan struct{})
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Length", "1000")
		w.Write([]byte("начало"))
		w.(http.Flusher).Flush()
		select {
		case <-release:
		case <-r.Context().Done():
		}
	}))
	defer srv.Close()
	defer close(release)

	path := filepath.Join(t.TempDir(), "f.part")
	start := time.Now()
	_, err := download(srv.URL, path, 0, 1<<20, nil, func(float64) {})
	if err == nil || !strings.Contains(err.Error(), "зависла") {
		t.Fatalf("ошибка: %v", err)
	}
	if time.Since(start) > 5*time.Second {
		t.Error("слишком долго ждали")
	}
	if fileExists(path) {
		t.Error("недокачанный файл не удалён")
	}
}

// ffmpeg пишет не под итоговым именем: после сбоя там не остаётся обрубка, принятого за готовый файл
func TestPartNames(t *testing.T) {
	dir := t.TempDir()
	a, b := filepath.Join(dir, "a.mp4"), filepath.Join(dir, "b.mp4")
	for _, p := range []string{partPath(a), partDir(filepath.Join(dir, "клип.v2_frames"))} {
		if !isPart(p) || filepath.Dir(p) != dir {
			t.Errorf("%s", p)
		}
	}
	if partPath(a) == a || partPath(a) == partPath(b) || filepath.Ext(partPath(a)) != ".mp4" {
		t.Error(partPath(a), partPath(b))
	}
	long := partPath(filepath.Join(dir, strings.Repeat("ё", 200)+" 100%.png"))
	if strings.Contains(long, "%") || len([]rune(filepath.Base(long))) > 70 {
		t.Error(long)
	}
	os.WriteFile(partPath(a), []byte("x"), 0o644)
	os.WriteFile(b, []byte("x"), 0o644)
	os.MkdirAll(partDir(filepath.Join(dir, "k_frames")), 0o755)
	os.WriteFile(filepath.Join(partDir(filepath.Join(dir, "k_frames")), "k_000001.png"), []byte("x"), 0o644)
	if got := walkMedia(dir); len(got) != 1 || got[0].Path != b {
		t.Errorf("%+v", got)
	}
}

// прошлые кадры убираются только вместе с появлением новых, чужие файлы остаются
func TestSeqPlace(t *testing.T) {
	dir := t.TempDir()
	src, dst := filepath.Join(dir, "k.mp4"), filepath.Join(dir, "k_frames")
	put := func(d string, names ...string) {
		os.MkdirAll(d, 0o755)
		for _, n := range names {
			os.WriteFile(filepath.Join(d, n), []byte(n), 0o644)
		}
	}
	from := partDir(dst)
	put(from, "k_000001.png")
	if err := seqPlace(context.Background(), from, dst, src); err != nil || len(seqFrames(dst, src)) != 1 || dirExists(from) {
		t.Fatal(err)
	}
	put(dst, "k_000002.png", "заметка.txt")
	put(from, "k_000001.png")
	if err := seqPlace(context.Background(), from, dst, src); err != nil {
		t.Fatal(err)
	}
	if len(seqFrames(dst, src)) != 1 || !fileExists(filepath.Join(dst, "заметка.txt")) {
		t.Error(seqFrames(dst, src))
	}
}

// ошибка ffmpeg: ни под итоговым именем, ни во временном ничего не остаётся, прошлые кадры целы
func TestConvertFailedLeavesNothing(t *testing.T) {
	dir := t.TempDir()
	src, dst, frames := filepath.Join(dir, "a.mov"), filepath.Join(dir, "a.mp4"), filepath.Join(dir, "a_frames")
	os.WriteFile(src, []byte("not a video"), 0o644)
	os.MkdirAll(frames, 0o755)
	old := filepath.Join(frames, "a_000001.png")
	os.WriteFile(old, []byte("old"), 0o644)
	s := &Server{files: []*FileState{{Path: src, Dst: dst, Status: "pending", f: formats["mp4"]},
		{Path: src, Dst: frames, Status: "pending", f: Format{Kind: "seq"}}}}
	for i := range s.files {
		s.convert(context.Background(), i, StartReq{Format: "mp4", Overwrite: true}, filepath.Join(dir, "нет-ffmpeg.exe"))
		if s.files[i].Status != "error" {
			t.Errorf("статус %q", s.files[i].Status)
		}
	}
	if fileExists(dst) || fileExists(partPath(dst)) || dirExists(partDir(frames)) || !fileExists(old) {
		t.Error("остатки или пропали прошлые кадры")
	}
}
