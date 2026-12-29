package main

import (
	"context"
	"image"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
	"time"
)

// Полный набор баннеров: занятый файл и закрытие программы не должны молча съедать картинки.

func needFF(t *testing.T) string {
	ffm, err := exec.LookPath("ffmpeg")
	if err != nil {
		t.Skip("нет ffmpeg")
	}
	return ffm
}

func shortWait(t *testing.T, d time.Duration) {
	old := replaceWait
	replaceWait = d
	t.Cleanup(func() { replaceWait = old })
}

func bmkBlank(name string) image.Image {
	sl, _ := bmkSlotOf(name)
	return image.NewNRGBA(image.Rect(0, 0, sl.W, sl.H))
}

// занят недолго — дожидаемся; занят всё время — понятная ошибка, старый файл цел, хвостов нет
func TestPlaceFileBusy(t *testing.T) {
	if runtime.GOOS != "windows" {
		t.Skip("занятый файл мешает замене только в Windows")
	}
	dir := t.TempDir()
	from, to := filepath.Join(dir, "new"), filepath.Join(dir, "sub", "a.png")
	os.WriteFile(from, []byte("новый"), 0o644)
	if err := placeFile(context.Background(), from, to); err != nil { // папки ещё нет
		t.Fatal(err)
	}
	os.WriteFile(to, []byte("old"), 0o644)
	h, err := os.Open(to)
	if err != nil {
		t.Fatal(err)
	}
	defer h.Close()
	shortWait(t, 150*time.Millisecond)
	err = placeFile(context.Background(), from, to)
	if err == nil || err.Error() != tr("file.busy", "a.png") {
		t.Errorf("ошибка %v", err)
	}
	if b, _ := os.ReadFile(to); string(b) != "old" || fileExists(to+".tmp") {
		t.Errorf("после отказа: %q, хвост %v", b, fileExists(to+".tmp"))
	}
	replaceWait = time.Minute
	time.AfterFunc(300*time.Millisecond, func() { h.Close() })
	if err := placeFile(context.Background(), from, to); err != nil {
		t.Fatal(err)
	}
	if b, _ := os.ReadFile(to); string(b) != "новый" {
		t.Errorf("после замены %q", b)
	}
}

// путь длиннее 260 знаков (глубокая папка и длинное название матча) набору не помеха
func TestBmkOneLongPath(t *testing.T) {
	ffm := needFF(t)
	dir := filepath.Join(t.TempDir(), strings.Repeat("д", 120), strings.Repeat("м", 120))
	if _, err := bmkOne(context.Background(), ffm, dir, "315x250", bmkBlank("315x250")); err != nil {
		t.Fatal(err)
	}
	for _, f := range []string{"png/315x250.png", "jpeg/315x250.jpg", "webp/315x250.webp"} {
		if fileSize(filepath.Join(dir, f)) <= 0 {
			t.Errorf("нет %s", f)
		}
	}
}

// занят один JPG: PNG и WebP всё равно новые, ошибка называет файл
func TestBmkOneBusy(t *testing.T) {
	ffm := needFF(t)
	if runtime.GOOS != "windows" {
		t.Skip("занятый файл мешает замене только в Windows")
	}
	shortWait(t, 100*time.Millisecond)
	dir := t.TempDir()
	jpg := filepath.Join(dir, "jpeg", "315x250.jpg")
	os.MkdirAll(filepath.Dir(jpg), 0o755)
	os.WriteFile(jpg, []byte("old"), 0o644)
	h, err := os.Open(jpg)
	if err != nil {
		t.Fatal(err)
	}
	defer h.Close()
	res, err := bmkOne(context.Background(), ffm, dir, "315x250", bmkBlank("315x250"))
	if err == nil || !strings.Contains(err.Error(), tr("file.busy", "315x250.jpg")) {
		t.Errorf("ошибка %v", err)
	}
	if res["path"] == nil || res["ok"] != nil || fileSize(filepath.Join(dir, "webp", "315x250.webp")) <= 0 {
		t.Errorf("остальное не сохранилось: %v", res)
	}
}

