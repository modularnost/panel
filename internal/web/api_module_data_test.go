package web

import (
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"

	"modularnost/internal/docker"
	"modularnost/internal/modules"
	"modularnost/internal/store"
)

func TestRetainedInstallation(t *testing.T) {
	digest := "sha256:" + strings.Repeat("a", 64)
	service := func(id string) string {
		return fmt.Sprintf(`{"ID":%q,"Spec":{"Name":"demo_module","Labels":{"panel.module":"demo"},"TaskTemplate":{"ContainerSpec":{"Image":"example/demo@%s"}}}}`, id, digest)
	}
	var removed atomic.Bool
	daemon := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		path := strings.TrimPrefix(r.URL.Path, "/v1.51")
		w.Header().Set("Content-Type", "application/json")
		switch {
		case path == "/_ping":
			w.Header().Set("API-Version", "1.51")
		case r.Method == "DELETE" && path == "/services/old":
			removed.Store(true)
		case r.Method == "GET" && path == "/tasks":
			fmt.Fprint(w, "[]")
		case r.Method == "GET" && path == "/services":
			id := "old"
			if removed.Load() {
				id = "new"
			}
			fmt.Fprintf(w, "[%s]", service(id))
		case r.Method == "GET" && (path == "/services/demo_module" || path == "/services/old"):
			fmt.Fprint(w, service("old"))
		default:
			t.Errorf("unexpected Docker request %s %s", r.Method, path)
			http.NotFound(w, r)
		}
	}))
	defer daemon.Close()
	t.Setenv("DOCKER_HOST", daemon.URL)
	t.Setenv("DOCKER_API_VERSION", "1.51")
	t.Setenv("DOCKER_TLS_VERIFY", "")
	t.Setenv("DOCKER_CERT_PATH", "")
	dk, err := docker.New()
	if err != nil {
		t.Fatal(err)
	}
	reg := modules.NewRegistry(nil, "secret", nil)
	m := modules.Module{Name: "demo", ServiceID: "old", Service: "demo_module", Digest: digest}
	reg.Pin(m)
	c, base, db := apiServerWith(t, func(s *Server) { s.Modules = reg; s.Docker = dk })
	if _, err := db.CreateUser("admin", "test-password", store.RoleAdmin); err != nil {
		t.Fatal(err)
	}
	request := func(method, path, body string, want int) {
		t.Helper()
		if status, result := send(t, c, method, base+"/api/v1/"+path, "application/json", body); status != want {
			t.Fatalf("%s: %d %v", path, status, result)
		}
	}
	request("POST", "auth/login", `{"username":"admin","password":"test-password"}`, 200)
	ctx := t.Context()
	if err := db.SaveModuleSettings(ctx, m.StorageOwner(), []byte(`{"saved":true}`)); err != nil {
		t.Fatal(err)
	}
	const path = "module-data/demo/old"
	const restore = `{"action":"restore","confirm":"old","target_id":"new"}`
	request("POST", path, `{"action":"purge","confirm":"old"}`, 404)
	request("DELETE", "modules/demo", "", 204)
	m.ServiceID = "new"
	m.Digest = "sha256:" + strings.Repeat("b", 64)
	reg.Pin(m)
	request("POST", path, restore, 409)
	m.Digest = digest
	reg.Pin(m)
	request("POST", path, restore, 204)
	m.ServiceID = "other"
	if err := db.SaveModuleSettings(ctx, m.StorageOwner(), []byte("{}")); err != nil {
		t.Fatal(err)
	}
	request("POST", "module-data/demo/other", `{"action":"purge","confirm":"wrong"}`, 422)
	request("POST", "module-data/demo/other", `{"action":"purge","confirm":"other"}`, 204)
	owners, err := db.ModuleOwners(ctx)
	if err != nil || len(owners) != 1 || owners[0].ServiceID != "new" {
		t.Fatal(owners, err)
	}
	if got, err := db.ModuleSettings(ctx, "demo:new"); err != nil || string(got) != `{"saved":true}` {
		t.Fatal(string(got), err)
	}
}
