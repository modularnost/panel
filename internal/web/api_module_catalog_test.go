package web

import (
	"bytes"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/moby/moby/api/pkg/authconfig"

	"modularnost/internal/docker"
	"modularnost/internal/modules"
	"modularnost/internal/store"
)

func TestStackPreflightReadsApprovedImage(t *testing.T) {
	digest := "sha256:" + strings.Repeat("a", 64)
	daemon := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch {
		case r.URL.Path == "/_ping":
			w.Header().Set("API-Version", "1.51")
		case strings.HasPrefix(r.URL.Path, "/v1.51/containers/") && strings.HasSuffix(r.URL.Path, "/json"):
			_, _ = io.WriteString(w, `{"Config":{"Labels":{"com.docker.swarm.service.name":"panel_panel"}},"NetworkSettings":{"Networks":{"panelnet":{}}}}`)
		case r.URL.Path == "/v1.51/networks":
			_, _ = io.WriteString(w, `[{"Name":"panelnet","Driver":"overlay"}]`)
		case r.URL.Path == "/v1.51/images/create":
			if q := r.URL.Query(); q.Get("fromImage") != "ghcr.io/example/observability-module" || q.Get("tag") != digest {
				t.Errorf("unexpected image pull: %v", q)
			}
			w.Header().Set("Content-Type", "application/json")
			w.WriteHeader(http.StatusUnauthorized)
			_, _ = io.WriteString(w, `{"message":"registry requires authentication"}`)
		default:
			t.Errorf("unexpected Docker request: %s %s", r.Method, r.URL)
			http.NotFound(w, r)
		}
	}))
	defer daemon.Close()
	t.Setenv("DOCKER_HOST", daemon.URL)
	t.Setenv("DOCKER_API_VERSION", "")
	t.Setenv("DOCKER_TLS_VERIFY", "")
	t.Setenv("DOCKER_CERT_PATH", "")
	t.Setenv("PANEL_NETWORK", "")
	dk, err := docker.New()
	if err != nil {
		t.Fatal(err)
	}
	defer dk.Close()
	s := Server{Docker: dk}
	_, err = s.prepareCatalogStack(t.Context(), modules.CatalogEntry{Install: modules.CatalogInstall{Image: "ghcr.io/example/observability-module@" + digest}}, nil, false)
	var p *apiProblem
	if !errors.As(err, &p) || p.status != http.StatusBadGateway || p.Detail.Code != "module_bundle_unavailable" {
		t.Fatalf("unexpected preflight result: %v", err)
	}
}

func TestModuleCatalogIsAdminOnlyAndStaleInstallsAreRefused(t *testing.T) {
	c, base, db := apiServerWith(t, func(s *Server) {
		if err := s.DB.SaveModuleCatalog(t.Context(), []byte(`{"schema_version":1,"modules":[]}`), time.Now()); err != nil {
			t.Fatal(err)
		}
		s.Catalog = modules.NewCatalog(t.Context(), s.DB)
	})
	catalog := base + "/api/v1/module-catalog"
	preflight := catalog + "/observability/preflight"
	confirmation := `{"version":"0.1.0","revision":"` + strings.Repeat("a", 64) + `"}`
	if status, _ := send(t, c, "GET", catalog, "", ""); status != http.StatusUnauthorized {
		t.Fatalf("signed-out access returned %d", status)
	}
	if status, _ := send(t, c, "POST", preflight, "application/json", confirmation); status != http.StatusUnauthorized {
		t.Fatalf("signed-out preflight returned %d", status)
	}
	signIn(t, c, base)
	if status, _ := send(t, c, "GET", catalog, "", ""); status != http.StatusForbidden {
		t.Fatalf("viewer access returned %d", status)
	}
	if status, _ := send(t, c, "POST", preflight, "application/json", confirmation); status != http.StatusForbidden {
		t.Fatalf("viewer preflight returned %d", status)
	}
	if _, err := db.CreateUser("root", "catalog-admin-key", store.RoleAdmin); err != nil {
		t.Fatal(err)
	}
	if status, body := send(t, c, "POST", base+"/api/v1/auth/login", "application/json",
		`{"username":"root","password":"catalog-admin-key"}`); status != http.StatusOK {
		t.Fatalf("admin login: %d %v", status, body)
	}
	if status, body := send(t, c, "GET", catalog, "", ""); status != http.StatusOK || body["state"] != "stale" {
		t.Fatalf("cached catalog: %d %v", status, body)
	}
	if status, body := send(t, c, "POST", catalog+"/metrics/install", "application/json",
		`{"version":"0.4.0","revision":"`+strings.Repeat("a", 64)+`"}`); status != http.StatusConflict || errorCode(body) != "catalog_stale" {
		t.Fatalf("stale install: %d %v", status, body)
	}
	if status, body := send(t, c, "POST", preflight, "application/json", confirmation); status != http.StatusConflict || errorCode(body) != "catalog_stale" {
		t.Fatalf("stale preflight: %d %v", status, body)
	}
}

