package main

// Окно на весь монитор (презентация «Доски», web/js/boardshow.js): рамку и заголовок убираем, потом возвращаем как было.

import "unsafe"

var (
	pGetWindowLongPtrW = user32.NewProc("GetWindowLongPtrW")
	pSetWindowLongPtrW = user32.NewProc("SetWindowLongPtrW")
	pMonitorFromWindow = user32.NewProc("MonitorFromWindow")

	fullWas *windowPlacement // место окна до полного экрана; nil — окно обычное. Только в оконном потоке
)

const gwlStyle = ^uintptr(15) // -16

func windowFull(on bool) bool {
	if mainHwnd == 0 || browserMode.Load() {
		return false
	}
	runOnUI(func() { setWindowFull(on) })
	return true
}

func setWindowFull(on bool) {
	if on == (fullWas != nil) {
		return
	}
	style, _, _ := pGetWindowLongPtrW.Call(mainHwnd, gwlStyle)
	if !on {
		wp := *fullWas
		fullWas = nil
		pSetWindowLongPtrW.Call(mainHwnd, gwlStyle, style|wsOverlappedWindow)
		pSetWindowPlacement.Call(mainHwnd, uintptr(unsafe.Pointer(&wp)))
		pSetWindowPos.Call(mainHwnd, 0, 0, 0, 0, 0, swpNoSize|swpNoMove|swpNoZOrder|swpNoActivate|swpFrameChanged)
		return
	}
	var mi struct {
		Size          uint32
		Monitor, Work winRect
		Flags         uint32
	}
	mi.Size = uint32(unsafe.Sizeof(mi))
	const monitorDefaultToNearest = 2
	mon, _, _ := pMonitorFromWindow.Call(mainHwnd, monitorDefaultToNearest)
	if r, _, _ := pGetMonitorInfoW.Call(mon, uintptr(unsafe.Pointer(&mi))); r == 0 {
		return
	}
	wp := windowPlacement{Length: uint32(unsafe.Sizeof(windowPlacement{}))}
	if r, _, _ := pGetWindowPlacement.Call(mainHwnd, uintptr(unsafe.Pointer(&wp))); r == 0 {
		return
	}
	fullWas = &wp
	m := mi.Monitor
	pSetWindowLongPtrW.Call(mainHwnd, gwlStyle, style&^wsOverlappedWindow)
	pSetWindowPos.Call(mainHwnd, 0, uintptr(m.Left), uintptr(m.Top), uintptr(m.Right-m.Left), uintptr(m.Bottom-m.Top), swpNoZOrder|swpFrameChanged)
}
