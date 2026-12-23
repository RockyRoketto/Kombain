//go:build windows

package main

import (
	"syscall"
	"unsafe"
)

func memStatus() (total, avail uint64) {
	var m struct {
		length, load                                                  uint32
		total, avail, totalPage, availPage, virt, availVirt, availExt uint64
	}
	m.length = uint32(unsafe.Sizeof(m))
	r, _, _ := syscall.NewLazyDLL("kernel32.dll").NewProc("GlobalMemoryStatusEx").Call(uintptr(unsafe.Pointer(&m)))
	if r == 0 {
		return 0, 0
	}
	return m.total, m.avail
}

// availableRAM: сколько байт памяти свободно; 0 — узнать не вышло
func availableRAM() uint64 {
	_, avail := memStatus()
	return avail
}

// totalRAM: сколько байт памяти в компьютере; 0 — узнать не вышло
func totalRAM() uint64 {
	total, _ := memStatus()
	return total
}

// lowerThread: приоритет текущего потока чуть ниже обычного. Звать после runtime.LockOSThread без Unlock.
func lowerThread() {
	k32 := syscall.NewLazyDLL("kernel32.dll")
	h, _, _ := k32.NewProc("GetCurrentThread").Call()
	k32.NewProc("SetThreadPriority").Call(h, ^uintptr(0)) // THREAD_PRIORITY_BELOW_NORMAL
}