func TestPrivateAndCatalogModuleDeployment(t *testing.T) {
	const host = "registry.example.test"
	digest := "sha256:" + strings.Repeat("a", 64)
	entry := modules.CatalogEntry{
		ID: "metrics", Name: "Metrics History", Title: "Monitoring", Requires: modules.CatalogRequirement{Contract: 4},
		Permissions: modules.Permissions{Required: []string{"stats:read"}, Optional: []string{"service:read"}},
		Install:     modules.CatalogInstall{Kind: "swarm_service", Version: "0.4.1", Image: "ghcr.io/example/metrics@" + digest, DataVolume: &modules.CatalogVolume{MountPath: "/data"}},
	}
	var creates atomic.Int32
	daemon := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		path := strings.TrimPrefix(r.URL.Path, "/v1.51")
		w.Header().Set("Content-Type", "application/json")
		switch {
		case path == "/_ping":
			w.Header().Set("API-Version", "1.51")
		case path == "/services" || path == "/tasks":
			io.WriteString(w, "[]")
		case strings.HasPrefix(path, "/containers/"):
			io.WriteString(w, `{"Config":{"Labels":{"com.docker.swarm.service.name":"panel"}},"NetworkSettings":{"Networks":{"panelnet":{}}}}`)
		case path == "/nodes":
			io.WriteString(w, `[{"ID":"node1","Spec":{"Availability":"active"},"Status":{"State":"ready"}}]`)
		case path == "/info":
			io.WriteString(w, `{"Swarm":{"NodeID":"node1"}}`)
		case path == "/volumes/history":
			io.WriteString(w, `{"Name":"history","Driver":"local"}`)
		case strings.HasPrefix(path, "/distribution/"):
			io.WriteString(w, `{"Descriptor":{"digest":"`+digest+`"}}`)
		case path == "/services/create":
			var spec struct {
				Labels       map[string]string
				TaskTemplate struct {
					ContainerSpec struct {
						Image  string
						Env    []string
						Mounts []struct{ Source, Target string }
					}
					Placement struct{ Constraints []string }
				}
			}
			if err := json.NewDecoder(r.Body).Decode(&spec); err != nil {
				t.Error(err)
				return
			}
			container := spec.TaskTemplate.ContainerSpec
			id := spec.Labels[modules.LabelID]
			if !slices.Contains(container.Env, "PANEL_MODULE_NAME="+id) || !slices.Contains(container.Env, "PANEL_CORE_URL=http://panel:8080") {
				t.Errorf("module environment: %v", container.Env)
			}
			auth := r.Header.Get("X-Registry-Auth")
			switch id {
			case "private-demo":
				a, err := authconfig.Decode(auth)
				if err != nil || a.ServerAddress != host || a.Username != "reader" || a.Password != "test-token" || spec.Labels[registryLabel] != host || spec.Labels[modules.LabelCatalogApproval] != "" {
					t.Error("wrong private registry binding or implicit approval")
				}
			case entry.ID:
				if auth != "" || spec.Labels[modules.LabelCatalogApproval] != entry.ApprovalLabel() || container.Image != entry.Install.Image {
					t.Error("catalog binding changed")
				}
				if !slices.Equal(spec.TaskTemplate.Placement.Constraints, []string{"node.id==node1"}) || len(container.Mounts) != 1 || container.Mounts[0].Source != "history" || container.Mounts[0].Target != "/data" {
					t.Error("lost volume or node")
				}
			default:
				t.Errorf("unexpected module ID %q", id)
			}
			creates.Add(1)
			io.WriteString(w, `{"ID":"created"}`)
		default:
			t.Errorf("unexpected Docker request %s", path)
			http.NotFound(w, r)
		}
	}))
	defer daemon.Close()
	t.Setenv("DOCKER_HOST", daemon.URL)
	t.Setenv("DOCKER_API_VERSION", "1.51")
	t.Setenv("DOCKER_TLS_VERIFY", "")
	t.Setenv("DOCKER_CERT_PATH", "")
	t.Setenv("PANEL_NETWORK", "")
	dk, err := docker.New()
	if err != nil {
		t.Fatal(err)
	}
	defer dk.Close()
	cipher, err := store.RegistryCipher(bytes.Repeat([]byte{1}, 32))
	if err != nil {
		t.Fatal(err)
	}
	var server *Server
	c, base, db := apiServerWith(t, func(s *Server) {
		server = s
		s.Docker, s.Modules, s.RegistryEncryption = dk, modules.NewRegistry(nil, "secret", nil), cipher
	})
	if err := db.SaveRegistry(store.Registry{Host: host, Username: "reader"}, "test-token", cipher); err != nil {
		t.Fatal(err)
	}
	if _, err := db.CreateUser("root", "test-password", store.RoleAdmin); err != nil {
		t.Fatal(err)
	}
	send(t, c, "POST", base+"/api/v1/auth/login", "application/json", `{"username":"root","password":"test-password"}`)
	install := func(registry string, want int) {
		t.Helper()
		status, body := send(t, c, "POST", base+"/api/v1/modules", "application/json", `{"name":"private-demo","image":"registry.example.test/demo:1","registry_host":"`+registry+`"}`)
		if status != want {
			t.Fatalf("private install: %d %v", status, body)
		}
	}
	install("wrong.example.test", 422)
	install(host, 201)
	deploy := func(volume *catalogVolumeSelection) error {
		_, err := server.deployModule(t.Context(), moduleInstall{Name: entry.ID, Image: entry.Install.Image}, "", "", &entry, volume)
		return err
	}
	if err := deploy(&catalogVolumeSelection{Node: "node1", Name: "history"}); err != nil {
		t.Fatal(err)
	}
	if err := deploy(&catalogVolumeSelection{Node: "node2"}); !errors.Is(err, errModuleStorage) {
		t.Fatal("accepted a different node", err)
	}
	if err := deploy(nil); err != nil {
		t.Fatal(err)
	}
	if creates.Load() != 3 {
		t.Fatal("unexpected service count", creates.Load())
	}
}
