package main

import (
	"strings"
	"testing"
)

// значения слов попадают в указания только для своих запросов (ошибка: «щит с замком» рисовался баскетбольным щитом)
func TestLLMWordNotes(t *testing.T) {
	for _, c := range []struct{ req, want, not string }{
		{"щит с замком", "", "backboard"},
		{"лёгкий щит", "", "backboard"},
		{"баскетбольный щит", "backboard", "billiard"},
		{"футбольный мяч и баскетбольный щит", "backboard", ""},
		{"треугольник", "", "billiard"},
		{"кий, шары и треугольник", "billiard", "backboard"},
		{"футбольная композиция", "SOCCER", ""},
		{"белые кроссовки", "sneakers", "SOCCER"},
		{"кроссворд", "", "sneakers"},
		{"рыжий лисёнок", "fox cub", "mascot"},
		{"лисенок-талисман", "mascot", ""},
		{"лисички в корзине", "", "fox cub"},
		{"талисман на удачу", "", "mascot"},
	} {
		got := llmWordNotes(c.req, true)
		if c.want != "" && !strings.Contains(got, c.want) {
			t.Errorf("%q: нет %q: %q", c.req, c.want, got)
		}
		if c.not != "" && strings.Contains(got, c.not) {
			t.Errorf("%q: лишнее %q: %q", c.req, c.not, got)
		}
	}
	// спортивные значения нужны только стилям «один предмет»
	if got := llmWordNotes("баскетбольный щит", false); got != "" {
		t.Errorf("обычный стиль: %q", got)
	}
	// общие указания «одного предмета» без спортивных слов и правил группы
	for _, w := range []string{"backboard", "whistle", `"Props:"`} {
		if strings.Contains(llmSystemObject, w) {
			t.Errorf("в llmSystemObject осталось %q", w)
		}
	}
}
