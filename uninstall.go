package main

// Что стирается при удалении программы. Картинки галереи генератора (вместе с .json о них) человек рисовал сам,
// поэтому они остаются; всё остальное — ffmpeg, движки, модели, настройки, референсы — удаляется.

import (
	"os"
	"path/filepath"
	"strings"
)

// pathWithin: p — это папка dir или что-то внутри неё (регистр букв в Windows не важен)
func pathWithin(p, dir string) bool {
	rel, err := filepath.Rel(dir, p)
	return err == nil && rel != ".." && !strings.HasPrefix(rel, ".."+string(os.PathSeparator))
}

// removeExcept стирает root со всем содержимым, кроме папки keep (пусто — стирается всё). Папки на пути к keep остаются.
func removeExcept(root, keep string) {
	if keep != "" {
		if pathWithin(root, keep) {
			return // это сама галерея или что-то в ней
		}
		if pathWithin(keep, root) {
			entries, _ := os.ReadDir(root)
			for _, e := range entries {
				removeExcept(filepath.Join(root, e.Name()), keep)
			}
			return
		}
	}
	os.RemoveAll(root)
}

// hasFiles: в папке есть хоть один файл, кроме миниатюр
func hasFiles(dir string) bool {
	found := false
	filepath.WalkDir(dir, func(p string, d os.DirEntry, err error) error {
		if err != nil {
			return nil
		}
		if d.IsDir() {
			if d.Name() == ".thumbs" {
				return filepath.SkipDir
			}
			return nil
		}
		found = true
		return filepath.SkipAll
	})
	return found
}

// uninstallFiles стирает папки программы (data и install). Возвращает папку галереи, если в ней есть что оставить,
// иначе пусто. gallery берут до вызова: выбор папки ИИ записан внутри data.
func uninstallFiles(data, install, gallery string) (kept string) {
	if hasFiles(gallery) {
		kept = gallery
		os.RemoveAll(filepath.Join(gallery, ".thumbs")) // миниатюры соберутся заново
	}
	removeExcept(data, kept)
	removeExcept(install, kept)
	return kept
}
