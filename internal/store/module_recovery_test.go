package store

import (
	"bytes"
	"errors"
	"strings"
	"testing"
)

func TestRecoverModuleStorage(t *testing.T) {
	ctx := t.Context()
	path := t.TempDir() + "/panel.db"
	db, err := Open(path)
	if err != nil {
		t.Fatal(err)
	}
	key, err := ModuleCipher(bytes.Repeat([]byte{1}, 32))
	if err != nil {
		t.Fatal(err)
	}
	old := ModuleOwner{Name: "demo", ServiceID: "old", Digest: "sha256:" + strings.Repeat("a", 64), Catalog: true}
	next := old
	next.ServiceID = "new"
	value := "private"
	if err := db.SaveModuleSettings(ctx, old, []byte(`{"a":1}`)); err != nil {
		t.Fatal(err)
	}
	if err := db.SetModuleSecret(ctx, old, "bot", &value, key); err != nil {
		t.Fatal(err)
	}
	db.Close()
	db, err = Open(path)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	for _, change := range []func(*ModuleOwner){
		func(o *ModuleOwner) { o.Catalog = false },
		func(o *ModuleOwner) { o.Name = "other" },
		func(o *ModuleOwner) { o.Digest = "" },
		func(o *ModuleOwner) { o.Digest = "sha256:" + strings.Repeat("b", 64) },
	} {
		bad := next
		change(&bad)
		if err := db.RecoverModuleStorage(ctx, old, &bad, key); !errors.Is(err, ErrModuleStorageConflict) {
			t.Fatalf("invalid recovery %v: %v", bad, err)
		}
	}
	if err := db.RecoverModuleStorage(ctx, old, &next, nil); !errors.Is(err, ErrModuleSecretUnavailable) {
		t.Fatal(err)
	}
	if err := db.RecoverModuleStorage(ctx, old, &next, key); err != nil {
		t.Fatal(err)
	}
	if got, err := db.ModuleSecret(ctx, next.ID(), "bot", key); err != nil || got != value {
		t.Fatal("secret not recovered", err)
	}
	if got, err := db.ModuleSettings(ctx, next.ID()); err != nil || string(got) != `{"a":1}` {
		t.Fatal("settings not recovered", err)
	}
	if err := db.SaveModuleSettings(ctx, old, []byte("{}")); err != nil {
		t.Fatal(err)
	}
	if err := db.RecoverModuleStorage(ctx, old, &next, key); !errors.Is(err, ErrModuleStorageConflict) {
		t.Fatal("overwrote live data", err)
	}
}
