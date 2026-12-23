package main

import (
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"sync"
	"testing"
	"time"
)

// TestBgFakeWorker — не проверка, а подставной обработчик: тестовый exe запускает себя же.
func TestBgFakeWorker(t *testing.T) {
	mode := os.Getenv("KB_BG_FAKE")
	if mode == "" {
		return
	}
	defer os.Exit(0)
	if mode == "hang" { // модель так и не загрузилась
		time.Sleep(time.Minute)
		return
	}
	enc := json.NewEncoder(os.Stdout)
	enc.Encode(bgResp{Ready: true})
	for sc := bufio.NewScanner(os.Stdin); sc.Scan(); {
		time.Sleep(5 * time.Millisecond)
		enc.Encode(bgResp{OK: true})
	}
}

func fakeBg(t *testing.T, mode string) *bgWorker {
	t.Helper()
	t.Setenv("LOCALAPPDATA", t.TempDir())
	old := bgCommand
	bgCommand = func(string) (*exec.Cmd, error) {
		cmd := exec.Command(os.Args[0], "-test.run=^TestBgFakeWorker$")
		cmd.Env = append(os.Environ(), "KB_BG_FAKE="+mode)
		return cmd, nil
	}
	b := &bgWorker{}
	t.Cleanup(func() {
		b.Stop()
		bgCommand = old
	})
	return b
}

// таймер простоя срабатывает почти сразу после каждой картинки: следующую он погасить не должен
func TestBgIdleDoesNotKillBusy(t *testing.T) {
	b := fakeBg(t, "ok")
	old := bgIdle
	bgIdle = time.Millisecond
	defer func() { bgIdle = old }()
	for i := 0; i < 30; i++ {
		if err := b.cut(context.Background(), "m", "in", "out"); err != nil {
			t.Fatalf("картинка %d: %v", i, err)
		}
		if i%3 == 0 {
			time.Sleep(time.Millisecond)
		}
	}
}

// Stop посреди работы (так делает aiGPU.take): ошибка допустима, паника и зависание — нет
func TestBgStopRace(t *testing.T) {
	b := fakeBg(t, "ok")
	stop := make(chan struct{})
	var wg sync.WaitGroup
	wg.Add(1)
	go func() {
		defer wg.Done()
		for i := 0; ; i++ {
			select {
			case <-stop:
				return
			case <-time.After(time.Duration(i%20) * time.Millisecond):
				b.Stop()
			}
		}
	}()
	for i := 0; i < 40; i++ {
		b.cut(context.Background(), "m", "in", "out")
	}
	close(stop)
	wg.Wait()
	if err := b.cut(context.Background(), "m", "in", "out"); err != nil {
		t.Fatal(err)
	}
}

func TestBgStartCancel(t *testing.T) {
	b := fakeBg(t, "hang")
	ctx, cancel := context.WithTimeout(context.Background(), 300*time.Millisecond)
	defer cancel()
	t0 := time.Now()
	err := b.cut(ctx, "m", "in", "out")
	if !errors.Is(err, context.DeadlineExceeded) || time.Since(t0) > 20*time.Second {
		t.Fatalf("%v за %v", err, time.Since(t0))
	}
	if b.Running() {
		t.Error("обработчик остался")
	}
}

func TestBgStartLimit(t *testing.T) {
	b := fakeBg(t, "hang")
	old := bgStartLimit
	bgStartLimit = 300 * time.Millisecond
	defer func() { bgStartLimit = old }()
	err := b.cut(context.Background(), "m", "in", "out")
	if err == nil || err.Error() != tr("bg.startSlow") {
		t.Fatal(err)
	}
	if b.Running() {
		t.Error("обработчик остался")
	}
}

func TestUnderAIWork(t *testing.T) {
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	err := underAIWork(ctx, func() error {
		t.Error("отменённый запрос начал работу")
		return nil
	})
	if !errors.Is(err, context.Canceled) {
		t.Error(err)
	}
	func() {
		defer func() { recover() }()
		underAIWork(context.Background(), func() error { panic(fmt.Sprint("сбой")) })
	}()
	if !aiWork.TryLock() {
		t.Fatal("замок остался после паники")
	}
	aiWork.Unlock()
}
