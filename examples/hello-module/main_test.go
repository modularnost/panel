package main

import (
	"crypto/hmac"
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"reflect"
	"strings"
	"testing"
	"time"
)

func TestModuleDocuments(t *testing.T) {
	for _, tt := range []struct {
		name string
		path string
		core coreExchange
		want string
	}{
		{
			name: "manifest declares the operator page and its permissions",
			path: "/manifest",
			want: `{
				"contract": 4, "name": "hello", "version": "0.2.0",
				"contributions": [{"slot": "nav", "title": "Hello", "path": "/ui", "role": "operator"}],
				"permissions": {"required":["service:read", "service:redeploy"]}
			}`,
		},
		{
			name: "page lists services in a redeploy form",
			path: "/ui",
			core: coreExchange{http.MethodGet, "/internal/services", http.StatusOK, `{"items":[{"id":"abc","name":"shop_web"},{"id":"def","name":"shop_db"}]}`},
			want: `{"ui": 2, "blocks": [
				{"type": "heading", "level": 1, "text": "hello-module"},
				{"type":"link","text":"Setup","href":{"path":"/ui/setup"}},
				{"type": "text", "text": "Services the core can see:"},
				{"type": "form", "action": "/action/redeploy", "submit": "Redeploy",
				 "confirm": "Redeploy this service?",
				 "fields": [{"name": "service", "label": "Service", "type": "select",
				             "options": [{"value":"abc","label":"shop_web"}, {"value":"def","label":"shop_db"}]}]}
			]}`,
		},
		{
			name: "page shows the core error without a form",
			path: "/ui",
			core: coreExchange{http.MethodGet, "/internal/services", http.StatusServiceUnavailable, "services unavailable"},
			want: `{"ui": 2, "blocks": [
				{"type": "heading", "level": 1, "text": "hello-module"},
				{"type":"link","text":"Setup","href":{"path":"/ui/setup"}},
				{"type": "banner", "tone": "error", "text": "core unreachable: core: 503 Service Unavailable: services unavailable"}
			]}`,
		},
	} {
		t.Run(tt.name, func(t *testing.T) {
			module := newTestModule(t, tt.core)
			discovery := panelRequest(http.MethodGet, "/manifest", nil)
			got := httptest.NewRecorder()
			module.ServeHTTP(got, discovery)
			if tt.path != "/manifest" {
				got = httptest.NewRecorder()
				module.ServeHTTP(got, panelRequest(http.MethodGet, tt.path, nil))
			}
			if got.Code != http.StatusOK {
				t.Fatalf("status = %d, want %d: %s", got.Code, http.StatusOK, got.Body)
			}
			assertJSON(t, got, tt.want)
		})
	}
}

func TestRedeployAction(t *testing.T) {
	for _, tt := range []struct {
		name   string
		body   string
		core   coreExchange
		status int
		want   string
	}{
		{
			name:   "redeploys the selected service",
			body:   `{"service":"abc"}`,
			core:   coreExchange{http.MethodPost, "/internal/services/abc/redeploy", http.StatusOK, `{}`},
			status: http.StatusOK,
			want:   `{"message":"redeployed abc","refresh":true}`,
		},
		{
			name:   "rejects malformed JSON",
			body:   `{"service":`,
			status: 422,
			want:   `{"error":{"fields":{"service":"Choose a service"}}}`,
		},
		{
			name:   "requires a service",
			body:   `{}`,
			status: 422,
			want:   `{"error":{"fields":{"service":"Choose a service"}}}`,
		},
		{
			name:   "reports a failed update",
			body:   `{"service":"missing"}`,
			core:   coreExchange{http.MethodPost, "/internal/services/missing/redeploy", http.StatusNotFound, "404 page not found\n"},
			status: 422,
			want:   `{"error":{"message":"core: 404 Not Found: 404 page not found\n","fields":{}}}`,
		},
	} {
		t.Run(tt.name, func(t *testing.T) {
			module := newTestModule(t, tt.core)
			got := httptest.NewRecorder()
			module.ServeHTTP(got, panelRequest(http.MethodPost, "/action/redeploy", strings.NewReader(tt.body)))
			if got.Code != tt.status {
				t.Fatalf("status = %d, want %d: %s", got.Code, tt.status, got.Body)
			}
			assertJSON(t, got, tt.want)
		})
	}
}

type coreExchange struct {
	method string
	path   string
	status int
	body   string
}

type coreTransport func(*http.Request) (*http.Response, error)

func (f coreTransport) RoundTrip(r *http.Request) (*http.Response, error) {
	return f(r)
}

