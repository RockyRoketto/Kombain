package main

import "testing"

// Место раздела в презентации переживает чистку доски, а у других предметов не остаётся.
func TestBoardSlideOrder(t *testing.T) {
	for _, c := range []struct {
		kind      string
		ord, want int
	}{{"sec", 3, 3}, {"sec", -1, 0}, {"note", 3, 0}} {
		if got := boardItemTrim(boardItem{Kind: c.kind, Ord: c.ord}).Ord; got != c.want {
			t.Errorf("%s %d: %d, надо %d", c.kind, c.ord, got, c.want)
		}
	}
}
