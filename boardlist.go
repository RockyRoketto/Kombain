package main

// «Доска»: папка досок, список последних, запись на случай сбоя и ручки страницы. Сам файл доски — boardfile.go.

import (
	"encoding/base64"
	"encoding/json"
	"errors"
	"net/http"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"time"
)

const (
	boardMaxRecent = 60
	boardStatWait  = 1500 * time.Millisecond // недоступная сетевая папка не должна держать список
)

// boardKeep: открытая доска, какой её видит страница. Пишется после каждой правки, файл доски — реже.
type boardKeep struct {
	Path  string   `json:"path"`
	Name  string   `json:"name"`
	Rev   string   `json:"rev"`
	Dirty bool     `json:"dirty"`
	Doc   boardDoc `json:"doc"`
}

type boardRecent struct {
	Path string    `json:"path"`
	At   time.Time `json:"at"`            // когда открывали или сохраняли
	Pin  bool      `json:"pin,omitempty"` // закреплена: стоит в начале списка
}

type boardTile struct {
	Path string `json:"path"`
	Name string `json:"name"`
	Mod  int64  `json:"mod"` // когда изменён файл, мс
	Pin  bool   `json:"pin,omitempty"`
	Hard bool   `json:"hard,omitempty"` // на этом диске нет корзины: удаление насовсем
	at   time.Time
}

func boardKeepPath() string   { return filepath.Join(dataDir(), "board-now.json") }
func boardRecentPath() string { return filepath.Join(dataDir(), "boards.json") }

var boardListMu sync.Mutex // boards.json и board-now.json

func boardKeepRead() (boardKeep, error) {
	var k boardKeep
	b, err := os.ReadFile(boardKeepPath())
	if err == nil {
		err = json.Unmarshal(b, &k)
	}
	return k, err
}

func boardRecents() []boardRecent {
	var l []boardRecent
	if b, err := os.ReadFile(boardRecentPath()); err == nil {
		json.Unmarshal(b, &l)
	}
	return l
}

// boardUsed ставит доску первой в списке последних; from — прежний путь после переименования
func boardUsed(path, from string) {
	boardListMu.Lock()
	defer boardListMu.Unlock()
	pin := false
	l := slices.DeleteFunc(boardRecents(), func(r boardRecent) bool {
		same := strings.EqualFold(r.Path, path) || strings.EqualFold(r.Path, from)
		pin = pin || same && r.Pin
		return same
	})
	boardRecentsWrite(slices.Insert(l, 0, boardRecent{path, time.Now(), pin}))
}

// boardRecentsWrite: лишние давние доски отбрасываются, закреплённые остаются. Зовут под boardListMu
func boardRecentsWrite(l []boardRecent) error {
	n := 0
	l = slices.DeleteFunc(l, func(r boardRecent) bool { n++; return n > boardMaxRecent && !r.Pin })
	b, _ := json.Marshal(l)
	return writeFileAtomic(boardRecentPath(), b)
}

// boardPin закрепляет доску в начале списка или открепляет
func boardPin(path string, on bool) error {
	if !isBoardFile(path) {
		return errBoardBad
	}
	boardListMu.Lock()
	defer boardListMu.Unlock()
	l := boardRecents()
	i := slices.IndexFunc(l, func(r boardRecent) bool { return strings.EqualFold(r.Path, path) })
	if i < 0 { // лежит в папке досок, но здесь её ещё не открывали
		l, i = append(l, boardRecent{Path: path}), len(l)
	}
	l[i].Pin = on
	return boardRecentsWrite(l)
}

var boardTrash = moveToTrash // тест не сорит в настоящую корзину

