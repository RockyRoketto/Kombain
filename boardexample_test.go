package main

import (
	"io/fs"
	"testing"
)

// картинки «Примера» все на месте, читаются и не раздувают exe
func TestBoardExample(t *testing.T) {
	t.Setenv("LOCALAPPDATA", t.TempDir())
	t.Setenv("XDG_CACHE_HOME", t.TempDir())
	pics, err := boardExample()
	if err != nil {
		t.Fatal(err)
	}
	if len(pics) != len(boardExamplePics) {
		t.Fatalf("картинок %d", len(pics))
	}
	for _, p := range pics {
		if !boardStored(p.Path) || p.W < 1 || p.H < 1 {
			t.Errorf("не та картинка: %+v", p)
		}
	}
	list, err := fs.ReadDir(webFS, "web/example")
	if err != nil {
		t.Fatal(err)
	}
	var size int64
	for _, e := range list {
		st, _ := e.Info()
		size += st.Size()
	}
	if len(list) != len(boardExamplePics) || size > 1<<20 {
		t.Errorf("в web/example %d файлов, %d байт", len(list), size)
	}
}
