package httpapi

import (
	"encoding/json"
	"log/slog"
	"net/http"
	"time"
)

type handler struct {
	logger *slog.Logger
}

func NewHandler(logger *slog.Logger) http.Handler {
	return &handler{logger: logger}
}

func (h *handler) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	started := time.Now()
	defer func() {
		h.logger.Info("request", "method", r.Method, "path", r.URL.Path, "duration", time.Since(started))
	}()

	switch r.URL.Path {
	case "/api/message":
		if !allowGET(w, r) {
			return
		}
		writeJSON(w, http.StatusOK, map[string]string{
			"service": "backend-service",
			"message": "Hello through Higress",
		})
	case "/healthz", "/readyz":
		if !allowGET(w, r) {
			return
		}
		writeJSON(w, http.StatusOK, map[string]string{"status": "ok"})
	default:
		writeJSON(w, http.StatusNotFound, map[string]string{"error": "not found"})
	}
}

func allowGET(w http.ResponseWriter, r *http.Request) bool {
	if r.Method == http.MethodGet {
		return true
	}
	w.Header().Set("Allow", http.MethodGet)
	writeJSON(w, http.StatusMethodNotAllowed, map[string]string{"error": "method not allowed"})
	return false
}

func writeJSON(w http.ResponseWriter, status int, value any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(value)
}