// boardDelete убирает файл доски в корзину и из списка. Файла уже нет — только из списка
func boardDelete(path string) error {
	if !isBoardFile(path) {
		return errBoardBad
	}
	boardZipMu.Lock()
	defer boardZipMu.Unlock()
	if st, err := os.Stat(path); err == nil {
		if !st.Mode().IsRegular() {
			return errBoardBad
		}
		if err := boardTrash([]string{path}); err != nil {
			return err
		}
	} else if !os.IsNotExist(err) {
		return err
	}
	boardListMu.Lock()
	defer boardListMu.Unlock()
	boardRecentsWrite(slices.DeleteFunc(boardRecents(), func(r boardRecent) bool { return strings.EqualFold(r.Path, path) }))
	return nil
}

// boardTiles: последние доски и всё, что лежит в папке досок; закреплённые первыми, дальше свежие. Удалённые и недоступные пропускаются.
func boardTiles(dir string) []boardTile {
	at := map[string]boardRecent{} // ключ в нижнем регистре: Windows имена не различает
	boardListMu.Lock()
	for _, r := range boardRecents() {
		at[strings.ToLower(r.Path)] = r
	}
	boardListMu.Unlock()
	entries, _ := os.ReadDir(dir)
	for _, e := range entries {
		p := filepath.Join(dir, e.Name())
		if _, ok := at[strings.ToLower(p)]; !ok && !e.IsDir() && isBoardFile(p) {
			at[strings.ToLower(p)] = boardRecent{Path: p}
		}
	}
	ch := make(chan boardTile, len(at)) // с запасом: опоздавшие допишут и закончатся сами
	for _, r := range at {
		go func() {
			t := boardTile{Path: r.Path, Name: boardName(r.Path), Pin: r.Pin, at: r.At}
			if st, err := os.Stat(r.Path); err == nil && st.Mode().IsRegular() && isBoardFile(r.Path) {
				t.Mod, t.Hard = st.ModTime().UnixMilli(), !hasTrash(r.Path)
				if st.ModTime().After(t.at) {
					t.at = st.ModTime()
				}
			}
			ch <- t
		}()
	}
	out, late := []boardTile{}, time.After(boardStatWait)
wait:
	for range at {
		select {
		case t := <-ch:
			if t.Mod != 0 {
				out = append(out, t)
			}
		case <-late:
			break wait
		}
	}
	slices.SortFunc(out, func(a, b boardTile) int {
		if a.Pin != b.Pin {
			if a.Pin {
				return -1
			}
			return 1
		}
		return b.at.Compare(a.at)
	})
	return out[:min(len(out), boardMaxRecent)]
}

func (s *Server) boardFolder() string {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.settings.BoardDir != "" {
		return s.settings.BoardDir
	}
	return filepath.Join(documentsDir(), "Kombain", "Boards")
}

type boardSaveReq struct {
	Path  string   `json:"path"` // пусто — новая доска: имя свободное, папка досок
	Name  string   `json:"name"`
	Rev   string   `json:"rev"` // какой файл открывали
	As    bool     `json:"as"`  // «Сохранить как»: спросить, куда
	From  string   `json:"-"`   // прежний файл доски, когда Path уже новый
	Thumb string   `json:"thumb"`
	Doc   boardDoc `json:"doc"`
}

type boardSaved struct {
	Path  string `json:"path"`
	Name  string `json:"name"`
	Rev   string `json:"rev"`
	Bytes int64  `json:"bytes"`
	Fork  bool   `json:"fork,omitempty"` // файл успел поменять кто-то другой: сохранили рядом под новым именем
}

