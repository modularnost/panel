package web

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"testing"

	"modularnost/internal/modules"
	"modularnost/internal/store"
)

func TestModulePermissionApproval(t *testing.T) {
	db, err := store.Open(t.TempDir() + "/panel.db")
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	tokens := make(map[string]string)
	for _, role := range []string{store.RoleAdmin, store.RoleOperator} {
		u, err := db.CreateUser(role, "test-password", role)
		if err != nil {
			t.Fatal(err)
		}
		token, _, err := db.CreateToken(u.ID, "test", "", 0)
		if err != nil {
			t.Fatal(err)
		}
		tokens[role] = token
	}

	requested := []string{"service:create", "service:image:update", "service:read"}
	reg := modules.NewRegistry(nil, "secret", db)
	reg.Pin(modules.Module{Name: "builder", Manifest: modules.Manifest{
		Permissions:   modules.Permissions{Required: []string{"service:create", "service:read"}, Optional: []string{"service:image:update"}},
		Contributions: []modules.Contribution{{Slot: modules.SlotNav, Title: "Build", Path: "/", Role: store.RoleViewer}},
	}})
	s := &Server{DB: db, Modules: reg}
	handler := s.Routes()
	const permissions = "/api/v1/modules/builder/permissions"
	call := func(method, path, role, body string, want int) *httptest.ResponseRecorder {
		t.Helper()
		req := httptest.NewRequest(method, path, strings.NewReader(body))
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("Authorization", "Bearer "+tokens[role])
		req.Header.Set("X-Panel-Module", "builder")
		req.Header.Set("X-Panel-Token", reg.Token("builder"))
		res := httptest.NewRecorder()
		handler.ServeHTTP(res, req)
		if res.Code != want {
			t.Errorf("%s %s (%s): got %d, want %d: %s", method, path, role, res.Code, want, res.Body)
		}
		return res
	}
	checkList := func(approved, pending []string) {
		t.Helper()
		res := call(http.MethodGet, "/api/v1/modules", store.RoleOperator, "", http.StatusOK)
		var list []apiModule
		if err := json.Unmarshal(res.Body.Bytes(), &list); err != nil || len(list) != 1 {
			t.Fatalf("module list: %s (%v)", res.Body, err)
		}
		m := list[0]
		if (m.State == "pending") != (len(pending) > 0) {
			t.Errorf("state %q with pending permissions %v", m.State, pending)
		}
		if !m.OK || len(m.Contributions) != 1 || !slices.Equal(m.Requested, requested) ||
			m.Approved == nil || !slices.Equal(m.Approved, approved) || m.Pending == nil || !slices.Equal(m.Pending, pending) {
			t.Errorf("unexpected module list: %s", res.Body)
		}
	}

	self := func(granted, pending, denied []string) {
		t.Helper()
		res := call(http.MethodGet, "/internal/self", "", "", http.StatusOK)
		var got struct {
			ID          string
			Contract    int
			Permissions struct{ Granted, Pending, Denied []string }
		}
		if err := json.Unmarshal(res.Body.Bytes(), &got); err != nil || got.ID != "builder" || got.Contract != 4 ||
			!slices.Equal(got.Permissions.Granted, granted) || !slices.Equal(got.Permissions.Pending, pending) || !slices.Equal(got.Permissions.Denied, denied) {
			t.Errorf("unexpected self: %s", res.Body)
		}
	}
	required := []string{"service:create", "service:read"}
	optional := []string{"service:image:update"}
	call(http.MethodPost, "/internal/services", "", `{}`, http.StatusForbidden)
	checkList(nil, required)
	self(nil, required, optional)
	call(http.MethodPut, permissions, store.RoleOperator, `{"permissions":["service:create","service:read"]}`, http.StatusForbidden)
	call(http.MethodPut, permissions, store.RoleAdmin, `{"permissions":["service:create","service:read","stats:read"]}`, http.StatusUnprocessableEntity)
	call(http.MethodPut, permissions, store.RoleAdmin, `{"permissions":["service:update"]}`, http.StatusUnprocessableEntity)
	call(http.MethodPut, permissions, store.RoleAdmin, `{"permissions":["service:create"]}`, http.StatusUnprocessableEntity)
	call(http.MethodPut, permissions, store.RoleAdmin, `{"permissions":["service:create","service:read"]}`, http.StatusNoContent)
	self(required, nil, optional)
	call(http.MethodPut, "/internal/services/shop/image", "", `{}`, http.StatusForbidden)
	call(http.MethodPut, permissions, store.RoleAdmin, `{"permissions":["service:create","service:read","service:image:update"]}`, http.StatusNoContent)
	self(requested, nil, nil)
	call(http.MethodPut, permissions, store.RoleAdmin, `{"permissions":["service:create","service:read"]}`, http.StatusNoContent)
	self(required, nil, optional)
	call(http.MethodPut, "/internal/services/shop/image", "", `{}`, http.StatusForbidden)
	checkList(required, nil)
	res := call(http.MethodPost, "/internal/services", "", `{}`, http.StatusBadRequest)
	if !strings.Contains(res.Body.String(), `"code":"validation_failed"`) {
		t.Errorf("request did not reach service validation: %s", res.Body)
	}
	call(http.MethodPost, "/internal/services/shop/redeploy", "", `{}`, http.StatusForbidden)
	call(http.MethodDelete, permissions, store.RoleOperator, "", http.StatusForbidden)
	call(http.MethodDelete, permissions, store.RoleAdmin, "", http.StatusNoContent)
	call(http.MethodPost, "/internal/services", "", `{}`, http.StatusForbidden)
	checkList(nil, required)
	self(nil, required, optional)
}
