package main

import (
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

// compDoc: композиция так, как её присылает страница: дорожки прямо в проекте, вложенные рядом
func compDoc(d Comp, fps float64, more ...Comp) Project {
	return Project{W: d.W, H: d.H, FPS: fps, Tracks: d.Tracks, Comps: more}
}

func (m *montFixture) copyOf(p Project) string {
	m.t.Helper()
	st := compCopy(m.ffm, compCopyReq{Do: "make", Project: p})
	for i := 0; i < 600 && st.Busy; i++ {
		time.Sleep(50 * time.Millisecond)
		st = compCopy(m.ffm, compCopyReq{Key: st.Key})
	}
	if !st.Ready {
		m.t.Fatalf("копия не готова: %+v", st)
	}
	return filepath.Join(proxyDir(), st.Key+".webm")
}

func (m *montFixture) copyFrames(path string, w, h int) (frames [][]byte) {
	m.t.Helper()
	out, err := exec.Command(m.ffm, "-v", "error", "-c:v", "libvpx-vp9", "-i", path, "-an", "-f", "rawvideo", "-pix_fmt", "rgba", "-").Output()
	if err != nil {
		m.t.Fatal(err)
	}
	for n := w * h * 4; len(out) >= n; out = out[n:] {
		frames = append(frames, out[:n])
	}
	return frames
}

// Копия показывает те же кадры и даёт тот же звук, что композиция в ролике: SD и HD, пустота прозрачная, полупрозрачное остаётся таким же
func TestCompCopy(t *testing.T) {
	m := newMontFixture(t)
	t.Setenv("LOCALAPPDATA", t.TempDir())
	blue := m.png("blue.png", "color=c=0x2040e0:s=160x120,format=rgba")
	for _, s := range []struct {
		name string
		w, h int
	}{{"SD", 320, 240}, {"HD", 1280, 720}} {
		enc := compX264
		if s.h >= hdLines {
			enc = compHD
		}
		red := m.movie(s.name+"red.mov", "color=c=0xe03020:s="+map[bool]string{true: "1280x720", false: "320x240"}[s.h >= hdLines]+":r=10", 2, 440, enc...)
		inside := Comp{ID: 7, W: s.w, H: s.h, Tracks: tracks(
			[]Clip{{Path: red, Len: 1.5, W: 0.5, H: 1}},
			[]Clip{{Path: blue, At: 0.5, Len: 0.5, X: 0.5, W: 0.25, H: 1, Op: opv(0.5)}}).Tracks}
		frames := m.copyFrames(m.copyOf(compDoc(inside, 10)), s.w, s.h)
		if len(frames) != 15 {
			t.Fatalf("%s: кадров %d, ждали 15", s.name, len(frames))
		}
		at := func(n int, x float64) []byte { i := (s.h/2*s.w + int(x*float64(s.w))) * 4; return frames[n][i : i+4] }
		for _, c := range []struct {
			n     int
			x     float64
			color [3]float64
			alpha float64
		}{{2, 0.25, [3]float64{0xe0, 0x30, 0x20}, 255}, {7, 0.6, [3]float64{0x20, 0x40, 0xe0}, 128}, {2, 0.6, [3]float64{}, 0}, {7, 0.9, [3]float64{}, 0}} {
			px := at(c.n, c.x)
			nearly(t, s.name+": прозрачность", float64(px[3]), c.alpha, 3)
			if c.alpha > 0 {
				for k := range 3 {
					nearly(t, s.name+": цвет", float64(px[k]), c.color[k], 8)
				}
			}
		}
	}

	// время, вложенность и звук: лимитера в копии нет, его ставит внешний монтаж
	ramp, other := compRamp(m)
	in := inComp(2, []Clip{{Path: other, From: 0.5, Len: 1, Speed: 1.25}})
	doc := Comp{ID: 1, W: 160, H: 120, Tracks: tracks([]Clip{{Path: ramp, Len: 1}, {Path: ramp, At: 1, From: 2, Len: 0.5}}, []Clip{{Comp: 2, At: 0.4, Len: 0.8}}).Tracks}
	path := m.copyOf(compDoc(doc, 10, in))
	live, _ := m.adjFrames(Project{W: 160, H: 120, Tracks: tracks([]Clip{{Comp: 1, Len: 1.5}}).Tracks, Comps: []Comp{doc, in}}, formats["webm"])
	m.worst("копия и композиция в ролике", m.copyFrames(path, 160, 120), live, 40, 3)
	a, b := m.pcm(path), m.sound(withComps(tracks([]Clip{{Comp: 1, Len: 1.5}}), doc, in))
	nearly(t, "длина звука", float64(len(a)), float64(len(b)), 1000)
	for _, x := range [][2]float64{{0.1, 0.35}, {0.5, 1}, {1.25, 1.45}} {
		nearly(t, "громкость", rms(a, x[0], x[1]), rms(b, x[0], x[1]), 0.01)
	}
}

// Крупная композиция уменьшается, нечётная сторона выравнивается, цвет и прозрачность на месте
func TestCompCopySize(t *testing.T) {
	m := newMontFixture(t)
	t.Setenv("LOCALAPPDATA", t.TempDir())
	pic := m.png("p.png", "color=c=0xe03020:s=64x64,format=rgba")
	path := m.copyOf(compDoc(Comp{W: 3840, H: 2160, Tracks: tracks([]Clip{{Path: pic, Len: 0.3, W: 0.5, H: 1}}).Tracks}, 10))
	if si := m.info(path); si.w != 1920 || si.h != 1080 {
		t.Fatalf("размер копии %d×%d", si.w, si.h)
	}
	f := m.copyFrames(path, 1920, 1080)[1]
	m.near("слева", pxAt(f, 1920, 400, 500), [3]float64{0xe0, 0x30, 0x20}, 8)
	if a, b := f[(500*1920+400)*4+3], f[(500*1920+1500)*4+3]; a < 252 || b > 3 {
		t.Errorf("прозрачность %d и %d", a, b)
	}
}

// Отпечаток: меняется от правки и от файла, не меняется от номеров композиций, области цикла и даты картинок текста
func TestCompCopyKey(t *testing.T) {
	m := newMontFixture(t)
	t.Setenv("LOCALAPPDATA", t.TempDir())
	pic := m.png("p.png", "color=c=red:s=64x64,format=rgba")
	os.MkdirAll(textDir(), 0o755)
	text := filepath.Join(textDir(), "0123.png")
	os.WriteFile(text, []byte("x"), 0o644)
	make := func(id int, edit func(p *Project)) Project {
		p := compDoc(Comp{W: 64, H: 64, Tracks: tracks([]Clip{{Path: pic, Len: 1}, {Comp: id, At: 1, Len: 1}}, []Clip{{Path: text, Len: 1}}).Tracks}, 10, inComp(id, []Clip{{Path: pic, Len: 1}}))
		if edit != nil {
			edit(&p)
		}
		return p
	}
	key := func(p Project) string {
		t.Helper()
		st := compCopy("", compCopyReq{Project: p})
		if st.Key == "" || st.Error != "" || st.Ready || st.Busy {
			t.Fatalf("%+v", st)
		}
		return st.Key
	}
	base := key(make(5, nil))
	old := time.Now().Add(-time.Hour)
	os.Chtimes(text, old, old)
	for name, p := range map[string]Project{"то же": make(5, nil), "другой номер": make(9, nil), "область цикла": make(5, func(p *Project) { p.In, p.Out = 0.2, 0.5 })} {
		if key(p) != base {
			t.Errorf("%s: отпечаток сменился", name)
		}
	}
	for name, p := range map[string]Project{"правка": make(5, func(p *Project) { p.Tracks[0].Clips[0].Op = opv(0.5) }), "правка вложенной": make(5, func(p *Project) { p.Comps[0].Tracks[0].Clips[0].Len = 0.5 }), "частота": make(5, func(p *Project) { p.FPS = 25 })} {
		if key(p) == base {
			t.Errorf("%s: отпечаток прежний", name)
		}
	}
	os.Chtimes(pic, old, old)
	if key(make(5, nil)) == base {
		t.Error("файл заменили, а отпечаток прежний")
	}
	os.Remove(pic)
	if st := compCopy("", compCopyReq{Project: make(5, nil)}); st.Error == "" {
		t.Error("нет файла, а ошибки нет")
	}
	for _, bad := range []string{"", "../../x", strings.Repeat("g", 24)} {
		if st := compCopy(m.ffm, compCopyReq{Key: bad}); st.Error == "" {
			t.Errorf("ключ %q принят", bad)
		}
	}
}

// Отмена останавливает ffmpeg и не оставляет хвостов, повторный запуск начинает заново, ошибка не мешает попробовать ещё раз
func TestCompCopyStop(t *testing.T) {
	m := newMontFixture(t)
	t.Setenv("LOCALAPPDATA", t.TempDir())
	long := m.make("long.mp4", "-f", "lavfi", "-i", "testsrc2=s=1280x720:r=30:d=20", "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p")
	p := compDoc(Comp{W: 1280, H: 720, Tracks: tracks([]Clip{{Path: long}}).Tracks}, 30)
	st := compCopy(m.ffm, compCopyReq{Do: "make", Project: p})
	if !st.Busy {
		t.Fatalf("%+v", st)
	}
	proxyMu.Lock()
	j := proxyJobs[filepath.Join(proxyDir(), st.Key)]
	proxyMu.Unlock()
	time.Sleep(300 * time.Millisecond)
	compCopy(m.ffm, compCopyReq{Do: "stop", Key: st.Key})
	select {
	case <-j.finished:
	case <-time.After(5 * time.Second):
		t.Fatal("ffmpeg не остановился")
	}
	if left, _ := os.ReadDir(proxyDir()); len(left) > 0 {
		t.Errorf("остались файлы: %v", left)
	}
	if st = compCopy(m.ffm, compCopyReq{Key: st.Key}); st.Busy || st.Ready || st.Error != "" {
		t.Errorf("после отмены %+v", st)
	}
	st = compCopy("нет-такого-ffmpeg", compCopyReq{Do: "make", Project: p})
	for i := 0; i < 100 && st.Busy; i++ {
		time.Sleep(20 * time.Millisecond)
		st = compCopy(m.ffm, compCopyReq{Key: st.Key})
	}
	if st.Error == "" {
		t.Fatalf("ошибка потерялась: %+v", st)
	}
	if st = compCopy(m.ffm, compCopyReq{Do: "make", Project: p}); !st.Busy {
		t.Errorf("второй раз не запустилась: %+v", st)
	}
	proxyHalt()
}

// Звук композиции отдельным файлом: та же длина и громкость, что в ролике; дата не меняется, чтобы не распознавать речь заново
func TestCompSound(t *testing.T) {
	m := newMontFixture(t)
	t.Setenv("LOCALAPPDATA", t.TempDir())
	ramp, other := compRamp(m)
	doc := Comp{ID: 1, W: 160, H: 120, Tracks: tracks([]Clip{{Path: ramp, Len: 2, Part: "v"}}, []Clip{{Path: other, At: 0.5, Len: 1, Part: "a"}}).Tracks}
	ask := func(do string) compCopyState {
		return compCopy(m.ffm, compCopyReq{Do: do, Sound: true, Project: compDoc(doc, 10)})
	}
	st := ask("make")
	for i := 0; i < 200 && st.Busy; i++ {
		time.Sleep(30 * time.Millisecond)
		st = compCopy(m.ffm, compCopyReq{Key: st.Key, Sound: true})
	}
	if !st.Ready || filepath.Ext(st.Path) != ".flac" || proxyUsage() == 0 {
		t.Fatalf("%+v", st)
	}
	a, b := m.pcm(st.Path), m.sound(withComps(tracks([]Clip{{Comp: 1, Len: 2}}), doc))
	nearly(t, "длина", float64(len(a)), float64(len(b)), 1)
	if q := rms(a, 0, 0.45); q > 0.001 {
		t.Errorf("в начале тишина, а громкость %v", q)
	}
	nearly(t, "громкость", rms(a, 0.6, 1.4), rms(b, 0.6, 1.4), 0.001)
	brush, vol := doc, doc
	brush.Tracks, vol.Tracks = tracks([]Clip{{Path: ramp, Len: 2, Part: "v", ColSat: 0.5, Op: opv(0.4)}}, []Clip{{Path: other, At: 0.5, Len: 1, Part: "a"}}).Tracks, tracks([]Clip{{Path: ramp, Len: 2, Part: "v"}}, []Clip{{Path: other, At: 0.5, Len: 1, Part: "a", Vol: opv(0.4)}}).Tracks
	for d, same := range map[*Comp]bool{&brush: true, &vol: false} {
		if q := compCopy(m.ffm, compCopyReq{Sound: true, Project: compDoc(*d, 10)}); (q.Key == st.Key) != same {
			t.Errorf("ключ звука после правки: прежний %v, нужно %v", !same, same)
		}
	}
	old := time.Now().Add(-time.Hour).Truncate(time.Second)
	os.Chtimes(st.Path, old, old)
	if ask(""); !func() bool { fi, _ := os.Stat(st.Path); return fi.ModTime().Equal(old) }() {
		t.Error("дата файла изменилась")
	}
	if pic := compCopy(m.ffm, compCopyReq{Project: compDoc(doc, 10)}); pic.Key == st.Key || pic.Ready {
		t.Error("звук принят за копию с картинкой")
	}
}

// Стоп-кадр композиции: пустота прозрачная, цвет точный
func TestCompStill(t *testing.T) {
	m := newMontFixture(t)
	hd := m.movie("hd.mov", "color=c=0xe03020:s=1280x720:r=10", 1, 440, compHD...)
	p := compDoc(Comp{W: 1280, H: 720, Tracks: tracks([]Clip{{Path: hd, W: 0.5, H: 1}}).Tracks}, 10)
	p.glass = true
	shot, err := saveMontFrame(m.ffm, p, 0.5)
	if err != nil {
		t.Fatal(err)
	}
	px := pngRGBA(t, shot)
	p.glass = false
	plain, err := saveMontFrame(m.ffm, p, 0.5)
	if err != nil {
		t.Fatal(err)
	}
	want := pxAt(pngRGBA(t, plain), 1280, 300, 360) // тот же кадр обычным снимком: сам ролик тоже сжат с потерями
	m.near("слева", pxAt(px, 1280, 300, 360), [3]float64{want[0], want[1], want[2]}, 1)
	if a, b := px[(360*1280+300)*4+3], px[(360*1280+1000)*4+3]; a != 255 || b != 0 {
		t.Errorf("прозрачность %d и %d", a, b)
	}
}
