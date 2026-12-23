//go:build windows

package main

// Установка «для текущего пользователя», без прав администратора:
//   exe → %LOCALAPPDATA%\Programs\Konvertor\Konvertor.exe
//   ярлыки → меню «Пуск» (и по желанию рабочий стол)
//   запись в «Установленных приложениях» (HKCU\...\Uninstall\Konvertor9000)
// Удаление: Konvertor.exe --uninstall (его и вызывает Windows из «Приложений»).

import (
	"context"
	"fmt"
	"io"
	"net"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"syscall"
	"time"
	"unsafe"

	"golang.org/x/sys/windows"
	"golang.org/x/sys/windows/registry"
)

const uninstallKey = `Software\Microsoft\Windows\CurrentVersion\Uninstall\Konvertor9000`

// так назывались ярлыки раньше: при обновлении старые убираются
var oldShortcutNames = []string{"Конвертор 9000.lnk", "Конвертер 9000.lnk", "Konverter 9000.lnk"}

// shortcutFile: ярлык называется на языке, выбранном при установке
func shortcutFile() string { return tr("app.name") + ".lnk" }

// shortcutNames: все названия, которые ярлык мог получить раньше
func shortcutNames() []string {
	return append(oldShortcutNames[:len(oldShortcutNames):len(oldShortcutNames)], goDict[langRU]["app.name"]+".lnk", goDict[langEN]["app.name"]+".lnk")
}

var (
	pCoUninitialize = ole32.NewProc("CoUninitialize")

	clsidShellLink = windows.GUID{Data1: 0x00021401, Data4: [8]byte{0xC0, 0, 0, 0, 0, 0, 0, 0x46}}
	iidShellLinkW  = windows.GUID{Data1: 0x000214F9, Data4: [8]byte{0xC0, 0, 0, 0, 0, 0, 0, 0x46}}
	iidPersistFile = windows.GUID{Data1: 0x0000010B, Data4: [8]byte{0xC0, 0, 0, 0, 0, 0, 0, 0x46}}
	mbOK           = uintptr(0x00)
	mbIconInfo     = uintptr(0x40)
	mbIconWarn     = uintptr(0x30)
	mbDefButton2   = uintptr(0x100)
	createNoWindow = uint32(0x08000000)
)

func installDir() string {
	d := os.Getenv("LOCALAPPDATA")
	if d == "" {
		d, _ = os.UserCacheDir()
	}
	return filepath.Join(d, "Programs", "Konvertor")
}

func installExe() string { return filepath.Join(installDir(), "Konvertor.exe") }

func selfExe() string {
	p, err := os.Executable()
	if err != nil {
		return ""
	}
	if r, err := filepath.EvalSymlinks(p); err == nil {
		p = r
	}
	return filepath.Clean(p)
}

func installedVersion() string {
	k, err := registry.OpenKey(registry.CURRENT_USER, uninstallKey, registry.QUERY_VALUE)
	if err != nil {
		return ""
	}
	defer k.Close()
	v, _, _ := k.GetStringValue("DisplayVersion")
	return v
}

func installInfo() InstallInfo {
	ii := InstallInfo{Supported: true, Dir: installDir(), Version: installedVersion()}
	ii.Installed = strings.EqualFold(selfExe(), filepath.Clean(installExe()))
	switch {
	case ii.Installed:
	case !fileExists(installExe()) || ii.Version == "":
		ii.Offer = "install"
	case cmpVer(appVersion, ii.Version) > 0:
		ii.Offer = "upgrade"
	}
	return ii
}

// writeCopy: содержимое src в новый файл path, дописанное на диск; при ошибке path не остаётся
func writeCopy(src, path string) error {
	in, err := os.Open(src)
	if err != nil {
		return err
	}
	defer in.Close()
	out, err := os.OpenFile(path, os.O_CREATE|os.O_WRONLY|os.O_TRUNC, 0o755)
	if err != nil {
		return err
	}
	_, err = io.Copy(out, in)
	if err == nil {
		err = out.Sync()
	}
	if e := out.Close(); err == nil {
		err = e
	}
	if err != nil {
		os.Remove(path)
	}
	return err
}

func copyFile(src, dst string) error {
	tmp := dst + ".new"
	if err := writeCopy(src, tmp); err != nil {
		return err
	}
	if err := os.Rename(tmp, dst); err != nil {
		os.Remove(tmp)
		return err
	}
	return nil
}

