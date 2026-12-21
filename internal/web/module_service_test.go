package web

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"

	"github.com/moby/moby/api/pkg/authconfig"

	"modularnost/internal/docker"
	"modularnost/internal/modules"
	"modularnost/internal/store"
)

func TestModuleServiceIsRefusedBeforeItIsCreated(t *testing.T) {
	for name, c := range map[string]struct {
		in   moduleService
		want string
	}{
		"a good one":          {moduleService{Name: "shop", Image: "127.0.0.1:5000/shop:1", Env: []string{"A=b"}, Labels: map[string]string{"traefik.enable": "true"}}, ""},
		"a bad name":          {moduleService{Name: "-shop", Image: "i"}, "name:"},
		"no image":            {moduleService{Name: "shop", Image: " "}, "image is required"},
		"a panel label":       {moduleService{Name: "shop", Image: "i", Labels: map[string]string{"panel.module": "true"}}, "panel.*"},
		"the owner label":     {moduleService{Name: "shop", Image: "i", Labels: map[string]string{labelOwner: "other"}}, "panel.*"},
		"an env without name": {moduleService{Name: "shop", Image: "i", Env: []string{"=x"}}, "env:"},
	} {
		err := c.in.validate()
		if (err == nil) != (c.want == "") || (err != nil && !strings.Contains(err.Error(), c.want)) {
			t.Errorf("%s: %v, want %q", name, err, c.want)
		}
	}
}

func TestModuleServiceLabels(t *testing.T) {
	for _, tc := range []struct {
		key     string
		refused bool
	}{
		{"traefik.http.routers.shop.rule", false},
		{"traefik.http.routers.shop-admin.rule", false},
		{"traefik.http.services.shop.loadbalancer.server.port", false},
		{"traefik.http.middlewares.shop-auth.basicauth.users", false},
		{"Traefik.HTTP.Routers.SHOP.Rule", false},
		{"traefik.enable", false},
		{"traefik.swarm.network", false},
		{"traefik.docker.network", false},
		{"traefik.swarm.lbswarm", false},
		{"traefik.docker.lbswarm", false},
		{"com.example.x", false},
		{"traefik.http.routers.panel.rule", true},
		{"traefik.http.services.panel.loadbalancer.server.port", true},
		{"traefik.http.routers.shopx.rule", true},
		{"traefik.http.routers.shop.priority", true},
		{"Traefik.HTTP.Routers.SHOP.Priority", true},
		{"traefik.http.routers.shop", true},
		{"traefik.http.routers.shop.", true},
		{"traefik.http.servers.shop.rule", true},
		{"traefik.tcp.routers.shop.rule", true},
		{"traefik.udp.services.shop.loadbalancer.server.port", true},
		{"traefik.tls.stores.default.defaultcertificate.certfile", true},
		{"traefik.swarm.other", true},
		{"Traefik.HTTP.Routers.Panel.Rule", true},
		{"panel.module", true},
	} {
		t.Run(tc.key, func(t *testing.T) {
			in := moduleService{Name: "shop", Image: "shop:1", Labels: map[string]string{tc.key: "value"}}
			err := in.validate()
			if tc.refused {
				if err == nil || !strings.Contains(err.Error(), tc.key) {
					t.Fatalf("expected an error naming %q, got %v", tc.key, err)
				}
			} else if err != nil {
				t.Fatal(err)
			}
		})
	}
}

func TestModuleServiceRoutesRefuseReservedLabels(t *testing.T) {
	t.Setenv("DOCKER_HOST", "")
	t.Setenv("DOCKER_TLS_VERIFY", "")
	t.Setenv("DOCKER_CERT_PATH", "")
	dk, err := docker.New()
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { dk.Close() })
	s := &Server{Docker: dk}
	// If validation is missing, the canceled context keeps Docker calls off the socket.
	ctx, cancel := context.WithCancel(t.Context())
	cancel()
	const label = "traefik.http.routers.panel.rule"
	body := strings.NewReader(`{"name":"shop","image":"shop:1","labels":{"` + label + `":"value"}}`)
	req := httptest.NewRequestWithContext(ctx, http.MethodPost, "/internal/services", body)
	res := httptest.NewRecorder()
	s.apiCreateService(res, req, modules.Module{Name: "m"})
	if res.Code != http.StatusBadRequest || !strings.Contains(res.Body.String(), label) {
		t.Fatalf("got %d %q, want %d naming %q", res.Code, res.Body, http.StatusBadRequest, label)
	}
}

