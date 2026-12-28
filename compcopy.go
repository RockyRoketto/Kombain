package main

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strings"
	"time"
)

// «Подготовить для просмотра»: композиция, сведённая в один файл тем же графом, что и ролик. Играет только в просмотре,
// ролик и снимок кадра всегда собираются из самих клипов. Лежит рядом с остальными копиями (proxy.go): общие очередь, предел места и чистка.
// Имя файла — отпечаток содержимого: правка внутри даёт другое имя, а отмена правки снова находит готовую копию.
// Звук композиции одним файлом (Sound) нужен инструментам, которые читают файл: паузы, речь, голос, разделение (web/js/compsound.js).
// VP9 с прозрачностью: WebView2 его играет, 1080p30 считается быстрее, чем идёт (замеры — в тесте TestCompCopy и заметках к нему).

const (
	compCopyVer  = 1    // сменился граф или кодек: старые копии не годятся
	compCopySide = 1920 // крупнее во вьюпорте не нужно
)

type compCopyReq struct {
	Do      string  `json:"do"`      // "make" — начать, "stop" — отменить, пусто — узнать, как дела
	Key     string  `json:"key"`     // копия, о которой страница уже знает
	Sound   bool    `json:"sound"`   // только звук, FLAC
	Project Project `json:"project"` // или содержимое композиции, как у снимка её кадра (mtProject)
}

type compCopyState struct {
	Key   string  `json:"key"`
	Ready bool    `json:"ready"`
	Busy  bool    `json:"busy"`
	Pct   float64 `json:"pct"`
	Error string  `json:"error,omitempty"`
	Path  string  `json:"path,omitempty"` // готовый звук: дальше страница передаёт его инструментам как обычный файл
}

var compCopyRe = regexp.MustCompile(`^[0-9a-f]{24}$`)

func compCopyKey(key string) bool { return compCopyRe.MatchString(key) }

// compCopyProject: что именно считать. Область цикла внутри композиции на неё не влияет, субтитров у неё нет.
// Номера композиций идут по порядку: у «Сделать отдельной» содержимое то же, номер другой.
func compCopyProject(p Project, sound bool) Project {
	p.In, p.Out, p.Subs = 0, 0, nil
	p.fit()
	num := map[int]int{}
	for i := range p.Comps {
		num[p.Comps[i].ID] = i + 1
		p.Comps[i].ID = i + 1
	}
	renum := func(tracks []Track) {
		for _, t := range tracks {
			for i := range t.Clips {
				if id := t.Clips[i].Comp; id != 0 {
					t.Clips[i].Comp = num[id]
				}
			}
		}
	}
	renum(p.Tracks)
	for _, d := range p.Comps {
		renum(d.Tracks)
	}
	p.glass = !sound // звуку лимитер нужен: выше полной шкалы FLAC срезал бы пики
	return p
}

// compCopyName: отпечаток содержимого вместе с датой и размером файлов
func compCopyName(p Project, sound bool) (string, error) {
	if sound {
		p = compSoundKey(p)
	}
	h := sha256.New()
	fmt.Fprintf(h, "comp|%d|%v\n", compCopyVer, sound)
	if err := json.NewEncoder(h).Encode(p); err != nil {
		return "", err
	}
	files := p.paths()
	lists := [][]Track{p.Tracks}
	for _, d := range p.Comps {
		lists = append(lists, d.Tracks)
	}
	for _, tracks := range lists {
		for _, t := range tracks {
			for _, c := range t.Clips {
				if c.hasLut() {
					files = append(files, c.Lut)
				}
			}
		}
	}
	for _, f := range files {
		if strings.EqualFold(filepath.Dir(f), textDir()) {
			continue // картинки текста и фигур названы по содержимому, а дату им меняет каждое открытие проекта
		}
		key, ok := fileKey(f)
		if !ok {
			return "", errT("mont.unreadable", filepath.Base(f))
		}
		fmt.Fprintln(h, key)
	}
	return hex.EncodeToString(h.Sum(nil)[:12]), nil
}

// compSoundKey: монтаж без всего, что меняет одну картинку. Покрасили клип внутри, а звук тот же, и распознанная речь остаётся в силе.
// Идёт только в отпечаток, рендер получает монтаж целиком.
func compSoundKey(p Project) Project {
	clean := func(tracks []Track) []Track {
		out := slices.Clone(tracks)
		for i := range out {
			out[i].Clips = slices.Clone(out[i].Clips)
			for j, c := range out[i].Clips {
				k := Clip{Path: c.Path, At: c.At, From: c.From, Len: c.Len, Speed: c.Speed, Reverse: c.Reverse, Part: c.Part, Comp: c.Comp, Adj: c.Adj,
					Vol: c.Vol, Denoise: c.Denoise, Level: c.Level, FadeIn: c.FadeIn, FadeOut: c.FadeOut, TrIn: c.TrIn, TrOut: c.TrOut}
				if strings.EqualFold(filepath.Dir(c.Path), textDir()) {
					k.Path = "text" // имя картинки текста зависит от самого текста
				}
				if c.Keys != nil && len(c.Keys.V) > 0 {
					k.Keys = &Keys{V: c.Keys.V}
				}
				out[i].Clips[j] = k
			}
		}
		return out
	}
	p.W, p.H, p.Tracks, p.Comps = 0, 0, clean(p.Tracks), slices.Clone(p.Comps)
	for i := range p.Comps {
		p.Comps[i].W, p.Comps[i].H, p.Comps[i].Tracks = 0, 0, clean(p.Comps[i].Tracks)
	}
	return p
}

