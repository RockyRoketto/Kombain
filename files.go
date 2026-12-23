package main

// Файлы и папки: где что лежит, поиск ffmpeg, разбор выбранных путей, имя результата.

import (
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"runtime"
	"strings"
)

func ffName() string {
	if runtime.GOOS == "windows" {
		return "ffmpeg.exe"
	}
	return "ffmpeg"
}

func dataDir() string {
	d, err := os.UserCacheDir()
	if err != nil {
		d = os.TempDir()
	}
	return filepath.Join(d, "ffmpeg-batch")
}

// Папки внутри dataDir. settings.json, window.json и webview лежат прямо в ней:
//
//	ffmpeg\          сам ffmpeg
//	cache\           то, что можно стереть без потерь: preview, drop, update
//	models\<вид>\    скачанные модели, например models\whisper
//	tools\<вид>\     скачанные программы, например tools\whisper
func ffDir() string    { return filepath.Join(dataDir(), "ffmpeg") }
func cacheDir() string { return filepath.Join(dataDir(), "cache") }

func modelDir(kind string) string { return filepath.Join(dataDir(), "models", kind) }
func toolDir(kind string) string  { return filepath.Join(dataDir(), "tools", kind) }

// сюда копируются файлы, перетащенные в окно браузера (пути у них недоступны)
func dropDir() string { return filepath.Join(cacheDir(), "drop") }

func ffPath() string { return filepath.Join(ffDir(), ffName()) }

// migrateData переносит данные из плоской папки старых версий. Звать только тем, кто занял порт:
// тогда другой копии программы нет и файлы никто не держит. Что не вышло перенести сейчас, уедет при следующем запуске,
// а до тех пор ffmpeg найдёт findFFmpeg.
func migrateData() {
	root := dataDir()
	os.MkdirAll(ffDir(), 0o755)
	os.MkdirAll(cacheDir(), 0o755)
	os.MkdirAll(filepath.Join(root, "models"), 0o755)
	os.MkdirAll(filepath.Join(root, "tools"), 0o755)

	// Уже есть новый: старый появился при откате на прошлую версию, он лишний
	if old := filepath.Join(root, ffName()); fileExists(old) {
		if fileExists(ffPath()) {
			os.Remove(old)
		} else {
			os.Rename(old, ffPath())
		}
	}
	if old := filepath.Join(root, "preview"); dirExists(old) {
		if dirExists(proxyDir()) {
			os.RemoveAll(old) // копии всегда можно сделать заново
		} else {
			os.Rename(old, proxyDir())
		}
	}
	// недокачанное и временное переносить незачем
	for _, name := range []string{"drop", "update", "ffmpeg.zip.part", ffName() + ".part"} {
		os.RemoveAll(filepath.Join(root, name))
	}
}

func dirExists(p string) bool {
	st, err := os.Stat(p)
	return err == nil && st.IsDir()
}

func defaultOut() string {
	home, err := os.UserHomeDir()
	if err != nil {
		home = os.TempDir()
	}
	return filepath.Join(home, "Videos", "Konvertor")
}

func isTemp(p string) bool {
	rel, err := filepath.Rel(dropDir(), p)
	return err == nil && rel != "." && !filepath.IsAbs(rel) && !strings.HasPrefix(rel, "..")
}

func cleanupTemp(p string) {
	d := filepath.Dir(p)
	if isTemp(p) && d != dropDir() {
		os.RemoveAll(d)
	}
}

func fileExists(p string) bool {
	st, err := os.Stat(p)
	return err == nil && !st.IsDir()
}

func fileSize(p string) int64 {
	if st, err := os.Stat(p); err == nil {
		return st.Size()
	}
	return 0
}

// порядок: скачанный программой (его она умеет обновлять) → рядом с exe → PATH
func findFFmpeg() string {
	if p := ffPath(); fileExists(p) {
		return p
	}
	if p := filepath.Join(dataDir(), ffName()); fileExists(p) { // старое место, ещё не перенесён
		return p
	}
	if exe, err := os.Executable(); err == nil {
		p := filepath.Join(filepath.Dir(exe), ffName())
		if fileExists(p) {
			return p
		}
	}
	if p, err := exec.LookPath("ffmpeg"); err == nil {
		return p
	}
	return ""
}

func infos(paths []string) []FileInfo {
	res := make([]FileInfo, 0, len(paths))
	for _, p := range paths {
		res = append(res, FileInfo{Path: p, Size: fileSize(p)})
	}
	return res
}