func doInstall(desktop bool) error {
	src, dst := selfExe(), installExe()
	if src == "" {
		return errT("inst.noSelf")
	}
	if err := os.MkdirAll(installDir(), 0o755); err != nil {
		return err
	}
	renameOldShortcuts()
	if !strings.EqualFold(src, filepath.Clean(dst)) {
		if err := copyFile(src, dst); err != nil {
			if fileExists(dst) {
				return errT("inst.replaceBusy", dst)
			}
			return errT("inst.copyFailed", err)
		}
	}

	if dir, err := windows.KnownFolderPath(windows.FOLDERID_Programs, 0); err == nil {
		if err := createShortcut(filepath.Join(dir, shortcutFile()), dst); err != nil {
			return errT("inst.startShortcut", err)
		}
	}
	addSendTo(dst)
	addProjectType(dst)
	desk := ""
	if dir, err := windows.KnownFolderPath(windows.FOLDERID_Desktop, 0); err == nil {
		desk = filepath.Join(dir, shortcutFile())
	}
	if desk != "" {
		if desktop {
			if err := createShortcut(desk, dst); err != nil {
				return errT("inst.deskShortcut", err)
			}
		} else {
			os.Remove(desk)
		}
	}
	return writeUninstallEntry(dst)
}

// Файлы проекта монтажа и доски: у них иконка программы, двойной щелчок открывает их в программе. Только для текущего пользователя.
const (
	classesKey    = `Software\Classes`
	projectProgID = "Konvertor9000.Project"
	boardProgID   = "Konvertor9000.Board"
)

