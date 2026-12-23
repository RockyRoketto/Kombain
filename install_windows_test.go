//go:build windows

package main

import (
	"os"
	"path/filepath"
	"testing"

	"golang.org/x/sys/windows/registry"
)

// Проверка идёт в своём разделе реестра: настоящая привязка файлов на компьютере не трогается
func TestProjectType(t *testing.T) {
	const root = `Software\Konvertor9000Test`
	defer registry.DeleteKey(registry.CURRENT_USER, root)
	defer deleteProjectType(root)
	exe := `C:\Программы\Konvertor.exe`
	if err := writeProjectType(root, exe); err != nil {
		t.Fatal(err)
	}
	read := func(path string) string {
		t.Helper()
		k, err := registry.OpenKey(registry.CURRENT_USER, root+`\`+path, registry.QUERY_VALUE)
		if err != nil {
			t.Fatalf("%s: %v", path, err)
		}
		defer k.Close()
		v, _, err := k.GetStringValue("")
		if err != nil {
			t.Fatalf("%s: %v", path, err)
		}
		return v
	}
	for _, ext := range []string{projectExt, projectOldExt} {
		if got := read(ext); got != projectProgID {
			t.Errorf("расширение %s ведёт на %q", ext, got)
		}
	}
	if got, want := read(projectProgID+`\DefaultIcon`), `"`+exe+`",0`; got != want {
		t.Errorf("иконка %q, ждали %q", got, want)
	}
	if got, want := read(projectProgID+`\shell\open\command`), `"`+exe+`" "%1"`; got != want {
		t.Errorf("команда %q, ждали %q", got, want)
	}
	if got := read(boardExt); got != boardProgID {
		t.Errorf("расширение %s ведёт на %q", boardExt, got)
	}
	if got, want := read(boardProgID+`\shell\open\command`), `"`+exe+`" "%1"`; got != want {
		t.Errorf("команда доски %q, ждали %q", got, want)
	}
	deleteProjectType(root)
	if k, err := registry.OpenKey(registry.CURRENT_USER, root+`\`+projectProgID, registry.QUERY_VALUE); err == nil {
		k.Close()
		t.Error("тип файла остался после удаления")
	}
}

func TestSwapExe(t *testing.T) {
	dir := t.TempDir()
	self, fresh := filepath.Join(dir, "app.exe"), filepath.Join(dir, "download.exe")
	read := func(p string) string { b, _ := os.ReadFile(p); return string(b) }
	reset := func() {
		os.WriteFile(self, []byte("old"), 0o755)
		os.WriteFile(fresh, []byte("new"), 0o755)
	}
	// ни одна неудача не должна оставить без программы и с мусором .new
	broken := func(name string) {
		if read(self) != "old" || fileExists(self+".new") {
			t.Errorf("%s: exe %q", name, read(self))
		}
	}
	reset()
	if swapExe(filepath.Join(dir, "нет.exe"), self) == nil {
		t.Error("нет нового файла, а ошибки нет")
	}
	broken("копирование")
	defer func() { exeRename = os.Rename }()
	for _, bad := range []string{self, self + ".new"} {
		reset()
		exeRename = func(from, to string) error {
			if from == bad {
				return os.ErrPermission
			}
			return os.Rename(from, to)
		}
		if swapExe(fresh, self) == nil {
			t.Error("переименование не удалось, а ошибки нет")
		}
		broken(filepath.Base(bad))
	}
	exeRename = os.Rename
	reset()
	if err := swapExe(fresh, self); err != nil {
		t.Fatal(err)
	}
	if read(self) != "new" || read(self+".old") != "old" || fileExists(self+".new") {
		t.Errorf("exe %q, old %q", read(self), read(self+".old"))
	}
	os.WriteFile(self+".new", []byte("огрызок"), 0o755)
	cleanUpdate(self)
	if fileExists(self+".new") || fileExists(self+".old") || read(self) != "new" {
		t.Error("остатки не убраны")
	}
}
