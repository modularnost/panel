package modules

import (
	"context"
	"slices"
	"testing"
)

func TestUnapprovedManifestPermissionIsRefused(t *testing.T) {
	m := Module{Manifest: Manifest{Permissions: Permissions{Required: []string{"service:create"}}}}
	if m.Has("service:create") {
		t.Fatal("manifest granted service:create without admin approval")
	}
}

type approvalsByName map[string][]string

func TestCatalogPermissionOverrides(t *testing.T) {
	const read, update = "service:read", "service:image:update"
	approvals := approvalsByName{"builder": {read, update}}
	r := NewRegistry(nil, "secret", approvals)
	m := Module{
		Name: "builder", ServiceID: "original",
		Manifest: Manifest{Permissions: Permissions{Required: []string{read}, Optional: []string{update}}},
		approval: &catalogApproval{Image: "image", Permissions: Permissions{Required: []string{read}, Optional: []string{update}}},
	}
	check := func(granted, pending, denied []string) {
		t.Helper()
		r.loadPermissions(t.Context(), &m)
		if !slices.Equal(m.Granted, granted) || !slices.Equal(m.Pending, pending) || !slices.Equal(m.Denied, denied) {
			t.Fatalf("granted %v, pending %v, denied %v", m.Granted, m.Pending, m.Denied)
		}
	}
	check([]string{read}, nil, []string{update})
	approvals[m.ApprovalKey()] = []string{}
	check(nil, []string{read}, []string{update})
	approvals[m.ApprovalKey()] = []string{read, update}
	check([]string{update, read}, nil, nil)
	m.ServiceID = "replacement"
	check([]string{read}, nil, []string{update})
}

func (a approvalsByName) GetModuleApproval(_ context.Context, name string) ([]string, error) {
	return a[name], nil
}

func TestEffectiveModulePermissions(t *testing.T) {
	const read, create = "service:read", "service:create"
	for _, tc := range []struct {
		name                       string
		requested, stored, catalog []string
		approved, pending, allowed []string
	}{
		{name: "nothing approved", requested: []string{read}, pending: []string{read}},
		{name: "all approved", requested: []string{read, create}, stored: []string{create, read}, approved: []string{create, read}, allowed: []string{create, read}},
		{name: "manifest adds one", requested: []string{read, create}, stored: []string{read}, approved: []string{read}, pending: []string{create}, allowed: []string{read}},
		{name: "manifest drops one", requested: []string{read}, stored: []string{create, read}, approved: []string{create, read}, allowed: []string{read}},
		{name: "catalog uses the pinned approval", requested: []string{read}, stored: []string{create}, catalog: []string{read}, approved: []string{read}, allowed: []string{read}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			r := NewRegistry(nil, "secret", approvalsByName{"builder": tc.stored})
			m := Module{Name: "Builder", Manifest: Manifest{Permissions: Permissions{Required: tc.requested}}}
			if tc.catalog != nil {
				m.approval = &catalogApproval{Permissions: Permissions{Required: tc.catalog}}
			}
			r.Pin(m)
			m, ok := r.Get(t.Context(), m.Name)
			if !ok {
				t.Fatal("module was not discovered")
			}
			if !slices.Equal(m.Requested, slices.Sorted(slices.Values(tc.requested))) ||
				!slices.Equal(m.Approved, tc.approved) || !slices.Equal(m.Pending, tc.pending) {
				t.Errorf("requested = %v, approved = %v, pending = %v", m.Requested, m.Approved, m.Pending)
			}
			for _, perm := range []string{read, create} {
				if want := slices.Contains(tc.allowed, perm); m.Has(perm) != want {
					t.Errorf("Has(%q) = %t, want %t", perm, m.Has(perm), want)
				}
			}
		})
	}
}

func TestManualApprovalIsInstallationScoped(t *testing.T) {
	m := Module{Name: "builder", ServiceID: "old", Manifest: Manifest{Permissions: Permissions{Required: []string{"service:read"}}}}
	r := NewRegistry(nil, "secret", approvalsByName{m.ApprovalKey(): {"service:read"}})
	r.loadPermissions(t.Context(), &m)
	if len(m.Granted) != 1 {
		t.Fatal("missing original approval")
	}
	m.ServiceID = "new"
	r.loadPermissions(t.Context(), &m)
	if len(m.Granted) != 0 {
		t.Fatal("replacement inherited approval")
	}
}