func TestTagIsOnlyATag(t *testing.T) {
	for tag, ok := range map[string]bool{
		"1": true, "abc123": true, "v1.2.3-rc.1": true, "_x": true,
		"": false, "a:b": false, "a/b": false, "-x": false, "a b": false, "x@sha256:1": false,
	} {
		if tagRe.MatchString(tag) != ok {
			t.Errorf("%q: %v, want %v", tag, !ok, ok)
		}
	}
}

func TestRedeployDoesNotGrantCreateOrImageUpdate(t *testing.T) {
	reg := modules.NewRegistry(nil, "secret", nil)
	reg.Pin(modules.Module{Name: "m", Approved: []string{"service:redeploy"}, Manifest: modules.Manifest{Permissions: modules.Permissions{Required: []string{"service:redeploy"}}}})
	_, base, _ := apiServerWith(t, func(s *Server) { s.Modules = reg })

	for _, tc := range []struct {
		method, path, token string
		status              int
		code                string
	}{
		{"GET", "/internal/self", "", 401, "unauthorized"},
		{"GET", "/internal/services", "invalid", 401, "unauthorized"},
		{"GET", "/internal/services", reg.Token("m"), 403, "permission_denied"},
		{"POST", "/internal/services", reg.Token("m"), 403, "permission_denied"},
		{"PUT", "/internal/services/x/image", reg.Token("m"), 403, "permission_denied"},
	} {
		req, _ := http.NewRequest(tc.method, base+tc.path, strings.NewReader(`{}`))
		req.Header.Set("X-Panel-Module", "m")
		req.Header.Set("X-Panel-Token", tc.token)
		resp, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		var result struct {
			Error struct{ Code, Message string }
		}
		err = json.NewDecoder(resp.Body).Decode(&result)
		resp.Body.Close()
		if err != nil || resp.StatusCode != tc.status || result.Error.Code != tc.code || result.Error.Message == "" {
			t.Errorf("%s %s: %d %+v, %v", tc.method, tc.path, resp.StatusCode, result, err)
		}
	}
}

