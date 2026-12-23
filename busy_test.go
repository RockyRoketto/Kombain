package main

import "testing"

func TestBusy(t *testing.T) {
	s := &Server{}
	if s.busy() {
		t.Fatal("idle server is busy")
	}
	check := func(what string, on, off func()) {
		on()
		if !s.busy() {
			t.Errorf("%s: not busy", what)
		}
		off()
		if s.busy() {
			t.Errorf("%s: still busy", what)
		}
	}
	check("batch", func() { s.running = true }, func() { s.running = false })
	check("ffmpeg download", func() { s.dl.Active = true }, func() { s.dl.Active = false })
	var done func()
	check("single job", func() { done = s.work() }, func() { done() })
	check("speech", func() { whisperMu.Lock(); whisperNow.Active = true; whisperMu.Unlock() },
		func() { whisperMu.Lock(); whisperNow.Active = false; whisperMu.Unlock() })
	check("model download", func() { aiInstaller.mu.Lock(); aiInstaller.st.Active = true; aiInstaller.mu.Unlock() },
		func() { aiInstaller.mu.Lock(); aiInstaller.st.Active = false; aiInstaller.mu.Unlock() })
	q := &genQueue{tasks: []*GenTask{{Status: "done"}}}
	old := genLive.Swap(q)
	defer genLive.Store(old)
	check("generator", func() { q.tasks[0].Status = "queued" }, func() { q.tasks[0].Status = "cancelled" })

	// обновление при занятости отказывает и ничего не качает
	s.appUpd = AppUpd{Supported: true, Update: true, url: "http://127.0.0.1:1/x"}
	defer s.work()()
	if err := s.updateApp(); err == nil || s.appUpd.Active {
		t.Errorf("update while busy: %v", err)
	}
}
