package main

// Готовый файл — на место в папку человека: старый файл бывает занят (просмотрщик, антивирус, проводник, сетевой диск).

import (
	"context"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"runtime"
	"syscall"
	"time"
)

// placeFile копирует from на место to: рядом с to во временный файл, потом подмена, потом сверка размера.
// Не вышло — повторяет до replaceWait (сама replaceFile повторяет только переименование). При отказе to не меняется.
func placeFile(ctx context.Context, from, to string) error {
	data, err := os.ReadFile(from)
	if err != nil {
		return err
	}
	tmp, end, wrote := to+".tmp", time.Now().Add(replaceWait), false
	for {
		// записанное не переписываем: свежий файл держит антивирус или облачный диск, и после записи он проверял бы его снова
		if err = nil; !wrote || fileSize(tmp) != int64(len(data)) {
			if err = os.MkdirAll(filepath.Dir(to), 0o755); err == nil {
				err = os.WriteFile(tmp, data, 0o644)
			}
			wrote = err == nil
		}
		if err == nil {
			err = os.Rename(tmp, to)
		}
		if err == nil {
			if n := fileSize(to); n == int64(len(data)) {
				return nil
			} else {
				err = fmt.Errorf("%s: %d / %d", filepath.Base(to), n, len(data))
			}
		}
		if !time.Now().Before(end) {
			break
		}
		select {
		case <-ctx.Done():
			os.Remove(tmp)
			return err
		case <-time.After(50 * time.Millisecond):
		}
	}
	os.Remove(tmp)
	return placeWhy(err, to)
}

// placeWhy: понятная причина вместо «rename …: Access is denied»
func placeWhy(err error, to string) error {
	var no syscall.Errno
	win := runtime.GOOS == "windows" && errors.As(err, &no)
	switch {
	case win && (no == 112 || no == 39): // ERROR_DISK_FULL, ERROR_HANDLE_DISK_FULL
		return errT("hw.diskNo")
	case errors.Is(err, fs.ErrPermission), win && (no == 32 || no == 33): // ERROR_SHARING_VIOLATION, ERROR_LOCK_VIOLATION
		return errT("file.busy", filepath.Base(to))
	}
	return err
}
