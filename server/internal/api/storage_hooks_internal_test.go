package api

import "context"

// CheckStorage measures the disk and tells the admins, as the background loop does each minute.
func (s *Server) CheckStorage(ctx context.Context) {
	s.checkStorage(ctx)
}