// boardSave пишет доску в r.Path. Файл, который с прошлого раза изменила другая программа или коллега, не затирает.
func boardSave(r boardSaveReq, dir string) (boardSaved, error) {
	var out boardSaved
	path := r.Path
	if r.From == "" {
		r.From = r.Path
	}
	boardZipMu.Lock()
	defer boardZipMu.Unlock()
	if path == "" {
		if err := os.MkdirAll(dir, 0o755); err != nil {
			return out, err
		}
		path = boardFree(dir, boardFileName(r.Name))
	} else if !r.As {
		if !isBoardFile(path) {
			return out, errBoardBad
		}
		if _, err := os.Stat(path); err == nil {
			rev, err := boardRev(path)
			if pe := (*os.PathError)(nil); errors.As(err, &pe) { // файл занят или диск отвалился: попробуем позже
				return out, err
			}
			if err != nil || rev != r.Rev {
				path, out.Fork = boardFree(filepath.Dir(path), boardName(path)), true
			}
		} else if !os.IsNotExist(err) {
			return out, err
		}
	}
	thumb, _ := base64.StdEncoding.DecodeString(r.Thumb)
	rev, err := writeBoard(path, r.Doc, thumb, r.From)
	if err != nil {
		return out, err
	}
	out.Path, out.Name, out.Rev, out.Bytes = path, boardName(path), rev, fileSize(path)
	return out, nil
}

// boardRename меняет имя файла, папка прежняя
func boardRename(path, name string) (string, error) {
	if !isBoardFile(path) {
		return "", errBoardBad
	}
	to := filepath.Join(filepath.Dir(path), boardFileName(name)+boardExt)
	if to == path {
		return path, nil
	}
	boardZipMu.Lock()
	defer boardZipMu.Unlock()
	if !strings.EqualFold(to, path) {
		if _, err := os.Lstat(to); err == nil {
			return "", errT("board.exists", filepath.Base(to))
		}
	}
	return to, os.Rename(path, to)
}

// boardRestore: доска, записанная на случай сбоя; картинки, которых нет в кэше, берутся из её файла
func boardRestore() (k boardKeep, lost int, ok bool) {
	boardListMu.Lock()
	k, err := boardKeepRead()
	boardListMu.Unlock()
	if err != nil {
		return k, 0, false
	}
	if k.Path != "" && slices.ContainsFunc(k.Doc.Items, func(it boardItem) bool { return it.Kind == "img" && !fileExists(it.Path) }) {
		boardZipMu.Lock()
		readBoard(k.Path)
		boardZipMu.Unlock()
	}
	lost = boardClean(&k.Doc, boardOwnPic)
	return k, lost, true
}

