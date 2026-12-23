package main

// Доска «Пример» для первого знакомства (web/js/boardexample.js). Картинки лежат в web/example; доске нужны
// файлы в board-src, как у всех добавленных. Сама доска на диск не пишется.

import "bytes"

// порядок важен: страница раскладывает картинки по этим местам
var boardExamplePics = []string{"car", "sail", "man", "girl", "forest", "reef", "lighthouse"}

func boardExample() ([]boardPic, error) {
	var out []boardPic
	for _, name := range boardExamplePics {
		data, err := webFS.ReadFile("web/example/" + name + ".jpg")
		if err != nil {
			return nil, err
		}
		p, err := boardStore(bytes.NewReader(data), ".jpg")
		if err != nil {
			return nil, err
		}
		pic, err := boardInfo(p)
		if err != nil {
			return nil, err
		}
		out = append(out, pic)
	}
	return out, nil
}
