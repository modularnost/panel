package web

import (
	"context"
	"net/url"
	"testing"

	"modularnost/internal/modules"
	"modularnost/internal/store"
)

func TestActionRoleDoesNotTrustPage(t *testing.T) {
	m := modules.Module{Manifest: modules.Manifest{Contributions: []modules.Contribution{
		{Path: "/", Role: store.RoleViewer},
		{Path: "/ui", Role: store.RoleOperator},
		{Path: "/action/secret", Role: store.RoleAdmin},
	}}}
	for action, want := range map[string]string{
		"/action/save":          store.RoleViewer,
		"/action/secret":        store.RoleAdmin,
		"/action/secret/update": store.RoleAdmin,
		"/action/secretly":      store.RoleViewer,
	} {
		if got := m.RoleFor(action); got != want {
			t.Errorf("%s: got %s, want %s", action, got, want)
		}
	}
}

func TestPageRoutesEnforceRolesOnDirectRequests(t *testing.T) {
	f := newUIFixture(t)
	m, ok := f.reg.Get(context.Background(), "m")
	if !ok {
		t.Fatal("module missing")
	}
	m.Manifest.Contributions = append(m.Manifest.Contributions,
		modules.Contribution{Slot: modules.SlotNav, Path: "/ui", Role: store.RoleViewer},
		modules.Contribution{Slot: modules.SlotNav, Path: "/ui/admin", Role: store.RoleAdmin},
	)
	f.reg.Pin(m)
	base := f.base + "/api/v1/modules/m"
	status, body := send(t, f.c, "GET", base+"/page?path="+url.QueryEscape("/ui/details"), "", "")
	if status != 200 || f.seen.path != "/ui/details" || f.seen.user != "ann" {
		t.Fatalf("deep link: %d %v %+v", status, body, f.seen)
	}
	f.seen.path = ""
	for _, p := range []string{"/ui/admin/details", "/ui/%2e%2e/manifest", "/ui/../manifest", "/uifoo", "/action/danger"} {
		status, body := send(t, f.c, "GET", base+"/page?path="+url.QueryEscape(p), "", "")
		want := 404
		if p == "/ui/admin/details" {
			want = 403
		}
		if status != want {
			t.Errorf("%s: %d %v, want %d", p, status, body, want)
		}
	}
	for _, payload := range []string{
		`{"page":"/ui/details","action":"/action/danger"}`,
		`{"page":"/ui/admin/details","action":"/action/save"}`,
		`{"page":"/ui/../","action":"/action/save"}`,
	} {
		status, _ := send(t, f.c, "POST", base+"/action", "application/json", payload)
		if status != 403 && status != 404 {
			t.Errorf("%s: unexpected status %d", payload, status)
		}
	}
	if f.seen.path != "" {
		t.Fatalf("refused request reached module: %+v", f.seen)
	}
	f.answer = `{"navigate":{"path":"/ui/admin/details"}}`
	status, _ = send(t, f.c, "POST", base+"/action", "application/json", `{"page":"/ui/details","action":"/action/save"}`)
	if status != 403 {
		t.Errorf("privileged navigation: %d", status)
	}
}