// сверка набора: пустая папка — нет всех 34 файлов, полный набор — ничего, удалили и обнулили по файлу — видно какие
func TestBmkMissing(t *testing.T) {
	dir, n := t.TempDir(), 0
	for _, f := range bmkMissing(dir) {
		n += len(f)
	}
	if n != 34 {
		t.Errorf("в наборе %d файлов, ждали 14 PNG, 10 JPG и 10 WebP", n)
	}
	for _, sl := range bmkSlots {
		for _, f := range bmkFiles(sl) {
			os.MkdirAll(filepath.Dir(filepath.Join(dir, f)), 0o755)
			os.WriteFile(filepath.Join(dir, f), []byte("x"), 0o644)
		}
	}
	if m := bmkMissing(dir); len(m) != 0 {
		t.Errorf("полный набор: %v", m)
	}
	os.Remove(filepath.Join(dir, "webp", "315x250.webp"))
	os.WriteFile(filepath.Join(dir, "png", "105x167.png"), nil, 0o644)
	m := bmkMissing(dir)
	if len(m) != 2 || strings.Join(m["315x250"], " ") != "webp/315x250.webp" || strings.Join(m["105x167"], " ") != "png/105x167.png" {
		t.Errorf("сверка: %v", m)
	}
}

// пока идёт сборка, программа занята; вторая сборка не отменяет первую
func TestBmkBuildBusy(t *testing.T) {
	s := &Server{}
	a, b := s.bmkStart("A"), s.bmkStart("B")
	if bmkUse(a) != "A" || bmkUse(b) != "B" || bmkUse("") != "" || bmkUse("нет") != "" {
		t.Error("сборки перепутались")
	}
	bmkEnd(a)
	bmkEnd(a)
	if !s.busy() || bmkUse(a) != "" || bmkUse(b) != "B" {
		t.Error("конец одной сборки задел другую")
	}
	bmkEnd(b)
	if s.busy() {
		t.Error("сборок нет, а программа занята")
	}
}

// «Баннеры»: PNG открыт в другой программе и не ужался — JPG и WebP всё равно есть, причина названа
func TestRunBannersBusy(t *testing.T) {
	ffm := needFF(t)
	if runtime.GOOS != "windows" {
		t.Skip("занятый файл мешает замене только в Windows")
	}
	shortWait(t, 100*time.Millisecond)
	dir := t.TempDir()
	src := filepath.Join(dir, "png", "800x260_R.png")
	os.MkdirAll(filepath.Dir(src), 0o755)
	if out, err := exec.Command(ffm, "-v", "error", "-f", "lavfi", "-i", "color=gray:s=1600x520,noise=alls=80", "-frames:v", "1", src).CombinedOutput(); err != nil {
		t.Fatalf("%s", out)
	}
	if fileSize(src) <= bannerLimit {
		t.Fatal("PNG мал для проверки")
	}
	h, err := os.Open(src)
	if err != nil {
		t.Fatal(err)
	}
	defer h.Close()
	s := &Server{}
	jpg, webp := filepath.Join(dir, "jpg", "800x260_R.jpg"), filepath.Join(dir, "webp", "800x260_R.webp")
	s.runBanners(BannerReq{Files: []string{src}, JpgDir: filepath.Dir(jpg), WebpDir: filepath.Dir(webp)}, ffm)
	if f := s.files[0]; f.Status != "error" || !strings.Contains(f.Hint, tr("file.busy", "800x260_R.png")) {
		t.Errorf("%s %s %s", f.Status, f.Msg, f.Hint)
	}
	for _, p := range []string{jpg, webp} {
		if mi := getMediaInfo(ffm, p); mi.W != 800 || mi.H != 260 {
			t.Errorf("%s: %dx%d", filepath.Base(p), mi.W, mi.H)
		}
	}
}

// антивирус или облачный диск открывает только что записанный .tmp: раньше переименование срывалось без повтора,
// и PNG не появлялся даже в новой папке (так пропадал 105x167)
func TestPlaceFileScanned(t *testing.T) {
	if runtime.GOOS != "windows" {
		t.Skip("открытый файл мешает переименованию только в Windows")
	}
	dir := t.TempDir()
	from, to := filepath.Join(dir, "a"), filepath.Join(dir, "png", "105x167.png")
	os.WriteFile(from, make([]byte, 9000), 0o644)
	os.MkdirAll(filepath.Dir(to), 0o755)
	os.WriteFile(to+".tmp", nil, 0o644)
	h, err := os.Open(to + ".tmp")
	if err != nil {
		t.Fatal(err)
	}
	defer h.Close()
	if os.Rename(to+".tmp", to) == nil {
		t.Fatal("открытый файл переименовался, тест ничего не проверяет")
	}
	time.AfterFunc(300*time.Millisecond, func() { h.Close() })
	if err := placeFile(context.Background(), from, to); err != nil {
		t.Fatal(err)
	}
	if fileSize(to) != 9000 || fileExists(to+".tmp") {
		t.Errorf("размер %d, хвост %v", fileSize(to), fileExists(to+".tmp"))
	}
}
