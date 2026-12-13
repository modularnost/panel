package docker

import (
	"context"
	"crypto/rand"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"slices"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/containerd/errdefs"
	"github.com/moby/moby/api/types/swarm"
	"github.com/moby/moby/client"
)

func TestValidResourceNameAndSize(t *testing.T) {
	for _, tt := range []struct {
		label string
		name  string
		size  int
		valid bool
	}{
		{label: "minimum size", name: "app-config.v2", size: 1, valid: true},
		{label: "maximum size and name length", name: strings.Repeat("a", 63), size: 500 * 1024, valid: true},
		{label: "oversized data", name: "app", size: 500*1024 + 1},
		{label: "empty data", name: "app", size: 0},
		{label: "invalid name", name: "app/config", size: 1},
		{label: "empty name", name: "", size: 1},
		{label: "long name", name: strings.Repeat("a", 64), size: 1},
	} {
		t.Run(tt.label, func(t *testing.T) {
			if got := validResourceNameAndSize(tt.name, tt.size); got != tt.valid {
				t.Errorf("validResourceNameAndSize(%q, %d) = %t, want %t", tt.name, tt.size, got, tt.valid)
			}
		})
	}
}

func fixtureService(t *testing.T) (*Client, string, string) {
	t.Helper()
	image := os.Getenv("PANEL_SWARM_FIXTURE")
	if image == "" {
		t.Skip("set PANEL_SWARM_FIXTURE to a Swarm image with sleep")
	}
	c, err := New()
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = c.Close() })
	name := "panel-fixture-" + rand.Text()
	one := uint64(1)
	local, err := c.LocalSwarmNode(t.Context())
	if err != nil || local == "" {
		t.Fatalf("expected a Swarm manager: %v", err)
	}
	res, err := c.api.ServiceCreate(t.Context(), client.ServiceCreateOptions{Spec: swarm.ServiceSpec{
		Annotations: swarm.Annotations{Name: name},
		TaskTemplate: swarm.TaskSpec{
			ContainerSpec: &swarm.ContainerSpec{Image: image, Command: []string{"sleep", "300"}},
			Placement:     &swarm.Placement{Constraints: []string{"node.id==" + local}},
		},
		Mode: swarm.ServiceMode{Replicated: &swarm.ReplicatedService{Replicas: &one}},
	}})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
		defer cancel()
		_ = c.RemoveService(ctx, res.ID)
	})
	return c, res.ID, name
}

func TestSwarmSecretLifecycle(t *testing.T) {
	c, service, name := fixtureService(t)
	ctx := t.Context()
	const target = "credential"
	var ids []string
	defer func() {
		ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
		defer cancel()
		_ = c.SetServiceSecret(ctx, service, target, "")
		for _, id := range ids {
			_ = c.RemoveSecret(ctx, id)
		}
	}()
	for _, version := range []string{"one", "two"} {
		id, err := c.CreateSecret(ctx, name+"-"+version, []byte("fixture "+version))
		if err != nil {
			t.Fatal(err)
		}
		ids = append(ids, id)
		if err := c.SetServiceSecret(ctx, service, target, id); err != nil {
			t.Fatal(err)
		}
		awaitFixtureFile(t, name, "/run/secrets/"+target, "fixture "+version)
		if err := c.RemoveSecret(ctx, id); err == nil {
			t.Fatal("removed an attached secret")
		}
		rows, err := c.Secrets(ctx)
		if err != nil || !slices.ContainsFunc(rows, func(row Secret) bool {
			return row.ID == id && slices.Contains(row.Attachments, SecretAttachment{name, target})
		}) {
			t.Fatalf("secret attachment missing: %v", err)
		}
	}
	if err := c.SetServiceSecret(ctx, service, target, ""); err != nil {
		t.Fatal(err)
	}
	for _, id := range ids {
		if err := c.RemoveSecret(ctx, id); err != nil {
			t.Fatal(err)
		}
	}
}

func awaitFixtureFile(t *testing.T, service, file, expected string) {
	t.Helper()
	ctx, cancel := context.WithTimeout(t.Context(), 45*time.Second)
	defer cancel()
	ticker := time.NewTicker(time.Second)
	defer ticker.Stop()
	for {
		out, err := dockerCommand(ctx, "ps", "-q", "--filter", "label=com.docker.swarm.service.name="+service).Output()
		if err == nil {
			for _, id := range strings.Fields(string(out)) {
				data, err := dockerCommand(ctx, "exec", id, "cat", file).Output()
				if err == nil && string(data) == expected {
					return
				}
			}
		}
		select {
		case <-ctx.Done():
			t.Fatalf("fixture did not receive the expected contents at %s", file)
		case <-ticker.C:
		}
	}
}

func newMockDockerClient(t *testing.T, handler http.HandlerFunc) *Client {
	t.Helper()
	daemon := httptest.NewServer(handler)
	t.Cleanup(daemon.Close)
	t.Setenv("DOCKER_HOST", daemon.URL)
	t.Setenv("DOCKER_API_VERSION", "")
	t.Setenv("DOCKER_TLS_VERIFY", "")
	t.Setenv("DOCKER_CERT_PATH", "")
	dk, err := New()
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = dk.Close() })
	return dk
}

