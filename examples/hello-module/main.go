// A demo panel module: its own HTTP server, a manifest, one ui page with a form
// and one action that asks the core (PANEL_CORE_URL) to redeploy a service. It
// has no docker.sock; it identifies itself with the X-Panel-Module /
// X-Panel-Token headers. The other example, metrics-module, shows charts.
package main

import (
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"log"
	"net/http"
	"net/url"
	"os"
	"strconv"
	"time"
)

var (
	core       = cmp(os.Getenv("PANEL_CORE_URL"), "http://panel:8080")
	moduleName = cmp(os.Getenv("PANEL_MODULE_NAME"), "hello")
	client     = &http.Client{Timeout: 5 * time.Second, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
)

func cmp(v, def string) string {
	if v != "" {
		return v
	}
	return def
}

const manifest = `{
  "contract": 4,
  "name": "hello",
  "version": "0.2.0",
  "contributions": [{"slot": "nav", "title": "Hello", "path": "/ui", "role": "operator"}],
  "permissions": {"required":["service:read", "service:redeploy"]}
}`

func main() {
	registerHandlers(http.DefaultServeMux)

	addr := cmp(os.Getenv("ADDR"), ":8080")
	log.Printf("hello-module listening on %s, core: %s", addr, core)
	log.Fatal(http.ListenAndServe(addr, nil))
}

func registerHandlers(mux *http.ServeMux) {
	mux.HandleFunc("/manifest", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		io.WriteString(w, manifest)
	})
	mux.HandleFunc("/health", func(w http.ResponseWriter, r *http.Request) {
		io.WriteString(w, "ok")
	})

	page := func(w http.ResponseWriter, r *http.Request) {
		token, ok := verifiedToken(r)
		if !ok {
			http.Error(w, "Forbidden", http.StatusForbidden)
			return
		}
		items, err := services(token)
		blocks := []any{map[string]any{"type": "heading", "level": 1, "text": "hello-module"}}
		if r.URL.Query().Get("saved") == "yes" {
			blocks = append(blocks, map[string]any{"type": "banner", "tone": "info", "text": "Setup saved"})
		}
		blocks = append(blocks, map[string]any{"type": "link", "text": "Setup", "href": map[string]string{"path": "/ui/setup"}})
		if err != nil {
			blocks = append(blocks, map[string]any{"type": "banner", "tone": "error", "text": "core unreachable: " + err.Error()})
		} else {
			options := make([]map[string]string, 0, len(items))
			for _, n := range items {
				options = append(options, map[string]string{"value": n.ID, "label": n.Name})
			}
			blocks = append(blocks,
				map[string]any{"type": "text", "text": "Services the core can see:"},
				map[string]any{
					"type": "form", "action": "/action/redeploy", "submit": "Redeploy",
					"confirm": "Redeploy this service?",
					"fields":  []any{map[string]any{"name": "service", "label": "Service", "type": "select", "options": options}},
				})
		}
		w.Header().Set("Content-Type", "application/json")
		json.NewEncoder(w).Encode(map[string]any{"ui": 2, "blocks": blocks})
	}

	mux.HandleFunc("GET /ui", page)
	mux.HandleFunc("GET /{$}", page)

	mux.HandleFunc("GET /ui/setup", func(w http.ResponseWriter, r *http.Request) {
		if _, ok := verifiedToken(r); !ok {
			http.Error(w, "Forbidden", http.StatusForbidden)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		json.NewEncoder(w).Encode(map[string]any{"ui": 2, "blocks": []any{
			map[string]any{"type": "form", "children": []any{
				map[string]any{"type": "group", "children": []any{
					map[string]any{"type": "text", "text": "Setup"},
					map[string]any{"type": "text", "name": "name", "label": "Name", "required": true},
					map[string]any{"type": "password", "name": "password", "label": "Password"},
				}},
				map[string]any{"type": "button", "label": "Save", "action": "/action/save"},
			}},
		}})
	})

	mux.HandleFunc("POST /action/save", func(w http.ResponseWriter, r *http.Request) {
		if _, ok := verifiedToken(r); !ok {
			http.Error(w, "Forbidden", http.StatusForbidden)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		var values map[string]string
		if err := json.NewDecoder(r.Body).Decode(&values); err != nil || values["name"] == "" {
			w.WriteHeader(http.StatusUnprocessableEntity)
			io.WriteString(w, `{"error":{"message":"Enter a name","fields":{"name":"Enter a name"}}}`)
			return
		}
		json.NewEncoder(w).Encode(map[string]any{"navigate": map[string]any{
			"path": "/ui", "query": map[string]string{"saved": "yes"},
		}})
	})

	mux.HandleFunc("POST /action/redeploy", func(w http.ResponseWriter, r *http.Request) {
		token, ok := verifiedToken(r)
		if !ok {
			http.Error(w, "Forbidden", http.StatusForbidden)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		var values map[string]string
		if err := json.NewDecoder(r.Body).Decode(&values); err != nil || values["service"] == "" {
			w.WriteHeader(http.StatusUnprocessableEntity)
			io.WriteString(w, `{"error":{"fields":{"service":"Choose a service"}}}`)
			return
		}
		service := values["service"]
		if _, err := call(token, http.MethodPost, "/internal/services/"+url.PathEscape(service)+"/redeploy"); err != nil {
			w.WriteHeader(http.StatusUnprocessableEntity)
			json.NewEncoder(w).Encode(map[string]any{"error": map[string]any{"message": err.Error(), "fields": map[string]string{}}})
			return
		}
		json.NewEncoder(w).Encode(map[string]any{"message": "redeployed " + service, "refresh": true})
	})
}

// Keep credentials request-local. Discovery cannot call back until it returns.
func verifiedToken(r *http.Request) (string, bool) {
	h := r.Header
	token, role := h.Get("X-Panel-Token"), h.Get("X-Panel-Role")
	ts, err := strconv.ParseInt(h.Get("X-Panel-Time"), 10, 64)
	now := time.Now().Unix()
	if err != nil || ts < now-60 || ts > now+60 || token == "" || h.Get("X-Panel-Module") != moduleName || (role != "operator" && role != "admin") {
		return "", false
	}
	mac := hmac.New(sha256.New, []byte(token))
	fmt.Fprintf(mac, "v1\n%s\n%s\n%d\n%s", h.Get("X-Panel-User"), role, ts, moduleName)
	sig, err := hex.DecodeString(h.Get("X-Panel-User-Sig"))
	if err != nil || !hmac.Equal(mac.Sum(nil), sig) {
		return "", false
	}
	body, err := call(token, http.MethodGet, "/internal/self")
	var self struct {
		ID       string
		Contract int
	}
	if err != nil || json.Unmarshal([]byte(body), &self) != nil || self.ID != moduleName || self.Contract != 4 {
		return "", false
	}
	return token, true
}

func call(token, method, path string) (string, error) {
	req, err := http.NewRequest(method, core+path, nil)
	if err != nil {
		return "", err
	}
	req.Header.Set("X-Panel-Module", moduleName)
	req.Header.Set("X-Panel-Token", token)
	resp, err := client.Do(req)
	if err != nil {
		return "", err
	}
	defer resp.Body.Close()
	body, _ := io.ReadAll(resp.Body)
	if resp.StatusCode != http.StatusOK {
		return "", fmt.Errorf("core: %s: %s", resp.Status, body)
	}
	return string(body), nil
}

type service struct{ ID, Name string }

func services(token string) ([]service, error) {
	body, err := call(token, http.MethodGet, "/internal/services")
	if err != nil {
		return nil, err
	}
	var page struct{ Items []service }
	err = json.Unmarshal([]byte(body), &page)
	return page.Items, err
}