func TestModuleServiceAPI(t *testing.T) {
	const host = "registry.example.net:5000"
	const other = "other.example.net"
	const service = `{"ID":"stable-id","Spec":{"Name":"shop","Labels":{"panel.owner":"m"},"TaskTemplate":{"ContainerSpec":{"Image":"` + host + `/shop:1"}}}}`
	var inspected atomic.Bool
	daemon := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		path := strings.TrimPrefix(r.URL.Path, "/v1.51")
		switch {
		case path == "/_ping":
			w.Header().Set("API-Version", "1.51")
		case strings.HasPrefix(path, "/containers/"):
			fmt.Fprint(w, `{"Config":{},"NetworkSettings":{"Networks":{"panelnet":{}}}}`)
		case path == "/services":
			fmt.Fprint(w, "["+service+"]")
		case path == "/tasks":
			fmt.Fprint(w, "[]")
		case path == "/services/raced":
			if inspected.Swap(true) {
				fmt.Fprint(w, strings.Replace(service, `"Name":"shop"`, `"Name":"raced"`, 1))
			} else {
				fmt.Fprint(w, strings.Replace(service, "stable-id", "raced", 1))
			}
		case path == "/services/public-id":
			fmt.Fprint(w, strings.NewReplacer("stable-id", "public-id", host, other).Replace(service))
		case path == "/services/stale":
			fmt.Fprint(w, strings.Replace(service, `"Name":"shop"`, `"Name":"stale"`, 1))
		case path == "/services/foreign":
			fmt.Fprint(w, strings.NewReplacer("stable-id", "foreign", `"panel.owner":"m"`, `"panel.owner":"other"`).Replace(service))
		case path == "/services/shop", path == "/services/stable-id":
			fmt.Fprint(w, service)
		case strings.HasPrefix(path, "/distribution/"), path == "/services/create", path == "/services/stable-id/update", path == "/services/public-id/update":
			image := strings.TrimPrefix(path, "/distribution/")

			if r.Method == http.MethodPost {
				var spec struct {
					TaskTemplate struct {
						ContainerSpec struct{ Image string }
					}
				}
				if err := json.NewDecoder(r.Body).Decode(&spec); err != nil {
					t.Error(err)
				}
				image = spec.TaskTemplate.ContainerSpec.Image

			}
			token := r.Header.Get("X-Registry-Auth")
			if strings.HasPrefix(image, host+"/") {
				auth, err := authconfig.Decode(token)
				if err != nil || auth.Username != "reader" || auth.Password != "test-token" || auth.ServerAddress != host {
					t.Errorf("%s: expected credentials for the approved registry", path)
				}
			} else if token != "" {
				t.Errorf("%s: unexpected credentials for %s", path, image)
			}
			fmt.Fprint(w, `{"ID":"stable-id","Descriptor":{"digest":"sha256:`+strings.Repeat("a", 64)+`"}}`)
		default:
			t.Errorf("unexpected Docker request: %s %s", r.Method, r.URL.Path)
			http.NotFound(w, r)
		}
	}))
	t.Cleanup(daemon.Close)
	t.Setenv("DOCKER_HOST", daemon.URL)
	t.Setenv("DOCKER_API_VERSION", "1.51")
	t.Setenv("DOCKER_TLS_VERIFY", "")
	t.Setenv("DOCKER_CERT_PATH", "")
	dk, err := docker.New()
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { dk.Close() })
	encryption, err := store.RegistryCipher(bytes.Repeat([]byte{1}, 32))
	if err != nil {
		t.Fatal(err)
	}
	reg := modules.NewRegistry(nil, "secret", nil)
	reg.Pin(modules.Module{Name: "m", PullRegistry: host, Approved: []string{"service:create", "service:image:update", "service:read", "service:redeploy"}, Manifest: modules.Manifest{Permissions: modules.Permissions{Required: []string{"service:create", "service:image:update", "service:read", "service:redeploy"}}}})
	c, base, db := apiServerWith(t, func(s *Server) {
		s.Docker, s.Modules, s.RegistryEncryption = dk, reg, encryption
	})
	for _, name := range []string{host, other} {
		if err := db.SaveRegistry(store.Registry{Host: name, Username: "reader"}, "test-token", encryption); err != nil {
			t.Fatal(err)
		}
	}
	for _, tc := range []struct {
		method, path, body string
		status             int
	}{
		{"GET", "/internal/services", "", 200},
		{"POST", "/internal/services/stale/redeploy", "", 404},
		{"POST", "/internal/services/raced/redeploy", "", 404},
		{"POST", "/internal/services/stable-id/update", "", 404},
		{"POST", "/internal/services/stable-id/image", "", 404},
		{"POST", "/internal/services", "{} {}", 400},
		{"GET", "/internal/services/stable-id", "", 200},
		{"GET", "/internal/services/shop", "", 404},
		{"POST", "/internal/services/shop/redeploy", "", 404},
		{"PUT", "/internal/services/shop/image", `{"tag":"2"}`, 404},
		{"PUT", "/internal/services/foreign/image", `{"tag":"2"}`, 403},
		{"PUT", "/internal/services/stable-id/image", `{"tag":"bad/tag"}`, 400},
		{"POST", "/internal/services/public-id/redeploy", "", 200},
		{"POST", "/internal/services", `{"name":"shop","image":"` + host + `/shop:1"}`, 201},
		{"POST", "/internal/services", `{"name":"shop","image":"` + other + `/shop:1"}`, 201},
		{"PUT", "/internal/services/stable-id/image", `{"tag":"2"}`, 200},
	} {
		req, err := http.NewRequest(tc.method, base+tc.path, strings.NewReader(tc.body))
		if err != nil {
			t.Fatal(err)
		}
		req.Header.Set("X-Panel-Module", "m")
		req.Header.Set("X-Panel-Token", reg.Token("m"))
		resp, err := c.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		var result struct {
			ID    string
			Items []apiService
			Error struct{ Code, Message string }
		}
		err = json.NewDecoder(resp.Body).Decode(&result)
		resp.Body.Close()
		if err != nil || resp.StatusCode != tc.status || resp.Header.Get("Content-Type") != "application/json" {
			t.Errorf("%s %s: %d want %d, JSON error %v", tc.method, tc.path, resp.StatusCode, tc.status, err)
			continue
		}
		if tc.status >= 400 {
			if result.Error.Code == "" || result.Error.Message == "" {
				t.Errorf("missing error for %s", tc.path)
			}
		} else if tc.method == "GET" && tc.path == "/internal/services" {
			if len(result.Items) != 1 || result.Items[0].ID != "stable-id" {
				t.Errorf("list: %+v", result)
			}
		} else if tc.path == "/internal/services/public-id/redeploy" {
			if result.ID != "public-id" {
				t.Errorf("redeployed %q", result.ID)
			}
		} else if result.ID != "stable-id" {
			t.Errorf("%s missing service ID", tc.path)
		}
	}
}