func TestSetServiceSecretIfUnchangedDetectsConcurrentChange(t *testing.T) {
	var reads atomic.Int32
	var updated bool
	dk := newMockDockerClient(t, func(w http.ResponseWriter, r *http.Request) {
		switch {
		case r.URL.Path == "/_ping":
			w.Header().Set("API-Version", "1.51")
		case r.Method == http.MethodGet && r.URL.Path == "/v1.51/secrets/sec-new":
			_ = json.NewEncoder(w).Encode(swarm.Secret{
				ID:   "sec-new",
				Spec: swarm.SecretSpec{Annotations: swarm.Annotations{Name: "db_pass_v2"}},
			})
		case r.Method == http.MethodGet && r.URL.Path == "/v1.51/services/svc1":
			// First read sees sec-x; second read (after conflict/retry) sees sec-y.
			secretID := "sec-x"
			secretName := "old_secret"
			if reads.Add(1) > 1 {
				secretID = "sec-y"
				secretName = "other_admin_secret"
			}
			_ = json.NewEncoder(w).Encode(swarm.Service{
				ID:   "svc1",
				Meta: swarm.Meta{Version: swarm.Version{Index: uint64(reads.Load())}},
				Spec: swarm.ServiceSpec{
					TaskTemplate: swarm.TaskSpec{
						ContainerSpec: &swarm.ContainerSpec{
							Secrets: []*swarm.SecretReference{{
								SecretID:   secretID,
								SecretName: secretName,
								File:       &swarm.SecretReferenceFileTarget{Name: "db_pass"},
							}},
						},
					},
				},
			})
		case r.Method == http.MethodPost && r.URL.Path == "/v1.51/services/svc1/update":
			updated = true
			http.Error(w, `{"message":"rpc error: code = Unknown desc = update out of sequence"}`, http.StatusInternalServerError)
		default:
			t.Errorf("unexpected Docker request: %s %s", r.Method, r.URL.Path)
			http.NotFound(w, r)
		}
	})

	expected := "sec-x"
	err := dk.SetServiceSecretIfUnchanged(t.Context(), "svc1", "db_pass", "sec-new", &expected)
	if !errors.Is(err, errdefs.ErrConflict) {
		t.Fatalf("expected conflict after concurrent replacement, got %v", err)
	}
	if !updated || reads.Load() != 2 {
		t.Fatalf("expected initial update conflict then second read abort, reads=%d updated=%v", reads.Load(), updated)
	}

	reads.Store(0)
	empty := ""
	err = dk.SetServiceSecretIfUnchanged(t.Context(), "svc1", "db_pass", "sec-new", &empty)
	if !errors.Is(err, errdefs.ErrConflict) {
		t.Fatalf("expected conflict when target is occupied, got %v", err)
	}
}

func TestSetServiceConfigIfUnchangedDetectsConcurrentChange(t *testing.T) {
	var updated bool
	dk := newMockDockerClient(t, func(w http.ResponseWriter, r *http.Request) {
		switch {
		case r.URL.Path == "/_ping":
			w.Header().Set("API-Version", "1.51")
		case r.Method == http.MethodGet && r.URL.Path == "/v1.51/configs/cfg-new":
			_ = json.NewEncoder(w).Encode(swarm.Config{
				ID:   "cfg-new",
				Spec: swarm.ConfigSpec{Annotations: swarm.Annotations{Name: "app_cfg_v2"}},
			})
		case r.Method == http.MethodGet && r.URL.Path == "/v1.51/services/svc1":
			_ = json.NewEncoder(w).Encode(swarm.Service{
				ID:   "svc1",
				Meta: swarm.Meta{Version: swarm.Version{Index: 1}},
				Spec: swarm.ServiceSpec{
					TaskTemplate: swarm.TaskSpec{
						ContainerSpec: &swarm.ContainerSpec{
							Configs: []*swarm.ConfigReference{{
								ConfigID:   "cfg-y",
								ConfigName: "other_cfg",
								File:       &swarm.ConfigReferenceFileTarget{Name: "/etc/app.conf"},
							}},
						},
					},
				},
			})
		case r.Method == http.MethodPost && r.URL.Path == "/v1.51/services/svc1/update":
			updated = true
			_, _ = io.WriteString(w, `{}`)
		default:
			t.Errorf("unexpected Docker request: %s %s", r.Method, r.URL.Path)
			http.NotFound(w, r)
		}
	})

	expected := "cfg-x"
	err := dk.SetServiceConfigIfUnchanged(t.Context(), "svc1", "/etc/app.conf", "cfg-new", &expected)
	if !errors.Is(err, errdefs.ErrConflict) {
		t.Fatalf("expected conflict when config changed, got %v", err)
	}
	if updated {
		t.Fatal("ServiceUpdate should not be called when expected config ID does not match")
	}
}
