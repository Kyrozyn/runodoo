package docker

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestRunOneShotRemovesExistingContainerFirst(t *testing.T) {
	var calls []string
	var existingPresent = true

	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		calls = append(calls, r.Method+" "+r.URL.RequestURI())
		switch {
		case r.Method == http.MethodGet && strings.HasPrefix(r.URL.Path, "/images/"):
			w.WriteHeader(http.StatusOK)
			_, _ = w.Write([]byte(`{}`))
		case r.Method == http.MethodDelete && r.URL.Path == "/containers/runodoo-certbot-example-com":
			if r.URL.Query().Get("force") != "true" {
				t.Fatalf("expected force=true on pre-remove, got %q", r.URL.RawQuery)
			}
			existingPresent = false
			w.WriteHeader(http.StatusNoContent)
		case r.Method == http.MethodPost && r.URL.Path == "/containers/create":
			if existingPresent {
				w.WriteHeader(http.StatusConflict)
				_, _ = w.Write([]byte(`{"message":"Conflict. The container name \"/runodoo-certbot-example-com\" is already in use"}`))
				return
			}
			w.WriteHeader(http.StatusCreated)
			_ = json.NewEncoder(w).Encode(map[string]string{"Id": "new-container-id"})
		case r.Method == http.MethodPost && r.URL.Path == "/containers/new-container-id/start":
			w.WriteHeader(http.StatusNoContent)
		case r.Method == http.MethodPost && r.URL.Path == "/containers/new-container-id/wait":
			w.WriteHeader(http.StatusOK)
			_, _ = w.Write([]byte(`{"StatusCode":0}`))
		case r.Method == http.MethodGet && r.URL.Path == "/containers/new-container-id/logs":
			w.WriteHeader(http.StatusOK)
		case r.Method == http.MethodDelete && r.URL.Path == "/containers/new-container-id":
			w.WriteHeader(http.StatusNoContent)
		default:
			t.Fatalf("unexpected request: %s %s", r.Method, r.URL.RequestURI())
		}
	}))
	defer srv.Close()

	client := &Client{
		baseURL:    srv.URL,
		httpClient: srv.Client(),
	}

	_, code, err := client.RunOneShot(context.Background(), CreateContainerSpec{
		Name:  "runodoo-certbot-example-com",
		Image: "certbot/certbot:latest",
		Cmd:   []string{"certonly"},
	})
	if err != nil {
		t.Fatalf("RunOneShot failed: %v", err)
	}
	if code != 0 {
		t.Fatalf("expected exit code 0, got %d", code)
	}

	expectedPrefix := []string{
		"GET /images/certbot%2Fcertbot:latest/json",
		"DELETE /containers/runodoo-certbot-example-com?force=true",
		"POST /containers/create?name=runodoo-certbot-example-com",
	}
	if len(calls) < len(expectedPrefix) {
		t.Fatalf("expected at least %d calls, got %v", len(expectedPrefix), calls)
	}
	for i, exp := range expectedPrefix {
		if calls[i] != exp {
			t.Fatalf("call[%d] = %q, want %q (all calls: %v)", i, calls[i], exp, calls)
		}
	}
}
