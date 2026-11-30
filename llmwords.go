package main

// Подсказки помощнику про слова, которые Gemma 4B понимает неверно. Дописываются к указаниям только тогда, когда
// такое слово есть в запросе: значение «щит = баскетбольный щит», стоявшее в указаниях всегда, она применяла и без
// спорта («щит с замком» рисовался кольцом с сеткой, замер 2026-11-30).

import (
	"regexp"
	"strings"
)

var (
	reWordShield   = regexp.MustCompile(`(?i)(?:^|[^\p{L}])щит`)
	reWordSneakers = regexp.MustCompile(`(?i)(?:^|[^\p{L}])(?:кроссов|бутс)`)
	// «лисёнок» изредка выходил белкой. «Лисички» сюда не входят: это и грибы
	reWordFoxCub = regexp.MustCompile(`(?i)(?:^|[^\p{L}])(?:лис[её]н|лисят)`)
	// «лисёнок-талисман» читался как зверь с амулетом
	reWordMascot = regexp.MustCompile(`(?i)\p{L}[-‑–]талисман`)
)

// llmWordNotes: дополнительные правила указаний под слова запроса; пустая строка, если таких слов нет.
// object: стиль «один предмет», только в нём нужны значения спортивных слов (вид спорта ищет sportMatches).
func llmWordNotes(request string, object bool) string {
	var notes []string
	if object {
		sports := map[string]bool{}
		for _, k := range sportMatches(request) {
			sports[k.keys[0]] = true
		}
		if sports["баскет"] && reWordShield.MatchString(request) {
			notes = append(notes, `Sport words: "баскетбольный щит" is a basketball backboard: a flat rectangular white board with an orange hoop and a white net. Call it "basketball backboard".`)
		}
		if sports["бильярд"] {
			notes = append(notes, `Sport words: in billiards "треугольник" is the hollow triangular plastic ball rack frame (never a solid triangle), drawn as an empty flat equilateral triangle frame with the balls next to it, not inside a bowl; "шары" are billiard balls, "кий" a cue.`)
		}
		if sports["футбол"] {
			notes = append(notes, `Sport words: "футбол", "football", "бутса" always mean SOCCER (a black and white soccer ball, soccer cleats with studs), never an American football or a hiking boot; rugby or American football only when the request says so.`)
		}
		if reWordSneakers.MatchString(request) {
			notes = append(notes, `Sport words: "кроссовки" are smooth-soled sneakers (basketball or running), never studded soccer cleats; studded cleats only for "бутсы".`)
		}
	}
	if reWordFoxCub.MatchString(request) {
		notes = append(notes, `"лисёнок" is a fox cub: a young fox with pointed ears and a bushy tail. Call it "fox cub".`)
	}
	if reWordMascot.MatchString(request) {
		notes = append(notes, `A word ending in "-талисман" means a cute mascot character. Describe only the character: its body, colors and smile. Unless the request gives another action, it stands and waves one paw or hand.`)
	}
	if len(notes) == 0 {
		return ""
	}
	return "\n- " + strings.Join(notes, "\n- ")
}
