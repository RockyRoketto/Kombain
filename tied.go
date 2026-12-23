package main

import (
	"os/exec"
)

// Долгие запуски ffmpeg, whisper и sd-cli идут через эти функции: процесс привязывается к программе (dieWithUs) и
// не остаётся считать после её падения. Короткие вызовы (ffprobe, миниатюры, версия) обходятся без этого.

// startTied: cmd.Start с привязкой
func startTied(cmd *exec.Cmd) error {
	err := cmd.Start()
	if err == nil {
		dieWithUs(cmd)
	}
	return err
}

// runTied: cmd.Run с привязкой
func runTied(cmd *exec.Cmd) error {
	if err := startTied(cmd); err != nil {
		return err
	}
	return cmd.Wait()
}
