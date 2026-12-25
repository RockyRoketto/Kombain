package main

import "testing"

// путь с запятой без пробелов Проводник делит на части, если он не в кавычках
func TestExplorerCmd(t *testing.T) {
	if got := explorerCmd(`D:\a,b`).SysProcAttr.CmdLine; got != `explorer "D:\a,b"` {
		t.Error(got)
	}
}