func (s *Server) boardFileRoutes(mux *http.ServeMux) {
	post := func(name string, h func(dec func(any) bool) any) {
		mux.HandleFunc("/api/"+name, s.api(func(w http.ResponseWriter, r *http.Request) {
			writeJSON(w, h(func(v any) bool {
				return json.NewDecoder(http.MaxBytesReader(w, r.Body, 32<<20)).Decode(v) == nil
			}))
		}))
	}
	fail := func(text string) any { return map[string]any{"error": text} }
	none := map[string]any{}
	boardClipRoutes(post, fail)

	post("board-list", func(func(any) bool) any {
		dir := s.boardFolder()
		return map[string]any{"dir": dir, "list": boardTiles(dir)}
	})

	// папка досок: спросить новую. Уже сохранённые доски остаются, где были, и в списке не пропадают
	post("board-dir", func(func(any) bool) any {
		dir, err := pickFolder()
		if err != nil {
			return fail(err.Error())
		}
		if dir == "" {
			return none
		}
		s.mu.Lock()
		s.settings.BoardDir = dir
		err = saveSettings(s.settings)
		s.mu.Unlock()
		if err != nil {
			return fail(err.Error())
		}
		return map[string]any{"dir": dir}
	})

	post("board-pick", func(func(any) bool) any {
		p, err := pickBoardOpen()
		if err != nil {
			return fail(err.Error())
		}
		return map[string]any{"path": p}
	})

	post("board-open", func(dec func(any) bool) any {
		var body struct {
			Path string `json:"path"`
		}
		if !dec(&body) {
			return fail(tr("err.badRequest"))
		}
		boardZipMu.Lock()
		d, lost, err := readBoard(body.Path)
		boardZipMu.Unlock()
		if err != nil {
			return fail(boardErr(err, body.Path))
		}
		boardUsed(body.Path, "")
		return map[string]any{"path": body.Path, "name": boardName(body.Path), "rev": d.Rev, "bytes": fileSize(body.Path), "doc": d, "lost": lost}
	})

	post("board-save", func(dec func(any) bool) any {
		var r boardSaveReq
		if !dec(&r) {
			return fail(tr("err.badRequest"))
		}
		if r.As {
			p, err := pickBoardSave(boardFileName(r.Name) + boardExt)
			if err != nil {
				return fail(err.Error())
			}
			if p == "" {
				return none
			}
			if !isBoardFile(p) { // расширение дописали мы: про такой файл диалог не спрашивал
				p = boardFree(filepath.Dir(p), filepath.Base(p))
			}
			r.From, r.Path = r.Path, p
		}
		res, err := boardSave(r, s.boardFolder())
		if err != nil {
			name := r.Path
			if name == "" {
				name = r.Name
			}
			return fail(boardErr(err, name))
		}
		boardUsed(res.Path, "")
		return res
	})

	post("board-rename", func(dec func(any) bool) any {
		var body struct {
			Path string `json:"path"`
			Name string `json:"name"`
		}
		if !dec(&body) {
			return fail(tr("err.badRequest"))
		}
		p, err := boardRename(body.Path, body.Name)
		if err != nil {
			return fail(boardErr(err, body.Path))
		}
		boardUsed(p, body.Path)
		return map[string]any{"path": p, "name": boardName(p)}
	})

	post("board-pin", func(dec func(any) bool) any {
		var body struct {
			Path string `json:"path"`
			On   bool   `json:"on"`
		}
		if !dec(&body) {
			return fail(tr("err.badRequest"))
		}
		if err := boardPin(body.Path, body.On); err != nil {
			return fail(boardErr(err, body.Path))
		}
		return none
	})

	post("board-delete", func(dec func(any) bool) any {
		var body struct {
			Path string `json:"path"`
		}
		if !dec(&body) {
			return fail(tr("err.badRequest"))
		}
		if err := boardDelete(body.Path); err != nil {
			return fail(boardErr(err, body.Path))
		}
		return none
	})

	// запись на случай сбоя и перезагрузки страницы; пустой запрос её убирает
	post("board-keep", func(dec func(any) bool) any {
		var k *boardKeep
		if !dec(&k) || k == nil {
			return fail(tr("err.badRequest"))
		}
		boardListMu.Lock()
		defer boardListMu.Unlock()
		if k.Name == "" {
			os.Remove(boardKeepPath())
			return none
		}
		b, _ := json.Marshal(k)
		if err := writeFileAtomic(boardKeepPath(), b); err != nil {
			return fail(err.Error())
		}
		return none
	})

	post("board-state", func(func(any) bool) any {
		k, lost, ok := boardRestore()
		if !ok {
			return none
		}
		return map[string]any{"path": k.Path, "name": k.Name, "rev": k.Rev, "dirty": k.Dirty, "bytes": fileSize(k.Path), "doc": k.Doc, "lost": lost, "crashed": lastCrashed}
	})

	post("board-example", func(func(any) bool) any {
		pics, err := boardExample()
		if err != nil {
			return fail(err.Error())
		}
		return map[string]any{"pics": pics}
	})

	mux.HandleFunc("/board-thumb", func(w http.ResponseWriter, r *http.Request) {
		q := r.URL.Query()
		if r.Host != s.host || q.Get("t") != s.token {
			http.Error(w, "forbidden", http.StatusForbidden)
			return
		}
		b, err := boardThumb(q.Get("p"))
		if err != nil {
			http.NotFound(w, r)
			return
		}
		w.Header().Set("Content-Type", "image/jpeg")
		w.Header().Set("X-Content-Type-Options", "nosniff")
		w.Header().Set("Cache-Control", "no-store")
		w.Write(b)
	})
}
