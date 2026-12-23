package main

// Буфер доски: скопированные предметы вместе с картинками. Живёт в программе, а не на странице и не в файле доски,
// поэтому первую доску можно закрыть, удалить или перезагрузить страницу. Картинки лежат в board-src оригиналами.
// В буфер Windows заодно кладётся обычная картинка или текст для других программ. Чьё содержимое свежее, решает номер
// буфера Windows: он меняется при каждом копировании где угодно.

import (
	"bytes"
	"encoding/base64"
	"image"
	"image/png"
	"os"
	"slices"
	"strings"
	"sync"
)

const boardClipMaxPx = 50_000_000 // крупнее в буфер Windows уходит уменьшенной; на доску вставляется всегда оригинал

var boardClip struct {
	sync.Mutex
	items boardItems
	n     int    // номер копирования: картинка от прошлого не должна лечь поверх нового
	seq   uint32 // номер буфера Windows, при котором наши предметы ещё свежие
}

func boardOwnPic(it boardItem) (string, error) {
	if !boardStored(it.Path) {
		return "", errBoardBad
	}
	boardTouch(it.Path)
	return it.Path, nil
}

// boardClipSet запоминает предметы; n потом нужен boardClipPic, lost — сколько предметов не прочиталось
func boardClipSet(items boardItems) (n, lost int) {
	d := boardDoc{Items: slices.Clone(items)}
	lost = boardClean(&d, boardOwnPic)
	if len(d.Items) == 0 {
		return 0, lost
	}
	boardClip.Lock()
	defer boardClip.Unlock()
	boardClip.n++
	boardClip.items, boardClip.seq = d.Items, clipSeq()
	return boardClip.n, lost
}

// boardClipGet: что вставить. own — последним копировали на доске, а не в другой программе.
func boardClipGet() (items boardItems, lost int, own bool) {
	boardClip.Lock()
	defer boardClip.Unlock()
	if len(boardClip.items) == 0 || boardClip.seq != clipSeq() {
		return nil, 0, false
	}
	d := boardDoc{Items: slices.Clone(boardClip.items)}
	lost = boardClean(&d, boardOwnPic)
	return d.Items, lost, true
}

// boardClipPic кладёт в буфер Windows картинку или текст. shot — PNG со страницы, когда предметов несколько;
// одну картинку берём из оригинала. Если за это время скопировали что-то ещё, чужое не затирает.
func boardClipPic(n int, shot []byte) error {
	boardClip.Lock()
	items := boardClip.items
	fresh := func() bool { return boardClip.n == n && boardClip.seq == clipSeq() }
	ok := fresh()
	boardClip.Unlock()
	if !ok {
		return nil
	}
	put, err := boardClipData(items, shot)
	if err != nil {
		return err
	}
	boardClip.Lock()
	defer boardClip.Unlock()
	if !fresh() {
		return nil
	}
	err = put()
	boardClip.seq = clipSeq()
	return err
}

func boardClipData(items boardItems, shot []byte) (put func() error, err error) {
	var text []string // тексты, стикеры и названия разделов
	pics := false
	for _, it := range items {
		if it.Kind == "img" {
			pics = true
		} else if strings.TrimSpace(it.Text) != "" {
			text = append(text, it.Text)
		}
	}
	if !pics {
		if len(text) == 0 { // пустой стикер: другим программам отдать нечего
			return func() error { return nil }, nil
		}
		return func() error { return copyText(strings.ReplaceAll(strings.Join(text, "\n\n"), "\n", "\r\n")) }, nil
	}
	if len(shot) > 0 {
		c, err := png.DecodeConfig(bytes.NewReader(shot))
		if err != nil || c.Width*c.Height > boardClipMaxPx {
			return nil, errBoardBad
		}
	} else if len(items) != 1 {
		return nil, errBoardBad
	} else {
		it := items[0]
		p := it.Path
		if it.PW*it.PH > boardClipMaxPx {
			if p, err = boardCopy(p, boardSizes[0]); err != nil {
				return nil, err
			}
		}
		if shot, err = os.ReadFile(p); err != nil {
			return nil, err
		}
	}
	img, err := decodeOriented(shot)
	if err != nil {
		return nil, err
	}
	if !bytes.HasPrefix(shot, []byte("\x89PNG")) {
		if shot, err = boardPNG(img); err != nil {
			return nil, err
		}
	}
	dib := genDIB(img)
	return func() error { return copyImage(shot, dib) }, nil
}

func boardPNG(img image.Image) ([]byte, error) {
	var b bytes.Buffer
	err := (&png.Encoder{CompressionLevel: png.BestSpeed}).Encode(&b, img)
	return b.Bytes(), err
}

func boardClipRoutes(post func(string, func(func(any) bool) any), fail func(string) any) {
	post("board-copy", func(dec func(any) bool) any {
		var b struct {
			Items boardItems `json:"items"`
		}
		if !dec(&b) {
			return fail(tr("err.badRequest"))
		}
		n, lost := boardClipSet(b.Items)
		if n == 0 {
			return fail(tr("err.badRequest"))
		}
		return map[string]any{"n": n, "lost": lost}
	})

	post("board-copy-pic", func(dec func(any) bool) any {
		var b struct {
			N   int    `json:"n"`
			PNG string `json:"png"`
		}
		if !dec(&b) {
			return fail(tr("err.badRequest"))
		}
		shot, _ := base64.StdEncoding.DecodeString(b.PNG)
		if err := boardClipPic(b.N, shot); err != nil {
			return fail(boardErr(err, tr("board.clip")))
		}
		return map[string]any{"ok": true}
	})

	post("board-paste", func(func(any) bool) any {
		items, lost, own := boardClipGet()
		if !own {
			return map[string]any{}
		}
		return map[string]any{"items": items, "lost": lost}
	})
}