func walkMedia(dir string) []FileInfo {
	var found []string
	filepath.WalkDir(dir, func(p string, d os.DirEntry, err error) error {
		if err == nil && d.IsDir() && p != dir && isPart(p) {
			return filepath.SkipDir // кадры, не дописанные из-за сбоя
		}
		if err == nil && !d.IsDir() && !isPart(p) && mediaExt[strings.ToLower(filepath.Ext(p))] {
			found = append(found, p)
		}
		return nil
	})
	return infos(found)
}

// expandPaths: файлы берём как есть, папки разворачиваем в медиафайлы
func expandPaths(paths []string) []FileInfo {
	var out []FileInfo
	seen := map[string]bool{}
	for _, p := range paths {
		st, err := os.Stat(p)
		if err != nil {
			continue
		}
		var list []FileInfo
		if st.IsDir() {
			list = walkMedia(p)
		} else {
			list = []FileInfo{{Path: p, Size: st.Size()}}
		}
		for _, f := range list {
			if !seen[f.Path] {
				seen[f.Path] = true
				out = append(out, f)
			}
		}
	}
	return out
}

func openFolder(dir string) {
	var cmd *exec.Cmd
	switch runtime.GOOS {
	case "windows":
		cmd = exec.Command("explorer", dir)
	case "darwin":
		cmd = exec.Command("open", dir)
	default:
		cmd = exec.Command("xdg-open", dir)
	}
	cmd.Start()
}

// openWithDefault открывает файл программой по умолчанию (только PDF: больше ничего отсюда не запускаем)
func openWithDefault(path string) error {
	if !strings.EqualFold(filepath.Ext(path), ".pdf") {
		return errors.New(tr("err.openType"))
	}
	if st, err := os.Stat(path); err != nil || st.IsDir() {
		return errors.New(tr("err.noFile"))
	}
	var cmd *exec.Cmd
	switch runtime.GOOS {
	case "windows":
		cmd = exec.Command("rundll32", "url.dll,FileProtocolHandler", path)
	case "darwin":
		cmd = exec.Command("open", path)
	default:
		cmd = exec.Command("xdg-open", path)
	}
	return cmd.Start()
}

var badName = regexp.MustCompile(`[<>:"/\\|?*\x00-\x1f]`)

func safeName(n string) string {
	n = badName.ReplaceAllString(filepath.Base(strings.ReplaceAll(n, "\\", "/")), "_")
	n = strings.Trim(n, " .")
	if n == "" {
		n = "file"
	}
	return n
}

func outPath(src string, req StartReq, ext string, used map[string]bool) string {
	return outPathNamed(src, fileStem(src), "."+ext, req, used)
}

// seqOutPath: папка для кадров этого видео
func seqOutPath(src string, req StartReq, used map[string]bool) string {
	return outPathNamed(src, fileStem(src)+tr("seq.dirSuffix"), "", req, used)
}

func outPathNamed(src, stem, suffix string, req StartReq, used map[string]bool) string {
	od := strings.TrimSpace(req.OutDir)
	folder := filepath.Dir(src)
	switch {
	case isTemp(src): // перетащенные файлы: у них нет исходной папки
		switch {
		case od != "" && !req.SameDir:
			folder = od
		case strings.TrimSpace(req.DropOut) != "":
			folder = strings.TrimSpace(req.DropOut)
		default:
			folder = defaultOut()
		}
	case od != "" && !req.SameDir:
		folder = od
	}
	// путь из поля ввода может быть относительным, а два прохода работают из временной папки
	if abs, err := filepath.Abs(folder); err == nil {
		folder = abs
	}
	os.MkdirAll(folder, 0o755)
	copyMode := req.Copy && !req.Overwrite
	for n := 0; ; n++ {
		name := stem
		switch {
		case n >= 1 && copyMode:
			name = fmt.Sprintf("%s (%d)", stem, n)
		case n == 1:
			name = stem + "_converted"
		case n > 1:
			name = fmt.Sprintf("%s_converted_%d", stem, n)
		}
		dst := filepath.Join(folder, name+suffix)
		key := strings.ToLower(dst)
		if strings.EqualFold(dst, src) || used[key] || (copyMode && hasResult(dst)) {
			continue
		}
		used[key] = true
		return dst
	}
}
