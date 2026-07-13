package httpapi_test

import (
	"encoding/json"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"testing"

	"example.com/local-higress/backend-service/internal/httpapi"
)

func newServer() http.Handler {
	return httpapi.NewHandler(slog.New(slog.NewTextHandler(io.Discard, nil)))
}

func TestMessage(t *testing.T) {
	req := httptest.NewRequest(http.MethodGet, "/api/message", nil)
	res := httptest.NewRecorder()
	newServer().ServeHTTP(res, req)

	if res.Code != http.StatusOK {
		t.Fatalf("status = %d, want %d", res.Code, http.StatusOK)
	}
	var body map[string]string
	if err := json.NewDecoder(res.Body).Decode(&body); err != nil {
		t.Fatal(err)
	}
	if body["service"] != "backend-service" || body["message"] != "Hello through Higress" {
		t.Fatalf("body = %#v", body)
	}
}

func TestHealthEndpoints(t *testing.T) {
	for _, path := range []string{"/healthz", "/readyz"} {
		t.Run(path, func(t *testing.T) {
			res := httptest.NewRecorder()
			newServer().ServeHTTP(res, httptest.NewRequest(http.MethodGet, path, nil))
			if res.Code != http.StatusOK || res.Body.String() != "{\"status\":\"ok\"}\n" {
				t.Fatalf("status/body = %d %q", res.Code, res.Body.String())
			}
		})
	}
}

func TestJSONNotFound(t *testing.T) {
	res := httptest.NewRecorder()
	newServer().ServeHTTP(res, httptest.NewRequest(http.MethodGet, "/missing", nil))
	if res.Code != http.StatusNotFound || res.Body.String() != "{\"error\":\"not found\"}\n" {
		t.Fatalf("status/body = %d %q", res.Code, res.Body.String())
	}
}

func TestJSONMethodNotAllowed(t *testing.T) {
	res := httptest.NewRecorder()
	newServer().ServeHTTP(res, httptest.NewRequest(http.MethodPost, "/api/message", nil))
	if res.Code != http.StatusMethodNotAllowed || res.Body.String() != "{\"error\":\"method not allowed\"}\n" {
		t.Fatalf("status/body = %d %q", res.Code, res.Body.String())
	}
}
