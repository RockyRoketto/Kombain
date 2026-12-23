//go:build !windows

package main

type fontInfo struct {
	names []string
	full  map[string]string
	cyr   []string
}

func systemFontInfo() fontInfo { return fontInfo{} }

func systemFonts() []string { return nil }

func textWidth(_ string, px float64, s string) float64 { return textWidthGuess(px, s) }
