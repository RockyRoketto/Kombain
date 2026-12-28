package main

import (
	"encoding/binary"
	"fmt"
	"math"
	"os"
	"os/exec"
	"path/filepath"
	"reflect"
	"regexp"
	"runtime"
	"slices"
	"strings"
	"testing"
	"unicode/utf16"
)

func TestSubsDecode(t *testing.T) {
	want := "Привет, ёж №1"
	utf16le := []byte{0xFF, 0xFE}
	for _, u := range utf16.Encode([]rune(want)) {
		utf16le = binary.LittleEndian.AppendUint16(utf16le, u)
	}
	cp1251 := []byte{0xCF, 0xF0, 0xE8, 0xE2, 0xE5, 0xF2, ',', ' ', 0xB8, 0xE6, ' ', 0xB9, '1'}
	for name, in := range map[string][]byte{
		"utf8": []byte(want), "bom": append([]byte{0xEF, 0xBB, 0xBF}, want...), "utf16": utf16le, "cp1251": cp1251,
	} {
		if got := subsDecode(in); got != want {
			t.Errorf("%s: %q", name, got)
		}
	}
}

func TestSubsParse(t *testing.T) {
	got := subsParse("1\r\n00:00:01,500 --> 00:00:02,000\r\n<i>первая</i>\r\nстрока\r\n\r\n" +
		"2\n00:00:03.5 --> 00:00:04.000 X1:0\n{\\an8}вторая\n\n" +
		"3\n00:00:05,000 --> 00:00:05,000\nнулевая длина\n\n" +
		"мусор\n\n4\n01:00:00,000 --> 01:00:01,000\nбез пустой строки в конце")
	want := []SubCue{{1.5, 2, "первая\nстрока", nil, ""}, {3.5, 4, "вторая", nil, ""}, {3600, 3601, "без пустой строки в конце", nil, ""}}
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("%+v", got)
	}
}

func TestSubsRange(t *testing.T) {
	got := subsRange([]SubCue{{0, 1, "до", nil, ""}, {1.5, 2.5, "край", nil, ""}, {3, 4, "внутри", nil, ""}, {6, 8, "конец", nil, ""}, {9, 10, "после", nil, ""}}, 2, 5)
	want := []SubCue{{0, 0.5, "край", nil, ""}, {1, 2, "внутри", nil, ""}, {4, 5, "конец", nil, ""}}
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("%+v", got)
	}
}

