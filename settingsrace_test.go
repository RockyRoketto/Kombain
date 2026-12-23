package main

import (
	"net/http"
	"net/http/httptest"
	"sync"
	"testing"
)

// «Пропустить версию» и «Позже» не затирают друг друга и то, что пишут одновременно с ними
func TestSettingsSaveNoLostWrite(t *testing.T) {
	t.Setenv("LOCALAPPDATA", t.TempDir())
	s := &Server{host: "h", token: "t"}
	s.ffv.Latest, s.appUpd.Latest = "9.9", "9.9"
	mux := s.routes()
	for round := 0; round < 20; round++ {
		s.mu.Lock()
		s.settings = Settings{}
		s.mu.Unlock()
		var wg sync.WaitGroup
		for _, path := range []string{"/api/ffmpeg-skip", "/api/app-skip", "/api/setup-later"} {
			wg.Add(1)
			go func() {
				defer wg.Done()
				r := httptest.NewRequest(http.MethodPost, path, nil)
				r.Host = "h"
				r.Header.Set("X-Token", "t")
				mux.ServeHTTP(httptest.NewRecorder(), r)
			}()
		}
		wg.Wait()
		if st := loadSettings(); st.SkipFFmpeg != "9.9" || st.SkipApp != "9.9" || st.SetupDeclined != appVersion {
			t.Fatalf("круг %d: %+v", round, st)
		}
	}
}