func writeProjectType(root, exe string) error {
	set := func(path, val string) error {
		k, _, err := registry.CreateKey(registry.CURRENT_USER, root+`\`+path, registry.SET_VALUE)
		if err != nil {
			return err
		}
		defer k.Close()
		return k.SetStringValue("", val)
	}
	for _, v := range [][2]string{
		{projectExt, projectProgID},
		{projectOldExt, projectProgID},
		{projectProgID, tr("dlg.projectFile")},
		{projectProgID + `\DefaultIcon`, `"` + exe + `",0`},
		{projectProgID + `\shell\open\command`, `"` + exe + `" "%1"`},
		{boardExt, boardProgID},
		{boardProgID, tr("dlg.boardFile")},
		{boardProgID + `\DefaultIcon`, `"` + exe + `",0`},
		{boardProgID + `\shell\open\command`, `"` + exe + `" "%1"`},
	} {
		if err := set(v[0], v[1]); err != nil {
			return err
		}
	}
	return nil
}

func deleteProjectType(root string) {
	for _, path := range []string{projectProgID + `\shell\open\command`, projectProgID + `\shell\open`, projectProgID + `\shell`, projectProgID + `\DefaultIcon`, projectProgID, projectExt, projectOldExt,
		boardProgID + `\shell\open\command`, boardProgID + `\shell\open`, boardProgID + `\shell`, boardProgID + `\DefaultIcon`, boardProgID, boardExt} {
		registry.DeleteKey(registry.CURRENT_USER, root+`\`+path)
	}
}

// addProjectType: без него программа всё равно работает, поэтому ошибка не мешает установке. Проводнику надо сказать, что иконки поменялись.
func addProjectType(exe string) {
	if writeProjectType(classesKey, exe) == nil {
		const shcneAssocChanged = 0x08000000
		windows.NewLazySystemDLL("shell32.dll").NewProc("SHChangeNotify").Call(shcneAssocChanged, 0, 0, 0)
	}
}

// shortcutFolders: где лежат ярлыки программы
var shortcutFolders = []*windows.KNOWNFOLDERID{windows.FOLDERID_Programs, windows.FOLDERID_Desktop, windows.FOLDERID_SendTo}

// addSendTo: пункт в меню Windows «Отправить». Без него программа всё равно работает, поэтому ошибка не мешает установке.
func addSendTo(exe string) {
	if dir, err := windows.KnownFolderPath(windows.FOLDERID_SendTo, 0); err == nil {
		createShortcut(filepath.Join(dir, shortcutFile()), exe)
	}
}

// renameOldShortcuts: ярлыки со старым названием или на другом языке переименовать в новое
func renameOldShortcuts() {
	cur := shortcutFile()
	for _, id := range shortcutFolders {
		if dir, err := windows.KnownFolderPath(id, 0); err == nil {
			for _, name := range shortcutNames() {
				if old := filepath.Join(dir, name); name != cur && fileExists(old) {
					os.Rename(old, filepath.Join(dir, cur))
				}
			}
		}
	}
}

func writeUninstallEntry(exe string) error {
	k, _, err := registry.CreateKey(registry.CURRENT_USER, uninstallKey, registry.SET_VALUE)
	if err != nil {
		return errT("inst.uninstallEntry", err)
	}
	defer k.Close()
	k.SetStringValue("DisplayName", tr("app.name"))
	k.SetStringValue("DisplayVersion", appVersion)
	k.SetStringValue("Publisher", appAuthor)
	k.SetStringValue("DisplayIcon", exe+",0")
	k.SetStringValue("InstallLocation", installDir())
	k.SetStringValue("UninstallString", `"`+exe+`" --uninstall`)
	k.SetStringValue("InstallDate", time.Now().Format("20060102"))
	k.SetDWordValue("NoModify", 1)
	k.SetDWordValue("NoRepair", 1)
	size := fileSize(exe) + fileSize(ffPath())
	k.SetDWordValue("EstimatedSize", uint32(size/1024))
	return nil
}

// createShortcut делает .lnk через IShellLinkW + IPersistFile
func createShortcut(lnk, target string) error {
	runtime.LockOSThread()
	defer runtime.UnlockOSThread()
	hr, _, _ := pCoInitializeEx.Call(0, 2) // COINIT_APARTMENTTHREADED
	if hr == 0 || hr == 1 {                // S_OK / S_FALSE
		defer pCoUninitialize.Call()
	}

	var sl unsafe.Pointer
	r, _, _ := pCoCreateInstance.Call(uintptr(unsafe.Pointer(&clsidShellLink)), 0, 1, // CLSCTX_INPROC_SERVER
		uintptr(unsafe.Pointer(&iidShellLinkW)), uintptr(unsafe.Pointer(&sl)))
	if int32(r) < 0 || sl == nil {
		return fmt.Errorf("ShellLink 0x%08X", uint32(r))
	}
	defer comRelease(sl)

	comCall(sl, 20, uintptr(unsafe.Pointer(u16(target))))                // SetPath
	comCall(sl, 9, uintptr(unsafe.Pointer(u16(filepath.Dir(target)))))   // SetWorkingDirectory
	comCall(sl, 7, uintptr(unsafe.Pointer(u16(tr("app.shortcutDesc"))))) // SetDescription
	comCall(sl, 17, uintptr(unsafe.Pointer(u16(target))), 0)             // SetIconLocation

	var pf unsafe.Pointer
	if r := comCall(sl, 0, uintptr(unsafe.Pointer(&iidPersistFile)), uintptr(unsafe.Pointer(&pf))); int32(r) < 0 || pf == nil {
		return fmt.Errorf("IPersistFile 0x%08X", uint32(r))
	}
	defer comRelease(pf)
	os.MkdirAll(filepath.Dir(lnk), 0o755)
	if r := comCall(pf, 6, uintptr(unsafe.Pointer(u16(lnk))), 1); int32(r) < 0 { // Save
		return errT("inst.saveShortcut", uint32(r))
	}
	return nil
}

// ---------- обновление самой программы (см. selfupdate.go) ----------

func canSelfUpdate() bool { return selfExe() != "" }

// replaceSelf: запущенный exe Windows удалить не даёт, но переименовать — даёт.
func replaceSelf(newExe string) error {
	self := selfExe()
	if self == "" {
		return errT("inst.noSelf")
	}
	if err := swapExe(newExe, self); err != nil {
		return err
	}
	os.Remove(newExe)
	return nil
}

// exeRename: переименование при замене exe (в проверках подставное)
var exeRename = os.Rename

// swapExe: сначала копия нового exe ложится рядом (self.new), и только потом два быстрых переименования:
// self → self.old, self.new → self. Обрыв во время долгого копирования оставляет прежнюю программу на месте.
// .new и .old убирает следующий запуск (afterUpdate).
func swapExe(newExe, self string) error {
	fresh, old := self+".new", self+".old"
	if err := writeCopy(newExe, fresh); err != nil {
		return errT("inst.writeFailed", err)
	}
	os.Remove(old)
	if err := exeRename(self, old); err != nil {
		os.Remove(fresh)
		return errT("inst.notWritable", self)
	}
	if err := exeRename(fresh, self); err != nil {
		exeRename(old, self)
		os.Remove(fresh)
		return errT("inst.writeFailed", err)
	}
	return nil
}

// cleanUpdate: остатки обновления рядом с exe. .old может ещё держать прошлый процесс, поэтому пробуем несколько раз.
func cleanUpdate(self string) {
	os.Remove(self + ".new")
	for i := 0; i < 20; i++ {
		if err := os.Remove(self + ".old"); err == nil || os.IsNotExist(err) {
			return
		}
		time.Sleep(500 * time.Millisecond)
	}
}

// restartSelf запускает новый exe и закрывает этот (новый подождёт, пока освободится порт)
func restartSelf(s *Server) {
	time.Sleep(1500 * time.Millisecond) // интерфейс успевает показать «перезапускаю»
	self := selfExe()
	cmd := exec.Command(self, "--updated")
	cmd.Dir = filepath.Dir(self)
	if err := cmd.Start(); err != nil {
		msgBox(tr("inst.restartFailed"), mbOK|mbIconInfo)
	}
	saveWindowPlace()
	s.stopAll()
	os.Exit(0)
}

// afterUpdate: убрать остатки .new и .old от прошлой версии и поправить версию в «Установленных приложениях»
func afterUpdate(inst InstallInfo) InstallInfo {
	go cleanUpdate(selfExe())
	if inst.Installed {
		renameOldShortcuts()
	}
	if inst.Installed && inst.Version != appVersion {
		addSendTo(selfExe()) // установка старой версии такого пункта не делала
		addProjectType(selfExe())
		go refreshIcons()
		if writeUninstallEntry(selfExe()) == nil {
			return installInfo()
		}
	}
	return inst
}

// refreshIcons: путь к exe после обновления тот же, поэтому Проводник показывает старую иконку из своего кэша, пока его не сбросить.
func refreshIcons() {
	dir, err := windows.GetSystemDirectory()
	if err != nil {
		return
	}
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	cmd := exec.CommandContext(ctx, filepath.Join(dir, "ie4uinit.exe"), "-show")
	hide(cmd)
	cmd.Run()
	const shcneAssocChanged = 0x08000000
	windows.NewLazySystemDLL("shell32.dll").NewProc("SHChangeNotify").Call(shcneAssocChanged, 0, 0, 0)
}

func msgBox(text string, flags uintptr) uintptr {
	r, _, _ := pMessageBoxW.Call(0, uintptr(unsafe.Pointer(u16(text))), uintptr(unsafe.Pointer(u16(tr("app.name")))), flags)
	return r
}

// runUninstall: Konvertor.exe --uninstall
func runUninstall() {
	// программа открыта (держит свой порт) — сначала пусть закроют
	if ln, err := net.Listen("tcp", "127.0.0.1:47831"); err != nil {
		msgBox(tr("inst.uninstallOpen"), mbOK|mbIconWarn)
		return
	} else {
		ln.Close()
	}
	// выбор папки ИИ записан в dataDir, поэтому читаем его до удаления
	ai, gallery := aiRoot(), genGalleryRoot()
	ask := tr("inst.uninstallAsk", tr("app.name"))
	if !pathWithin(ai, dataDir()) && dirExists(ai) {
		ask += "\n\n" + tr("inst.uninstallAiKept", ai)
	}
	if msgBox(ask, mbYesNo|mbIconQuestion|mbDefButton2) != idYes {
		return
	}

	for _, id := range shortcutFolders {
		if dir, err := windows.KnownFolderPath(id, 0); err == nil {
			for _, name := range shortcutNames() {
				os.Remove(filepath.Join(dir, name))
			}
		}
	}
	registry.DeleteKey(registry.CURRENT_USER, uninstallKey)
	deleteProjectType(classesKey)
	dir := installDir()
	kept := uninstallFiles(dataDir(), dir, gallery) // запущенный exe Windows стереть не даст
	done := tr("inst.uninstallDone")
	if kept != "" {
		done += "\n\n" + tr("inst.uninstallPics", kept)
	}
	msgBox(done, mbOK|mbIconInfo)
	if !pathWithin(selfExe(), dir) {
		return
	}
	// галерею, выбранную внутри папки программы, rmdir /s задеть не должен: тогда только exe и пустую папку
	remove := `rmdir /s /q "` + dir + `"`
	if kept != "" && pathWithin(kept, dir) {
		remove = `del /q "` + selfExe() + `" & rmdir "` + dir + `"`
	}
	// сам себя exe удалить не может: просим cmd подождать пару секунд и стереть папку
	cmd := exec.Command("cmd.exe")
	cmd.Dir = os.TempDir()
	cmd.SysProcAttr = &syscall.SysProcAttr{
		HideWindow:    true,
		CreationFlags: createNoWindow,
		CmdLine:       `cmd.exe /d /c ping 127.0.0.1 -n 3 >nul & ` + remove,
	}
	cmd.Start()
}