func compCopy(ffm string, req compCopyReq) compCopyState {
	st := compCopyState{Key: req.Key}
	var p Project
	if len(req.Project.Tracks) > 0 {
		p = compCopyProject(req.Project, req.Sound)
		var err error
		if st.Key, err = compCopyName(p, req.Sound); err != nil {
			st.Key, st.Error = "", err.Error()
			return st
		}
	}
	if !compCopyKey(st.Key) {
		return compCopyState{Error: tr("err.badRequest")}
	}
	stem := filepath.Join(proxyDir(), st.Key)
	proxyMu.Lock()
	defer proxyMu.Unlock()
	j := proxyJobs[stem]
	if req.Do == "stop" {
		if j != nil {
			j.cancel()
			delete(proxyJobs, stem)
		}
		return st
	}
	if j != nil && j.failed && req.Do == "make" { // нажали ещё раз
		delete(proxyJobs, stem)
		j = nil
	}
	if j != nil {
		st.Busy, st.Pct = !j.failed, j.pct
		if j.failed {
			st.Error = j.why
		}
		return st
	}
	if out, found := proxyReady(stem); found {
		if req.Sound { // дату не трогаем: по ней узнают файл распознанный текст и замеры громкости
			st.Path = out
		} else {
			now := time.Now() // при нехватке места уйдёт последней
			os.Chtimes(out, now, now)
		}
		st.Ready = true
		return st
	}
	if req.Do != "make" {
		return st
	}
	if ffm == "" || len(p.Tracks) == 0 {
		st.Error = tr("snap.noFrame")
		return st
	}
	ctx, cancel := context.WithCancel(context.Background())
	j = &proxyJob{stem: stem, cancel: cancel, finished: make(chan struct{}), render: func(ctx context.Context, j *proxyJob, ffm string) error {
		return compCopyMake(ctx, j, ffm, p, req.Sound)
	}}
	proxyJobs[stem] = j
	go j.run(ctx, ffm)
	st.Busy = true
	return st
}

func compCopyMake(ctx context.Context, j *proxyJob, ffm string, p Project, sound bool) error {
	if err := os.MkdirAll(proxyDir(), 0o755); err != nil {
		return err
	}
	f, ext := formats["webm"], ".webm"
	if sound {
		f, ext = formats["wav"], ".flac"
	}
	si, err := timelineInfo(ctx, ffm, p, f)
	if err != nil {
		return err
	}
	tmp := fmt.Sprintf("%s%s.%d.tmp", j.stem, ext, time.Now().UnixNano())
	args, clean, err := spillGraph(compCopyArgs(si, tmp))
	if err != nil {
		return err
	}
	defer clean()
	if err = j.encode(ctx, ffm, args, 0, si.dur, si.dur); err == nil {
		err = os.Rename(tmp, j.stem+ext)
	}
	if err != nil {
		os.Remove(tmp)
		err = errors.New(friendlyErr(err.Error(), err))
	}
	return err
}

func compCopyArgs(si srcInfo, dst string) []string {
	tail := "format=yuva420p"
	if side := max(si.w, si.h); side > compCopySide || si.w%2 != 0 || si.h%2 != 0 {
		k := min(float64(compCopySide)/float64(side), 1)
		w, h := max(int(float64(si.w)*k/2+0.5)*2, 2), max(int(float64(si.h)*k/2+0.5)*2, 2)
		// под прозрачным лежит чёрное: масштаб без premultiply подмешал бы его к краям
		tail = fmt.Sprintf("format=yuva444p,premultiply=inplace=1,scale=%d:%d,unpremultiply=inplace=1,format=yuva420p", w, h)
	}
	args := append([]string{"-hide_banner", "-nostdin", "-loglevel", "error", "-progress", "pipe:1", "-nostats", "-y"}, si.inputs...)
	args = append(args, montGraphArgs(si, tail)...)
	if !si.video {
		return append(args, "-c:a", "flac", "-sample_fmt", "s16", "-f", "flac", dst)
	}
	matrix := "smpte170m" // без метки браузер угадывал бы матрицу по размеру копии
	if si.h >= hdLines {
		matrix = "bt709"
	}
	args = append(args, "-c:v", "libvpx-vp9", "-deadline", "realtime", "-cpu-used", "8", "-row-mt", "1", "-tile-columns", "2", "-threads", "8",
		"-b:v", "0", "-crf", "30", "-g", "15", "-auto-alt-ref", "0", "-colorspace", matrix, "-color_range", "tv")
	if si.audio {
		args = append(args, "-c:a", "libopus", "-b:a", "192k")
	}
	return append(args, "-f", "webm", dst)
}
