//go:build windows

package main

import (
	"os"
	"os/exec"
	"testing"
	"time"
	"unsafe"

	"golang.org/x/sys/windows"
)

// запущенный через startTied процесс лежит в объекте задания программы; заодно видно, сколько стоит привязка
func TestStartTied(t *testing.T) {
	child := func() *exec.Cmd {
		cmd := exec.Command(os.Args[0], "-test.run=^TestBgFakeWorker$")
		cmd.Env = append(os.Environ(), "KB_BG_FAKE=hang")
		return cmd
	}
	cmd := child()
	if err := startTied(cmd); err != nil {
		t.Fatal(err)
	}
	defer func() {
		cmd.Process.Kill()
		cmd.Wait()
	}()
	p, err := windows.OpenProcess(windows.PROCESS_QUERY_LIMITED_INFORMATION, false, uint32(cmd.Process.Pid))
	if err != nil {
		t.Fatal(err)
	}
	defer windows.CloseHandle(p)
	var in int32
	proc := windows.NewLazySystemDLL("kernel32.dll").NewProc("IsProcessInJob")
	if r, _, err := proc.Call(uintptr(p), uintptr(killJobHandle()), uintptr(unsafe.Pointer(&in))); r == 0 || in == 0 {
		t.Fatal("процесс не в задании", err)
	}
	t0 := time.Now()
	for i := 0; i < 100; i++ {
		dieWithUs(cmd)
	}
	t.Logf("привязка: %v на запуск", time.Since(t0)/100)
}
