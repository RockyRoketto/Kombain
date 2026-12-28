package main

// Эффекты субтитров «Затухание по буквам» и «Из размытия». Рендер через ASS (libass), строки и места — как у subs_pop.go.
// Просмотр: web/js/subfx.js (subFxFadeTimes, subFxFadePaint, subFxBlurPaint), числа и формулы там те же.

import (
	"fmt"
	"strings"
	"unicode"
)

const (
	subsFadeBoth = 0.45 // проступание (и столько же угасание) занимает не больше этой доли реплики, если буквы гаснут в конце
	subsBlurMax  = 0.3  // \blur при силе 1, доля высоты строки. Размытие \blur N у libass — гауссово с сигмой 0,845·N (замерено)
	subsBlurCap  = 100  // больше libass не принимает
)

// subsFadeTimes: шаг между буквами и время одной буквы для n букв реплики длиной dur. Не успевает — буквы идут чаще.
func subsFadeTimes(fx SubFx, n int, dur float64) (step, one float64) {
	part := subsFxTypeEnd
	if fx.Out {
		part = subsFadeBoth
	}
	lim := part * dur
	one = min(fx.Dur, lim/2)
	if n > 1 {
		step = min(1/fx.Cps, (lim-one)/float64(n-1))
	}
	return
}

// subsFxFade: буквы мягко проступают одна за другой и, если Out, так же гаснут: последняя — ровно к концу реплики.
// Строка экрана — одно событие, у каждой буквы свои \t. Пробелы не считаются. Подложка стоит всю реплику.
func subsFxFade(c SubCue, text string, s Subs, w, h int, place string, esc *strings.Replacer) string {
	var sb strings.Builder
	ch, lines, lineTop, ev, ok := subsPopSetup(c, text, s, w, h, esc, &sb)
	if !ok {
		return subsPopPlain(c, text, place, esc)
	}
	size, dur := s.Size*float64(h), c.End-c.Start
	n := 0
	for _, k := range ch {
		n += len([]rune(strings.ReplaceAll(k.text, " ", "")))
	}
	step, one := subsFadeTimes(s.Fx, n, dur)
	base := ev.cs(0) * 10 // начало события в мс, как его округлит файл
	ms := func(v float64) int { return max(int((c.Start+v)*1000+0.5)-base, 0) }
	look := func(a string) string { // с подложкой у букв меняется только заливка
		if s.Back != "" {
			return `\1a&H` + a + `&`
		}
		return `\1a&H` + a + `&\3a&H` + a + `&`
	}
	i := 0
	for ln, l := range lines {
		cx := (ch[l[0]].x0 + ch[l[1]-1].x1) / 2
		var body strings.Builder
		for k := l[0]; k < l[1]; k++ {
			if k > l[0] {
				body.WriteString(" ")
			}
			for _, r := range ch[k].text {
				// знак, который ставится на предыдущую букву (ударение), и пробел внутри куска отдельно не считаются
				if r == ' ' || unicode.Is(unicode.M, r) {
					body.WriteString(string(r))
					if r != ' ' {
						i++
					}
					continue
				}
				t0 := float64(i) * step
				a, b := ms(t0), ms(t0+one)
				tags := look("FF") + fmt.Sprintf(`\t(%d,%d,%s)`, a, max(b, a+1), look("00"))
				if s.Fx.Out {
					t1 := dur - float64(n-1)*step - one + t0
					a, b = ms(t1), ms(t1+one)
					tags += fmt.Sprintf(`\t(%d,%d,%s)`, a, max(b, a+1), look("FF"))
				}
				body.WriteString("{" + tags + "}" + esc.Replace(string(r)))
				i++
			}
		}
		ev.put(0, dur, fmt.Sprintf(`\pos(%.1f,%.1f)`, cx, lineTop(ln)+size/2), body.String())
	}
	return sb.String()
}

// subsFxBlur: слово появляется размытым и за Dur наводится на резкость.
// \blur у текста с обводкой размывает только обводку, буква остаётся резкой. Поэтому слово — два события: чёрный силуэт слоем 0
// и заливка без обводки над ним. Силуэт — тень: под заливкой FF libass вырезает в ней букву, под почти прозрачной FE — нет.
// Непрозрачность силуэта растёт квадратично: иначе полупрозрачная буква поверх него выглядела бы грязной.
func subsFxBlur(c SubCue, text string, s Subs, w, h int, place string, esc *strings.Replacer) string {
	var sb strings.Builder
	ch, lines, lineTop, ev, ok := subsPopSetup(c, text, s, w, h, esc, &sb)
	if !ok {
		return subsPopPlain(c, text, place, esc)
	}
	size, dur := s.Size*float64(h), c.End-c.Start
	blur := min(subsBlurMax*size*s.Fx.Str, subsBlurCap)
	back := ev
	back.lay, ev.lay = 0, 1
	for n, l := range lines {
		y := lineTop(n) + size/2
		for k := l[0]; k < l[1]; k++ {
			txt := esc.Replace(ch[k].text)
			pos := fmt.Sprintf(`\pos(%.1f,%.1f)`, (ch[k].x0+ch[k].x1)/2, y)
			t0 := ch[k].t
			d := min(s.Fx.Dur, dur-t0)
			if ms := int(d*1000 + 0.5); ms > 0 {
				if s.Back == "" {
					back.put(t0, t0+d, pos+fmt.Sprintf(`\blur%.2f\1a&HFE&\3a&HFF&\4a&HFF&\shad0.01\t(0,%d,\blur0)\t(0,%d,2,\4a&H00&)`, blur, ms, ms), txt)
				}
				bord := ""
				if s.Back == "" {
					bord = `\bord0`
				}
				ev.put(t0, t0+d, pos+bord+fmt.Sprintf(`\blur%.2f\1a&HFF&\t(0,%d,\blur0\1a&H00&)`, blur, ms), txt)
			}
			ev.put(t0+d, dur, pos, txt)
		}
	}
	return sb.String()
}