// Плоская папка старых версий переезжает. Настройки и данные окна на месте, недокачанное убрано, повторный запуск ничего не портит.
func TestMigrateData(t *testing.T) {
	if runtime.GOOS != "windows" {
		t.Skip("без .exe файл ffmpeg и папка ffmpeg носят одно имя")
	}
	base := t.TempDir()
	t.Setenv("LOCALAPPDATA", base)
	t.Setenv("XDG_CACHE_HOME", base)
	root := dataDir()
	put := func(rel, text string) {
		p := filepath.Join(root, rel)
		os.MkdirAll(filepath.Dir(p), 0o755)
		if err := os.WriteFile(p, []byte(text), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	put(ffName(), "ff")
	put("settings.json", "{}")
	put(filepath.Join("webview", "x"), "w")
	put(filepath.Join("preview", "copy.mp4"), "c")
	put(filepath.Join("drop", "a", "b.mp4"), "d")
	put(filepath.Join("update", "Konvertor.exe"), "u")
	put("ffmpeg.zip.part", "z")

	migrateData()
	migrateData()

	for _, rel := range []string{filepath.Join("ffmpeg", ffName()), "settings.json", filepath.Join("webview", "x"), filepath.Join("cache", "preview", "copy.mp4")} {
		if !fileExists(filepath.Join(root, rel)) {
			t.Errorf("нет %s", rel)
		}
	}
	for _, rel := range []string{ffName(), "preview", "drop", "update", "ffmpeg.zip.part"} {
		if _, err := os.Stat(filepath.Join(root, rel)); err == nil {
			t.Errorf("остался %s", rel)
		}
	}
	for _, rel := range []string{"models", "tools"} {
		if !dirExists(filepath.Join(root, rel)) {
			t.Errorf("нет папки %s", rel)
		}
	}
	if findFFmpeg() != ffPath() {
		t.Errorf("findFFmpeg: %s", findFFmpeg())
	}
	if modelDir("whisper") != filepath.Join(root, "models", "whisper") || toolDir("whisper") != filepath.Join(root, "tools", "whisper") {
		t.Error("папки моделей и программ не там")
	}

	// откат на старую версию скачал ffmpeg в корень: остаётся новый
	put(ffName(), "старый")
	migrateData()
	if b, _ := os.ReadFile(ffPath()); string(b) != "ff" || fileExists(filepath.Join(root, ffName())) {
		t.Errorf("ffmpeg: %q", b)
	}
	// старый ещё не перенесён: всё равно найдётся
	os.Remove(ffPath())
	put(ffName(), "старый")
	if findFFmpeg() != filepath.Join(root, ffName()) {
		t.Errorf("findFFmpeg без переноса: %s", findFFmpeg())
	}
}

// самая яркая точка нижней четверти кадра: белый текст на тёмном фоне
func (m *montFixture) bandMax(p string, at float64) int {
	m.t.Helper()
	out, err := exec.Command(m.ffm, "-hide_banner", "-loglevel", "error", "-ss", secs(at), "-i", p, "-frames:v", "1",
		"-vf", "crop=iw:ih/4:0:ih*3/4", "-f", "rawvideo", "-pix_fmt", "gray", "-").Output()
	if err != nil || len(out) == 0 {
		m.t.Fatalf("кадр %.2f из %s: %v", at, p, err)
	}
	return int(slices.Max(out))
}

func (m *montFixture) srt(name, text string) string {
	m.t.Helper()
	p := filepath.Join(m.dir, name)
	if err := os.WriteFile(p, []byte(text), 0o644); err != nil {
		m.t.Fatal(err)
	}
	return p
}

const subsSample = "1\n00:00:00,000 --> 00:00:01,000\nПервая\n\n2\n00:00:02,000 --> 00:00:03,000\nВторая\n"

// Вжигание: текст стоит там и тогда, где и когда надо. Метка начала сдвигает реплики вместе с результатом.
// Кавычка, запятая и скобки в пути к временному файлу не должны ломать граф.
func TestTimelineSubsBurn(t *testing.T) {
	m := newMontFixture(t)
	base := filepath.Join(t.TempDir(), "O'Brien, [a]; b")
	t.Setenv("LOCALAPPDATA", base)
	t.Setenv("XDG_CACHE_HOME", base)
	src := m.color("src.mp4", "black", 320, 240, 30, 3, 0)
	subs := &Subs{Path: m.srt("a.srt", subsSample), Mode: subsModeBurn}

	p := tracks([]Clip{{Path: src}})
	p.Subs = subs
	out := m.render(p, "mp4")
	for _, x := range []struct {
		at  float64
		lit bool
	}{{0.5, true}, {1.5, false}, {2.5, true}} {
		if got := m.bandMax(out, x.at); (got > 150) != x.lit {
			t.Errorf("%.1f с: яркость %d, текст ожидался: %v", x.at, got, x.lit)
		}
	}

	p.In = 2 // от второй реплики
	out = m.render(p, "mp4")
	if got := m.bandMax(out, 0.5); got < 150 {
		t.Errorf("после метки начала нет реплики: %d", got)
	}

	up := *subs
	up.Pos = "top"
	p = tracks([]Clip{{Path: src}})
	p.Subs = &up
	if got := m.bandMax(m.render(p, "mp4"), 0.5); got > 150 {
		t.Errorf("субтитры сверху попали вниз: %d", got)
	}
}

// Вжигание поверх прозрачности и 10 бит: граф собирается
func TestTimelineSubsFormats(t *testing.T) {
	m := newMontFixture(t)
	t.Setenv("LOCALAPPDATA", t.TempDir())
	t.Setenv("XDG_CACHE_HOME", os.Getenv("LOCALAPPDATA"))
	subs := &Subs{Path: m.srt("a.srt", subsSample), Mode: subsModeBurn}
	deep := m.make("deep.mov", "-f", "lavfi", "-i", "color=black:s=320x240:r=30:d=1", "-c:v", "prores_ks", "-profile:v", "3")
	p := tracks([]Clip{{Path: deep}})
	p.Subs = subs
	if got := m.bandMax(m.render(p, "mp4"), 0.5); got < 150 {
		t.Errorf("10 бит: %d", got)
	}
	clear := m.make("clear.webm", "-f", "lavfi", "-i", "color=black@0:s=320x240:r=30:d=1,format=yuva420p", "-c:v", "libvpx-vp9", "-b:v", "200k")
	p = tracks([]Clip{{Path: clear}})
	p.Subs = subs
	m.render(p, "webm")
}

// Дорожка: нужный кодек в каждом контейнере, картинка не тронута, неподходящий формат даёт понятную ошибку
func TestTimelineSubsTrack(t *testing.T) {
	m := newMontFixture(t)
	t.Setenv("LOCALAPPDATA", t.TempDir())
	t.Setenv("XDG_CACHE_HOME", os.Getenv("LOCALAPPDATA"))
	src := m.color("src.mp4", "black", 320, 240, 30, 3, 0)
	subs := &Subs{Path: m.srt("a.srt", subsSample), Mode: subsModeTrk}
	p := tracks([]Clip{{Path: src}})
	p.Subs = subs
	for format, codec := range map[string]string{"mp4": "mov_text", "mov": "mov_text", "mkv264": "subrip", "webm": "webvtt"} {
		if _, ok := formats[format]; !ok {
			t.Errorf("нет формата %s", format)
			continue
		}
		out := m.render(p, format)
		info, _ := exec.Command(m.ffm, "-hide_banner", "-i", out).CombinedOutput()
		if !strings.Contains(string(info), "Subtitle: "+codec) || !regexp.MustCompile(`Subtitle:.*(default)`).Match(info) {
			t.Errorf("%s: нет дорожки %s:\n%s", format, codec, info)
		}
		if got := m.bandMax(out, 0.5); got > 40 {
			t.Errorf("%s: текст попал в кадр: %d", format, got)
		}
	}
	if _, err := m.tryRender(p, "avi264"); err == nil || !strings.Contains(err.Error(), "MP4") {
		t.Errorf("avi: %v", err)
	}

	p.Subs = &Subs{Path: subs.Path, Mode: subsModeBoth} // и в кадре, и дорожкой
	both := m.render(p, "mp4")
	if info, _ := exec.Command(m.ffm, "-hide_banner", "-i", both).CombinedOutput(); !strings.Contains(string(info), "Subtitle: mov_text") {
		t.Errorf("оба: нет дорожки:\n%s", info)
	}
	if got := m.bandMax(both, 0.5); got <= 40 {
		t.Errorf("оба: текста нет в кадре: %d", got)
	}
	if _, err := m.tryRender(p, "avi264"); err == nil {
		t.Error("оба: avi без дорожки должен дать ошибку")
	}
	p.Subs = subs

	p.In, p.Out = 1, 1.5 // между реплик: результат есть, дорожки нет
	out := m.render(p, "mp4")
	if info, _ := exec.Command(m.ffm, "-hide_banner", "-i", out).CombinedOutput(); strings.Contains(string(info), "Subtitle:") {
		t.Errorf("пустая дорожка:\n%s", info)
	}
}

func TestTimelineSubsMissing(t *testing.T) {
	m := newMontFixture(t)
	src := m.color("src.mp4", "black", 320, 240, 30, 1, 0)
	p := tracks([]Clip{{Path: src}})
	p.Subs = &Subs{Path: filepath.Join(m.dir, "нет.srt"), Mode: subsModeBurn}
	if _, err := m.tryRender(p, "mp4"); err == nil || !strings.Contains(err.Error(), "нет.srt") {
		t.Error(fmt.Sprint("ошибка: ", err))
	}
}

// Правки живут в проекте: файл на диске не важен, даже если его уже нет
func TestTimelineSubsEdited(t *testing.T) {
	m := newMontFixture(t)
	t.Setenv("LOCALAPPDATA", t.TempDir())
	t.Setenv("XDG_CACHE_HOME", os.Getenv("LOCALAPPDATA"))
	src := m.color("src.mp4", "black", 320, 240, 30, 3, 0)
	p := tracks([]Clip{{Path: src}})
	p.Subs = &Subs{Path: filepath.Join(m.dir, "нет.srt"), Mode: subsModeBurn, Cues: []SubCue{{Start: 1, End: 2, Text: "Правка"}, {Start: 2, End: 3, Text: "   "}}}
	out := m.render(p, "mp4")
	if got := m.bandMax(out, 1.5); got < 150 {
		t.Errorf("правка не попала в кадр: %d", got)
	}
	if got := m.bandMax(out, 0.5); got > 40 {
		t.Errorf("текст там, где реплики нет: %d", got)
	}
	if got := m.bandMax(out, 2.5); got > 40 {
		t.Errorf("пустая реплика дала текст: %d", got)
	}
	p.Subs.Cues = []SubCue{} // всё удалили: субтитров нет, старый файл не возвращается
	if got := m.bandMax(m.render(p, "mp4"), 1.5); got > 40 {
		t.Errorf("удалённые реплики вернулись: %d", got)
	}
}

// Вид субтитров: цвет текста, подложка и контейнер, в той же раскладке, что считает просмотр
func TestTimelineSubsLook(t *testing.T) {
	m := newMontFixture(t)
	t.Setenv("LOCALAPPDATA", t.TempDir())
	t.Setenv("XDG_CACHE_HOME", os.Getenv("LOCALAPPDATA"))
	src := m.color("src.mp4", "black", 640, 360, 30, 1, 0)
	cues := []SubCue{{Start: 0, End: 1, Text: "ММ ММ ММ ММ ММ ММ"}}
	frame := func(s Subs) []byte {
		s.Mode = subsModeBurn
		if s.Cues == nil {
			s.Cues = cues
		}
		if s.Size == 0 {
			s.Size = 0.1
		}
		p := tracks([]Clip{{Path: src}})
		p.Subs = &s
		out, err := exec.Command(m.ffm, "-hide_banner", "-loglevel", "error", "-ss", "0.5", "-i", m.render(p, "mp4"), "-frames:v", "1", "-f", "rawvideo", "-pix_fmt", "rgb24", "-").Output()
		if err != nil {
			t.Fatal(err)
		}
		return out
	}
	// самая насыщенная красным точка и общая рамка непустых точек
	box := func(b []byte) (x0, x1, y0, y1, red, green int) {
		x0, y0 = 640, 360
		for y := 0; y < 360; y++ {
			for x := 0; x < 640; x++ {
				r, g := int(b[(y*640+x)*3]), int(b[(y*640+x)*3+1])
				if r > 60 || g > 60 {
					x0, x1, y0, y1 = min(x0, x), max(x1, x), min(y0, y), max(y1, y)
				}
				red, green = max(red, r), max(green, g)
			}
		}
		return
	}
	if _, _, _, _, r, g := box(frame(Subs{Color: "#ff0000"})); r < 200 || g > 60 {
		t.Errorf("цвет текста: красный %d, зелёный %d", r, g)
	}
	x0, x1, _, y1, _, _ := box(frame(Subs{X: 0.25, W: 0.4, Y: 0.5}))
	if mid := (x0 + x1) / 2; mid < 145 || mid > 175 {
		t.Errorf("середина по X: %d", mid)
	}
	if y1 < 165 || y1 > 182 {
		t.Errorf("нижний край по Y: %d", y1)
	}
	// узкий контейнер переносит длинную строку
	_, _, wy0, wy1, _, _ := box(frame(Subs{W: 0.2}))
	if wy1-wy0 < 50 {
		t.Errorf("строка не перенеслась: высота %d", wy1-wy0)
	}
	// рамка своей высоты: текст по её центру при любом шрифте, рамка 36–180 px, центр 108
	for _, size := range []float64{0.1, 0.03} {
		_, _, y0, y1, _, _ := box(frame(Subs{Size: size, W: 0.9, Y: 0.5, H: 0.4}))
		if mid := (y0 + y1) / 2; mid < 102 || mid > 114 {
			t.Errorf("шрифт %v: середина текста %d, ждали около 108", size, mid)
		}
	}
	// ширина рамки по-прежнему переносит строку, мелкий шрифт в той же рамке помещается в одну
	_, _, py0, py1, _, _ := box(frame(Subs{W: 0.2, Y: 0.5, H: 0.4}))
	if py1-py0 < 50 {
		t.Errorf("в рамке своей высоты строка не перенеслась: высота %d", py1-py0)
	}
	_, _, py0, py1, _, _ = box(frame(Subs{Size: 0.03, W: 0.9, Y: 0.5, H: 0.4}))
	if py1-py0 > 25 {
		t.Errorf("мелкий шрифт не уместился в одну строку: высота %d", py1-py0)
	}
	// разрыв строки в реплике: держит две строки, пока его не уберут
	broken := []SubCue{{Start: 0, End: 1, Text: "ММ ММ\nММ ММ"}}
	_, _, jy0, jy1, _, _ := box(frame(Subs{Cues: broken}))
	if jy1-jy0 < 50 {
		t.Errorf("разрыв строки потерялся: высота %d", jy1-jy0)
	}
	_, _, jy0, jy1, _, _ = box(frame(Subs{Cues: broken, Join: true}))
	if jy1-jy0 > 45 {
		t.Errorf("разрыв строки не убран: высота %d", jy1-jy0)
	}
	// подложка: вокруг букв плотный цвет, а не только сами буквы
	f := frame(Subs{Color: "#000000", Back: "#00ff00", BackA: 1})
	_, _, _, _, r, g := box(f)
	if g < 200 || r > 120 {
		t.Errorf("подложка: красный %d, зелёный %d", r, g)
	}
}

// Печатная машинка: буквы появляются по одной, строка целиком в каждом событии (не прыгает), курсор мигает.
func TestSubsFxType(t *testing.T) {
	s := Subs{Fx: SubFx{K: "type", Cps: 10, Cur: "#ff0000", Blink: true}}.fit()
	out := subsASS([]SubCue{{Start: 1, End: 2, Text: "абв"}}, s, 640, 360)
	// курсор — полоска нулевой ширины (\fsp минус её ширина): строки переносятся как у готовой реплики
	c := `{\p1\fsp-1\bord0\shad0\1a&H00&\1c&H0000FF&\pbo4}m 0 0 l 1 0 1 18 0 18{\p0\fsp0}`
	want := []string{
		`Dialogue: 0,0:00:01.00,0:00:01.10,Default,,0,0,0,,{\q2}а` + c + `{\alpha&HFF&}бв`,
		`Dialogue: 0,0:00:01.10,0:00:01.20,Default,,0,0,0,,{\q2}аб` + c + `{\alpha&HFF&}в`,
		`Dialogue: 0,0:00:01.20,0:00:01.50,Default,,0,0,0,,{\q2}абв` + c,
		`Dialogue: 0,0:00:01.50,0:00:02.00,Default,,0,0,0,,{\q2}абв`,
	}
	for _, w := range want {
		if !strings.Contains(out, w+"\n") {
			t.Errorf("нет строки %s в\n%s", w, out)
		}
	}
	if n := strings.Count(out, "Dialogue:"); n != len(want) {
		t.Errorf("событий %d, ждали %d", n, len(want))
	}
	// без курсора, с подложкой и короткой репликой: подложка слоем 0 на всю реплику, буквы слоем 1 без неё; печать ускоряется до 85% длины
	s = Subs{Back: "#000000", Fx: SubFx{K: "type", Cps: 1}}.fit()
	out = subsASS([]SubCue{{Start: 0, End: 1, Text: "аб\nв"}}, s, 640, 360)
	for _, w := range []string{"Dialogue: 0,0:00:00.00,0:00:01.00,Default,,0,0,0,,{\\q2}{\\1a&HFF&}аб\\Nв\n", `Dialogue: 1,0:00:00.00,0:00:00.28,Default,,0,0,0,,{\q2}{\3a&HFF&}а{\alpha&HFF&}б\Nв`,
		`0:00:00.28,0:00:00.57,Default,,0,0,0,,{\q2}{\3a&HFF&}аб{\alpha&HFF&}\Nв`, `,,{\q2}{\3a&HFF&}аб\Nв` + "\n"} {
		if !strings.Contains(out, w) {
			t.Errorf("нет %q в\n%s", w, out)
		}
	}
	// неизвестный эффект сбрасывается
	if (Subs{Fx: SubFx{K: "x", Cps: 5}}).fit().Fx != (SubFx{}) {
		t.Error("неизвестный эффект не сброшен")
	}
}

func TestSubsFxWord(t *testing.T) {
	size := 0.05 * 360
	nb := textWidth(subsFont, size, " ")
	f2 := func(v float64) string { return fmt.Sprintf("%.2f", v) }
	// распорка: невидимый неразрывный пробел высотой 1+Bounce, \fsp минус его ширина — в покое места не занимает
	strut := func(tall, anim string) string {
		return `{\fscx100\fscy` + tall + `\alpha&HFF&\fsp` + f2(-nb) + anim + "} {\\fscy100\\fsp0}"
	}
	// с отскоком 20%: рост до 120% за 60% времени, возврат к 100%; распорки по (1−s)·W/2, на вершине меньше нуля
	s := Subs{Fx: SubFx{K: "word", Dur: 0.4, Bounce: 0.2}}.fit()
	out := subsASS([]SubCue{{Start: 1, End: 3, Text: "раз два\nтри", W: []float64{1.2, 1.6, 2.9}}}, s, 640, 360)
	half := textWidth(subsFont, size, "раз") / 2
	sp := `\t(200,200,\fsp` + f2(half-nb) + `)\t(200,440,0.5,\fsp` + f2(-0.2*half-nb) + `)\t(440,600,0.5,\fsp` + f2(-nb) + `)`
	word := strut("120", sp) + `{\alpha&HFF&\t(200,200,\alpha&H00&\fscx0\fscy0)\t(200,440,0.5,\fscx120\fscy120)\t(440,600,0.5,\fscx100\fscy100)}раз` + strut("120", sp)
	if !strings.Contains(out, "Dialogue: 0,0:00:01.00,0:00:03.00,Default,,0,0,0,,{\\q2}"+word+" ") {
		t.Errorf("нет\n%s\nв\n%s", word, out)
	}
	// позднее слово не позже 85% реплики
	if !strings.Contains(out, `{\alpha&HFF&\t(1700,1700,\alpha&H00&`) {
		t.Errorf("три не в 1,7 с:\n%s", out)
	}
	// без отскока одна фаза; слово в самом начале реплики меняется за 0..1 мс: \t(0,0) libass растянул бы на всё событие
	s = Subs{Fx: SubFx{K: "word", Dur: 0.4}}.fit()
	out = subsASS([]SubCue{{Start: 1, End: 3, Text: "раз"}}, s, 640, 360)
	sp = `\t(0,1,\fsp` + f2(half-nb) + `)\t(0,400,0.5,\fsp` + f2(-nb) + `)`
	word = strut("100", sp) + `{\alpha&HFF&\t(0,1,\alpha&H00&\fscx0\fscy0)\t(0,400,0.5,\fscx100\fscy100)}раз` + strut("100", sp)
	if !strings.Contains(out, word+"\n") {
		t.Errorf("нет\n%s\nв\n%s", word, out)
	}
	// слов в тексте не столько, сколько времён (текст правили): равномерно по буквам.
	// С подложкой: слой 0 — весь текст высотой распорок, слой 1 — буквы, прозрачность только у них (\1a)
	s = Subs{Back: "#000000", Fx: SubFx{K: "word", Dur: 0.4, Bounce: 0.2}}.fit()
	out = subsASS([]SubCue{{Start: 1, End: 2, Text: "ааа бббб", W: []float64{1}}}, s, 640, 360)
	for _, w := range []string{`Dialogue: 0,0:00:01.00,0:00:02.00,Default,,0,0,0,,{\q2}{\1a&HFF&\fscy120}ааа бббб` + "\n",
		`Dialogue: 1,0:00:01.00,0:00:02.00,Default,,0,0,0,,{\q2}{\3a&HFF&}{\fscx100`, `{\1a&HFF&\t(0,1,\1a&H00&`, `{\1a&HFF&\t(364,364,\1a&H00&`} {
		if !strings.Contains(out, w) {
			t.Errorf("нет %q в\n%s", w, out)
		}
	}
	// пределы настроек; чужие поля другого эффекта не остаются
	if f := (Subs{Fx: SubFx{K: "word", Dur: 9, Bounce: 2, Cps: 5}}).fit().Fx; f != (SubFx{K: "word", Dur: 0.6, Bounce: 0.3}) {
		t.Errorf("%+v", f)
	}
	if f := (Subs{Fx: SubFx{K: "word", Bounce: -1}}).fit().Fx; f.Dur != subsFxDur || f.Bounce != 0 {
		t.Errorf("%+v", f)
	}
	// обрезка по метке In сдвигает и начала слов
	if r := subsRange([]SubCue{{Start: 3, End: 5, Text: "а б", W: []float64{3, 4}}}, 2, 10); !reflect.DeepEqual(r[0].W, []float64{1, 2}) {
		t.Errorf("%+v", r)
	}
}

// предлог появляется вместе со следующим словом, тире — вместе с предыдущим; время whisper при этом не меняется
func TestSubsFxWordGroups(t *testing.T) {
	words := []string{"на", "неё", "—", "и", "эффективнее", "-", "a", "the", "end,", "в,", "дом"}
	want := []int{0, 0, 0, 3, 3, 3, 6, 6, 6, 9, 10}
	if got := subsFxWordHeads(words); !reflect.DeepEqual(got, want) {
		t.Errorf("%v, ждали %v", got, want)
	}
	w := []string{"на", "неё", "—", "и", "эффективнее"}
	c := SubCue{Start: 20, End: 40, W: []float64{21.69, 21.72, 21.8, 30.65, 30.74}}
	got := subsFxWordTimes(c, w)
	for i, want := range []float64{1.69, 1.69, 1.69, 10.65, 10.65} {
		if math.Abs(got[i]-want) > 1e-9 {
			t.Errorf("%v, ждали начала %v у слова %d", got, want, i)
		}
	}
	if !reflect.DeepEqual(c.W, []float64{21.69, 21.72, 21.8, 30.65, 30.74}) {
		t.Error("W изменён")
	}
}

func TestCueWordsMove(t *testing.T) {
	got := cueWordsMove([]float64{10, 11}, SubCue{Start: 10, End: 12}, SubCue{Start: 20, End: 21})
	if !reflect.DeepEqual(got, []float64{20, 20.5}) {
		t.Errorf("%v", got)
	}
}

// Перенос «по слову» и машинки делает программа (\q2): libass выравнивал строки по краям букв, и пока слово росло
// или курсор стоял в конце строки, слова перескакивали между строками. Знаков столько же: пробел стал разрывом.
func TestSubsFxWrap(t *testing.T) {
	s := Subs{Size: 0.08}.fit()
	text := "раз два три четыре пять шесть семь восемь девять десять\nодиннадцать двенадцать тринадцать четырнадцать пятнадцать"
	got := subsFxWrap(text, s, 640, 360)
	if len([]rune(got)) != len([]rune(text)) {
		t.Fatalf("знаков %d, было %d: %q", len([]rune(got)), len([]rune(text)), got)
	}
	lines := strings.Split(got, "\n")
	if len(lines) < 4 {
		t.Fatalf("строки не перенесены: %q", got)
	}
	limit := s.W * 640
	for _, l := range lines {
		if w := textWidth(s.Font, s.Size*360, l); w > limit+1 {
			t.Errorf("строка %q шире рамки: %.0f > %.0f", l, w, limit)
		}
	}
	if strings.Join(strings.Fields(got), " ") != strings.Join(strings.Fields(text), " ") {
		t.Errorf("слова изменились: %q", got)
	}
	for _, k := range []string{"word", "type"} {
		out := subsASS([]SubCue{{Start: 0, End: 3, Text: text}}, Subs{Size: 0.08, Fx: SubFx{K: k}}.fit(), 640, 360)
		if !strings.Contains(out, `,,{\q2}`) || strings.Count(out, `\N`) < 3 {
			t.Errorf("%s: нет своего переноса:\n%s", k, out)
		}
	}
}
