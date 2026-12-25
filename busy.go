package main

// «Программа занята»: идёт работа, которую нельзя молча оборвать обновлением или закрытием окна.

// work отмечает одну задачу вне пачки (увеличить, убрать фон, пакет картинок): defer s.work()()
func (s *Server) work() func() {
	s.jobs.Add(1)
	return func() { s.jobs.Add(-1) }
}

// busy берёт замки по одному: s.mu не держится, пока берутся чужие. aiWork не трогаем — он занят подолгу.
func (s *Server) busy() bool {
	s.mu.Lock()
	b := s.running || s.dl.Active // конвертация, баннеры, PDF; скачивание ffmpeg
	s.mu.Unlock()
	if b || s.jobs.Load() > 0 || whisperState().Active || sepState().Active || aiInstaller.state().Active {
		return true
	}
	q := genLive.Load()
	return q != nil && q.busy()
}
