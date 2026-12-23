package main

// Связки доски с другими вкладками (web/js/boardlink.js): картинка с доски отдаётся файлом, кадр плеера и монтажа
// кладётся на доску. Обе стороны пишут в одну видимую папку: рядом с такими файлами вкладки складывают результаты.

import (
	"bytes"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strings"
)

func boardOutDir() string { return filepath.Join(defaultOut(), "Board") }

// boardGive кладёт присланную страницей картинку в папку dir под именем name. Такая же уже лежит — берём её,
// другая с тем же именем не затирается: добавляется « (2)».
func boardGive(dir, name string, r io.Reader) (FileInfo, error) {
	name = safeName(name)
	ext := strings.ToLower(filepath.Ext(name))
	if !boardFileOK(name) {
		return FileInfo{}, errT("err.badRequest")
	}
	data, err := io.ReadAll(io.LimitReader(r, boardMaxImg+1))
	if err != nil {
		return FileInfo{}, err
	}
	if len(data) > boardMaxImg {
		return FileInfo{}, errBoardBig
	}
	stem := strings.TrimSuffix(name, filepath.Ext(name))
	p := filepath.Join(dir, stem+ext)
	for n := 2; ; n++ {
		old, err := os.ReadFile(p)
		if os.IsNotExist(err) {
			break
		}
		if err == nil && bytes.Equal(old, data) {
			return FileInfo{Path: p, Size: int64(len(data))}, nil
		}
		if n > 1000 {
			return FileInfo{}, os.ErrExist
		}
		p = filepath.Join(dir, fmt.Sprintf("%s (%d)%s", stem, n, ext))
	}
	if err := writeFileAtomic(p, data); err != nil {
		return FileInfo{}, err
	}
	return FileInfo{Path: p, Size: int64(len(data))}, nil
}

func boardOutIf(on bool) string {
	if on {
		return boardOutDir()
	}
	return ""
}
