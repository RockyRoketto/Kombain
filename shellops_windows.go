package main

// Действия Windows для галереи картинок: удалить в корзину (SHFileOperation с FOF_ALLOWUNDO, чтобы удалённое
// можно было вернуть), показать файл выделенным в его папке, положить картинку в буфер обмена.

import (
	"errors"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"syscall"
	"time"
	"unicode/utf16"
	"unsafe"

	"golang.org/x/sys/windows"
)

var procSHFileOperation = windows.NewLazySystemDLL("shell32.dll").NewProc("SHFileOperationW")

// shFileOpStruct — SHFILEOPSTRUCTW (в 64-битной сборке выравнивание обычное)
type shFileOpStruct struct {
	hwnd     uintptr
	wFunc    uint32
	pFrom    *uint16
	pTo      *uint16
	flags    uint16
	aborted  int32
	mappings uintptr
	title    *uint16
}

func moveToTrash(paths []string) error {
	if len(paths) == 0 {
		return nil
	}
	var from []uint16 // пути через ноль, в конце два нуля
	for _, p := range paths {
		from = append(from, utf16.Encode([]rune(p))...)
		from = append(from, 0)
	}
	from = append(from, 0)
	const foDelete, flags = 3, 0x0040 | 0x0010 | 0x0004 | 0x0400 // ALLOWUNDO, NOCONFIRMATION, SILENT, NOERRORUI
	op := shFileOpStruct{wFunc: foDelete, pFrom: &from[0], flags: flags}
	r, _, _ := procSHFileOperation.Call(uintptr(unsafe.Pointer(&op)))
	if r != 0 {
		return errors.New(tr("err.trash"))
	}
	if op.aborted != 0 {
		return errors.New(tr("err.trash"))
	}
	return nil
}

// hasTrash: корзина есть только на встроенных дисках, с флешки и из сети Windows удаляет сразу насовсем
func hasTrash(path string) bool {
	root, err := windows.UTF16PtrFromString(filepath.VolumeName(path) + `\`)
	return err == nil && windows.GetDriveType(root) == windows.DRIVE_FIXED
}

// explorerCmd: Проводник с папкой dir. Кавычки ставим сами: Go берёт в кавычки только пути с пробелом, а Проводник
// делит путь с запятой на части и открывает не ту папку.
func explorerCmd(dir string) *exec.Cmd {
	cmd := exec.Command("explorer")
	cmd.SysProcAttr = &syscall.SysProcAttr{CmdLine: `explorer "` + dir + `"`}
	return cmd
}

// revealFile открывает папку в Проводнике с выделенным файлом. Кавычки ставим сами: Проводник не понимает
// стандартное экранирование Go, если весь аргумент /select,… взят в кавычки.
func revealFile(path string) {
	cmd := exec.Command("explorer")
	cmd.SysProcAttr = &syscall.SysProcAttr{CmdLine: `explorer /select,"` + path + `"`}
	cmd.Start()
}

var (
	procOpenClipboard    = windows.NewLazySystemDLL("user32.dll").NewProc("OpenClipboard")
	procCloseClipboard   = windows.NewLazySystemDLL("user32.dll").NewProc("CloseClipboard")
	procEmptyClipboard   = windows.NewLazySystemDLL("user32.dll").NewProc("EmptyClipboard")
	procSetClipboardData = windows.NewLazySystemDLL("user32.dll").NewProc("SetClipboardData")
	procClipSeq          = windows.NewLazySystemDLL("user32.dll").NewProc("GetClipboardSequenceNumber")
	procRegisterClipFmt  = windows.NewLazySystemDLL("user32.dll").NewProc("RegisterClipboardFormatW")
	procGlobalAlloc      = windows.NewLazySystemDLL("kernel32.dll").NewProc("GlobalAlloc")
	procGlobalLock       = windows.NewLazySystemDLL("kernel32.dll").NewProc("GlobalLock")
	procGlobalUnlock     = windows.NewLazySystemDLL("kernel32.dll").NewProc("GlobalUnlock")
	procGlobalFree       = windows.NewLazySystemDLL("kernel32.dll").NewProc("GlobalFree")
)

// clipPut: кусок памяти для буфера обмена; после удачного SetClipboardData он принадлежит системе
func clipPut(format uintptr, data []byte) bool {
	h, _, _ := procGlobalAlloc.Call(0x0002, uintptr(len(data))) // GMEM_MOVEABLE
	if h == 0 {
		return false
	}
	p, _, _ := procGlobalLock.Call(h)
	if p == 0 {
		procGlobalFree.Call(h)
		return false
	}
	copy(unsafe.Slice((*byte)(unsafe.Pointer(p)), len(data)), data)
	procGlobalUnlock.Call(h)
	if r, _, _ := procSetClipboardData.Call(format, h); r == 0 {
		procGlobalFree.Call(h)
		return false
	}
	return true
}

// copyImage кладёт картинку в буфер обмена двумя видами: "PNG" (с прозрачностью, его берут браузеры, Figma,
// Photoshop) и CF_DIB (его понимают все, вплоть до Paint и мессенджеров)
func copyImage(pngData []byte, dib []byte) error {
	runtime.LockOSThread()
	defer runtime.UnlockOSThread()
	var ok uintptr
	for i := 0; i < 10; i++ { // буфер может держать другая программа
		if ok, _, _ = procOpenClipboard.Call(0); ok != 0 {
			break
		}
		time.Sleep(30 * time.Millisecond)
	}
	if ok == 0 {
		return errors.New(tr("err.clipboard"))
	}
	defer procCloseClipboard.Call()
	procEmptyClipboard.Call()
	name, _ := windows.UTF16PtrFromString("PNG")
	fmtPNG, _, _ := procRegisterClipFmt.Call(uintptr(unsafe.Pointer(name)))
	a := fmtPNG != 0 && clipPut(fmtPNG, pngData)
	b := clipPut(8, dib) // CF_DIB
	if !a && !b {
		return errors.New(tr("err.clipboard"))
	}
	return nil
}

// copyText кладёт текст в буфер обмена (CF_UNICODETEXT). navigator.clipboard в окне программы не всегда пускает.
func copyText(text string) error {
	u, err := windows.UTF16FromString(text)
	if err != nil {
		return err
	}
	b := make([]byte, len(u)*2)
	for i, c := range u {
		b[2*i], b[2*i+1] = byte(c), byte(c>>8)
	}
	runtime.LockOSThread()
	defer runtime.UnlockOSThread()
	var ok uintptr
	for i := 0; i < 10; i++ {
		if ok, _, _ = procOpenClipboard.Call(0); ok != 0 {
			break
		}
		time.Sleep(30 * time.Millisecond)
	}
	if ok == 0 {
		return errors.New(tr("err.clipboard"))
	}
	defer procCloseClipboard.Call()
	procEmptyClipboard.Call()
	if !clipPut(13, b) { // CF_UNICODETEXT
		return errors.New(tr("err.clipboard"))
	}
	return nil
}

// clipSeq: номер содержимого буфера обмена, растёт при каждом копировании в любой программе
func clipSeq() uint32 {
	n, _, _ := procClipSeq.Call()
	return uint32(n)
}

// documentsDir: «Документы» пользователя, даже если папку перенесли на другой диск или в OneDrive
func documentsDir() string {
	if dir, err := windows.KnownFolderPath(windows.FOLDERID_Documents, 0); err == nil {
		return dir
	}
	home, _ := os.UserHomeDir()
	return filepath.Join(home, "Documents")
}
