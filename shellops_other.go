//go:build !windows

package main

import (
	"os"
	"os/exec"
)

// moveToTrash: вне Windows корзины нет, удаляем сразу (программа собирается для Windows, это для тестов)
func moveToTrash(paths []string) error {
	for _, p := range paths {
		if err := os.Remove(p); err != nil {
			return err
		}
	}
	return nil
}

func hasTrash(path string) bool { return false }

func revealFile(path string) {}

func explorerCmd(dir string) *exec.Cmd { return exec.Command("explorer", dir) }

func copyImage(pngData []byte, dib []byte) error { return errT("dlg.onlyWindows") }
func copyText(text string) error                 { return errT("dlg.onlyWindows") }
func clipSeq() uint32                            { return 0 }

func documentsDir() string {
	home, _ := os.UserHomeDir()
	return home
}
