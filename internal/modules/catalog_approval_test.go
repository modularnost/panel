package modules

import "testing"

func TestCatalogApprovalBindsManifestAndToken(t *testing.T) {
	entries, err := decodeCatalog([]byte(catalogFixture))
	if err != nil {
		t.Fatal(err)
	}
	entry := entries[0]
	entry.Name = "Metrics History"
	entry.Permissions.Optional = []string{"service:read"}
	module := Module{
		Name: entry.ID, ServiceID: "service-one",
		Manifest: Manifest{Contract: ContractVersion, Name: entry.Name, Version: entry.Install.Version, Permissions: entry.Permissions},
	}
	other := Module{Name: "other"}
	if err := other.loadApproval(entry.ApprovalLabel(), entry.Install.Image); err == nil {
		t.Fatal("accepted approval for a different module ID")
	}
	if err := module.loadApproval(entry.ApprovalLabel(), "different-image"); err == nil {
		t.Fatal("accepted a different image")
	}
	if err := module.loadApproval(entry.ApprovalLabel(), entry.Install.Image); err != nil {
		t.Fatal(err)
	}
	if err := module.verifyApprovedManifest(); err != nil {
		t.Fatal(err)
	}

	for _, change := range []func(*Manifest){
		func(m *Manifest) { m.Contract = 3 },
		func(m *Manifest) { m.Name = "Other" },
		func(m *Manifest) { m.Version = "99.0.0" },
		func(m *Manifest) {
			m.Permissions = Permissions{Required: []string{"service:read"}, Optional: []string{"stats:read"}}
		},
	} {
		changed := module
		change(&changed.Manifest)
		if changed.verifyApprovedManifest() == nil {
			t.Fatalf("accepted changed manifest: %+v", changed.Manifest)
		}
	}
	reg := NewRegistry(nil, "test-secret", nil)
	reg.loadPermissions(t.Context(), &module)
	if !module.Has("stats:read") || module.Has("service:read") {
		t.Fatal("optional permission granted on install")
	}
	reg.Pin(module)
	token := reg.moduleToken(module)
	if _, ok := reg.Authenticate(t.Context(), module.Name, token); !ok {
		t.Fatal("denied the installed service's token")
	}
	reg.Forget()
	if _, ok := reg.Authenticate(t.Context(), module.Name, token); !ok {
		t.Fatal("denied the installed service's token after cache invalidation")
	}
	if _, ok := reg.Authenticate(t.Context(), module.Name, reg.Token(module.Name)); ok {
		t.Fatal("accepted a manual module token for a catalog module")
	}
	reinstalled := module
	reinstalled.ServiceID = "service-two"
	reg.Pin(reinstalled)
	if _, ok := reg.Authenticate(t.Context(), module.Name, token); ok {
		t.Fatal("accepted a removed service's token")
	}

	module.Manifest.Permissions.Required = []string{"stats:read", "service:create"}
	if err := module.verifyApprovedManifest(); err == nil {
		t.Fatal("accepted extra manifest permissions")
	}
	module.Err = "manifest permissions differ"
	reg.Pin(module)
	if _, ok := reg.Authenticate(t.Context(), module.Name, token); ok {
		t.Fatal("granted permissions to a module with an invalid manifest")
	}
}