func newTestModule(t *testing.T, expected coreExchange) *http.ServeMux {
	t.Helper()
	oldCore, oldClient := core, client
	core = "http://panel.test"
	calls := 0
	client = &http.Client{Transport: coreTransport(func(r *http.Request) (*http.Response, error) {
		if r.URL.Path == "/internal/self" {
			resp := httptest.NewRecorder()
			if r.Header.Get("X-Panel-Token") != "test-token" {
				resp.WriteHeader(401)
			} else {
				io.WriteString(resp, `{"contract":4,"id":"hello"}`)
			}
			return resp.Result(), nil
		}
		calls++
		if expected.method == "" {
			t.Errorf("unexpected core request: %s %s", r.Method, r.URL)
			return nil, fmt.Errorf("unexpected core request")
		}
		if r.Method != expected.method || r.URL.String() != core+expected.path {
			t.Errorf("core request = %s %s, want %s %s%s", r.Method, r.URL, expected.method, core, expected.path)
		}
		if r.Header.Get("X-Panel-Module") != "hello" || r.Header.Get("X-Panel-Token") != "test-token" {
			t.Error("core request is missing the module credentials")
		}
		resp := httptest.NewRecorder()
		resp.WriteHeader(expected.status)
		io.WriteString(resp, expected.body)
		return resp.Result(), nil
	})}
	t.Cleanup(func() {
		core, client = oldCore, oldClient

		if expected.method != "" && calls != 1 {
			t.Errorf("core calls = %d, want 1", calls)
		}
	})
	mux := http.NewServeMux()
	registerHandlers(mux)
	return mux
}

func panelRequest(method, path string, body io.Reader) *http.Request {
	req := httptest.NewRequest(method, path, body)
	req.Header.Set("X-Panel-Module", "hello")
	req.Header.Set("X-Panel-Token", "test-token")
	ts := time.Now().Unix()
	req.Header.Set("X-Panel-User", "ann")
	req.Header.Set("X-Panel-Role", "operator")
	req.Header.Set("X-Panel-Time", fmt.Sprint(ts))
	mac := hmac.New(sha256.New, []byte("test-token"))
	fmt.Fprintf(mac, "v1\nann\noperator\n%d\nhello", ts)
	req.Header.Set("X-Panel-User-Sig", fmt.Sprintf("%x", mac.Sum(nil)))
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	return req
}

func assertJSON(t *testing.T, got *httptest.ResponseRecorder, want string) {
	t.Helper()
	if contentType := got.Header().Get("Content-Type"); contentType != "application/json" {
		t.Errorf("Content-Type = %q, want application/json", contentType)
	}
	var actual, expected any
	if err := json.Unmarshal(got.Body.Bytes(), &actual); err != nil {
		t.Fatalf("invalid response JSON: %v", err)
	}
	if err := json.Unmarshal([]byte(want), &expected); err != nil {
		t.Fatalf("invalid expected JSON: %v", err)
	}
	if !reflect.DeepEqual(actual, expected) {
		t.Errorf("body = %s, want %s", got.Body, want)
	}
}

func TestRejectUnsignedAction(t *testing.T) {
	mux := newTestModule(t, coreExchange{})
	r := panelRequest("POST", "/action/redeploy", strings.NewReader("{}"))
	r.Header.Del("X-Panel-User-Sig")
	w := httptest.NewRecorder()
	mux.ServeHTTP(w, r)
	if w.Code != 403 {
		t.Fatal(w.Code)
	}
}

func TestSetup(t *testing.T) {
	for _, tt := range []struct {
		body   string
		status int
		want   string
	}{
		{`{"name":"demo","password":"secret"}`, 200, `{"navigate":{"path":"/ui","query":{"saved":"yes"}}}`},
		{`{"password":"secret"}`, 422, `{"error":{"message":"Enter a name","fields":{"name":"Enter a name"}}}`},
	} {
		t.Run(fmt.Sprint(tt.status), func(t *testing.T) {
			mux := newTestModule(t, coreExchange{})
			w := httptest.NewRecorder()
			mux.ServeHTTP(w, panelRequest("POST", "/action/save", strings.NewReader(tt.body)))
			if w.Code != tt.status {
				t.Fatalf("status = %d", w.Code)
			}
			assertJSON(t, w, tt.want)
		})
	}
}

func TestSetupDocument(t *testing.T) {
	mux := newTestModule(t, coreExchange{})
	w := httptest.NewRecorder()
	mux.ServeHTTP(w, panelRequest("GET", "/ui/setup", nil))
	if w.Code != http.StatusOK {
		t.Fatalf("status = %d", w.Code)
	}
	assertJSON(t, w, `{"ui":2,"blocks":[
		{"type":"form","children":[
			{"type":"group","children":[
				{"type":"text","text":"Setup"},
				{"type":"text","name":"name","label":"Name","required":true},
				{"type":"password","name":"password","label":"Password"}
			]},
			{"type":"button","label":"Save","action":"/action/save"}
		]}
	]}`)
}
