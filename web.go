package main

// Страница интерфейса собирается из web/ при запуске: разметка + стили + скрипты.
// Скрипты — обычные (не модули), общие переменные видны между файлами, поэтому порядок в webJS важен.

import (
	"embed"
	"encoding/json"
	"html"
	"regexp"
	"strings"
)

//go:embed web
var webFS embed.FS

//go:embed favicon.png
var faviconPNG []byte

var webJS = []string{
	"i18n.js", "core.js", "cursor.js", "pathline.js", "settings.js", "filelist.js", "drop.js", "start.js", "toasts.js",
	"sliders.js", "colorpick.js", "kinetic.js", "player.js", "preview.js", "trim.js", "playertab.js", "comps.js", "tracks.js", "trackops.js", "montage.js", "adjpanel.js", "compmake.js", "comppic.js", "comppanel.js", "textclip.js", "fontpick.js", "subedit.js", "subfx.js", "subemoji.js", "readable.js", "mtread.js", "ctxmenu.js", "vumeter.js", "soundfix.js", "viewport.js", "mvtrans.js", "trpanel.js", "clipfade.js", "clipfx.js", "clipattr.js", "rulers.js", "viewzoom.js", "shapes.js", "gradhandles.js", "chroma.js", "mvflat.js", "mvcomp.js", "mvcopy.js", "compsound.js", "keyframes.js", "duck.js", "silence.js", "textcut.js", "separate.js", "livephoto.js", "inspector.js", "setup.js", "updates.js", "sounds.js", "poll.js", "bannertab.js", "bgcut.js", "upscale.js", "bannermake.js", "bannerfx.js", "imgtool.js", "favicon.js", "qr.js", "qrpic.js", "pdfraster.js", "pdfpages.js", "pdf.js", "color.js", "colorset.js", "colorctr.js", "colormix.js", "colormesh.js", "gentab.js", "gengallery.js", "gencompare.js", "geninpaint.js", "cutedit.js", "genoutpaint.js", "genrefs.js", "genmodels.js", "board.js", "boarddraw.js", "boardsnap.js", "boardnote.js", "boardpic.js", "boardturn.js", "boardarrow.js", "boardink.js", "boardstamp.js", "boardgroup.js", "boardtools.js", "boardinput.js", "boardedit.js", "boardbar.js", "boardpanel.js", "boardtip.js", "boardfile.js", "boardexample.js", "boardlink.js", "boardexport.js", "boardshow.js", "newyear.js", "session.js", "tour.js", "boot.js", "anim.js",
}

// страница на каждом языке: разметка переведена заранее, чтобы при запуске не мигал другой язык
var pages = map[string]string{langRU: buildPage(langRU), langEN: buildPage(langEN)}

// метки перевода в разметке: data-i18n (содержимое, HTML), data-i18n-title, -ph (placeholder), -aria (aria-label)
var (
	i18nTagRe  = regexp.MustCompile(`<[a-zA-Z][^<>]*\bdata-i18n[^<>]*>`)
	i18nAttrRe = regexp.MustCompile(`\bdata-i18n(-title|-ph|-aria)?="([^"]+)"`)
)

// localize вставляет тексты словаря в размеченные теги. Неизвестный ключ — паника: её сразу покажет любой тест.
func localize(page string, dict map[string]string) string {
	return i18nTagRe.ReplaceAllStringFunc(page, func(tag string) string {
		attrs, content := "", ""
		for _, m := range i18nAttrRe.FindAllStringSubmatch(tag, -1) {
			text, ok := dict[m[2]]
			if !ok {
				panic("web/i18n.json: no key " + m[2])
			}
			switch m[1] {
			case "":
				content = text
			case "-title":
				attrs += ` title="` + html.EscapeString(text) + `"`
			case "-ph":
				attrs += ` placeholder="` + html.EscapeString(text) + `"`
			case "-aria":
				attrs += ` aria-label="` + html.EscapeString(text) + `"`
			}
		}
		return tag[:len(tag)-1] + attrs + ">" + content
	})
}

func pageDict() map[string]map[string]string {
	b, err := webFS.ReadFile("web/i18n.json")
	if err != nil {
		panic(err)
	}
	var dict map[string]map[string]string
	if err := json.Unmarshal(b, &dict); err != nil {
		panic(err)
	}
	return dict
}

func buildPage(lang string) string {
	read := func(name string) string {
		b, err := webFS.ReadFile("web/" + name)
		if err != nil {
			panic(err)
		}
		return string(b)
	}
	var js strings.Builder
	for _, f := range webJS {
		js.WriteString(read("js/" + f))
	}
	dict := pageDict()
	dictJSON, _ := json.Marshal(dict) // Marshal экранирует < и >, поэтому словарь не закроет тег script
	script := strings.NewReplacer("__I18N__", string(dictJSON), "__LANG__", lang).Replace(js.String())
	return strings.NewReplacer(
		"__LANG__", lang,
		"__CSS__\n", read("style.css"),
		"__JS__\n", script,
	).Replace(localize(read("index.html"), dict[lang]))
}
