package main

import (
	"bytes"
	"os"
	"path/filepath"
	"testing"
)

func TestBoardGive(t *testing.T) {
	dir := t.TempDir()
	give := func(name, data string) string {
		t.Helper()
		f, err := boardGive(dir, name, bytes.NewReader([]byte(data)))
		if err != nil {
			t.Fatal(err)
		}
		if got, _ := os.ReadFile(f.Path); string(got) != data {
			t.Fatalf("%s: записано %q", f.Path, got)
		}
		return filepath.Base(f.Path)
	}
	if a, b := give("Афиша 1a2b3c.PNG", "one"), give("Афиша 1a2b3c.png", "one"); a != "Афиша 1a2b3c.png" || b != a {
		t.Errorf("та же картинка: %q, %q", a, b)
	}
	if c := give("Афиша 1a2b3c.png", "two"); c != "Афиша 1a2b3c (2).png" {
		t.Errorf("другая с тем же именем: %q", c)
	}
	if d := give(`..\..\x.jpg`, "x"); d != "x.jpg" {
		t.Errorf("путь в имени: %q", d)
	}
	if _, err := boardGive(dir, "x.exe", bytes.NewReader(nil)); err == nil {
		t.Error("exe принят")
	}
}
