package web

import (
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"modularnost/internal/modules"
	"modularnost/internal/store"
)

func TestModuleEvents(t *testing.T) {
	path := t.TempDir() + "/panel.db"
	var db *store.DB
	var h http.Handler
	var reg *modules.Registry
	reader := func(perms ...string) modules.Module {
		return modules.Module{Name: "reader", ServiceID: "one", Approved: perms, Manifest: modules.Manifest{Permissions: modules.Permissions{Required: perms}}}
	}
	publisher := modules.Module{Name: "sender", Approved: []string{"event:publish"}, Manifest: modules.Manifest{
		Permissions: modules.Permissions{Required: []string{"event:publish"}},
		Events:      []modules.EventType{{Type: "build.done", Title: "Build complete"}},
	}}
	open := func() {
		var err error
		db, err = store.Open(path)
		if err != nil {
			t.Fatal(err)
		}
		reg = modules.NewRegistry(nil, "secret", nil)
		reg.Pin(publisher, reader("event:read"))
		h = (&Server{DB: db, Modules: reg}).Routes()
	}
	open()
	defer func() { db.Close() }()
	call := func(m modules.Module, method, url, body string, want int) string {
		t.Helper()
		req := httptest.NewRequest(method, "/internal/"+url, strings.NewReader(body))
		req.Header.Set("X-Panel-Module", m.Name)
		req.Header.Set("X-Panel-Token", reg.Token(m.InstallationID()))
		w := httptest.NewRecorder()
		h.ServeHTTP(w, req)
		if w.Code != want {
			t.Fatalf("%s %s: %d %s", method, url, w.Code, w.Body.String())
		}
		return w.Body.String()
	}
	get := func(query string, want int) string {
		t.Helper()
		return call(reader(), "GET", "events"+query, "", want)
	}
	const post = `{"type":"build.done","schema_version":1,"data":{"count":9007199254740993}}`
	publish := func() store.ModuleEvent {
		t.Helper()
		var event store.ModuleEvent
		if err := json.Unmarshal([]byte(call(publisher, "POST", "events", post, 201)), &event); err != nil {
			t.Fatal(err)
		}
		return event
	}
	call(modules.Module{Name: "unknown"}, "GET", "events", "", 401)
	call(publisher, "GET", "events/types", "", 403)
	call(publisher, "GET", "events", "", 403)
	call(reader(), "POST", "events", post, 403)
	for _, bad := range []string{
		strings.Replace(post, "build.done", "other", 1), strings.Replace(post, ":1,", ":0,", 1),
		strings.Replace(post, "{", `{"source":"core",`, 1),
		`{"type":"build.done","schema_version":1,"data":[]}`,
		`{"type":"build.done","schema_version":1,"data":null}`,
		strings.Repeat(" ", 16384) + post,
	} {
		call(publisher, "POST", "events", bad, 400)
	}
	for _, q := range []string{"?cursor=-1", "?cursor=abc", "?cursor=1", "?wait=31", "?wait=-1"} {
		get(q, 400)
	}
	types := get("/types", 200)
	if !strings.Contains(types, "Build complete") || strings.Contains(types, "deploy.finished") {
		t.Fatal(types)
	}
	finish, _ := db.StartDeploy(store.DeployEvent{ServiceName: "demo", Source: "api"})
	finish("", "", errors.New("private failure"))
	finish("", "", errors.New("repeated"))
	if got := get("", 200); strings.TrimSpace(got) != `{"items":[],"cursor":1}` {
		t.Fatal(got)
	}
	reg.Pin(publisher, reader("event:read", "service:read"))
	if !strings.Contains(get("/types", 200), "deploy.finished") {
		t.Fatal("missing deployment type")
	}
	if got := get("", 200); !strings.Contains(got, `"status":"failed"`) || strings.Contains(got, "private") {
		t.Fatal(got)
	}
	first := publish()
	if first.ID != 2 || first.Source != "module:sender" || first.Time.IsZero() || string(first.Data) != `{"count":9007199254740993}` {
		t.Fatal(first)
	}
	page := get("?cursor=1", 200)
	if get("?cursor=1", 200) != page || !strings.Contains(page, `"cursor":2`) {
		t.Fatal(page)
	}
	call(reader(), "PUT", "settings", `{"cursor":2}`, 204)
	publish()
	if err := db.Close(); err != nil {
		t.Fatal(err)
	}
	open()
	var saved struct{ Cursor int64 }
	if err := json.Unmarshal([]byte(call(reader(), "GET", "settings", "", 200)), &saved); err != nil {
		t.Fatal(err)
	}
	got := get(fmt.Sprintf("?cursor=%d", saved.Cursor), 200)
	if saved.Cursor != 2 || strings.Contains(got, `"id":2`) || !strings.Contains(got, `"id":3`) {
		t.Fatal(got)
	}
	done, _ := db.StartDeploy(store.DeployEvent{ServiceName: "demo", Source: "api"})
	timer := time.AfterFunc(100*time.Millisecond, func() {
		reg.Pin(publisher, reader())
		done("", "", nil)
	})
	defer timer.Stop()
	get("?cursor=3&wait=3", 403)
	reg.Pin(publisher, reader("event:read"))
	_, err := db.Exec(`WITH RECURSIVE n(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM n WHERE i<1000)
		INSERT INTO module_events(source,type,schema_version,data) SELECT 'module:sender','build.done',1,'{}' FROM n`)
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(get("?cursor=3", 410), "cursor_expired") {
		t.Fatal("missing expiry code")
	}
	var batch store.EventPage
	if err := json.Unmarshal([]byte(get("", 200)), &batch); err != nil || len(batch.Items) != 64 || batch.Items[0].ID != 5 || batch.Cursor != 68 {
		t.Fatalf("retained page %v, %d items through %d", err, len(batch.Items), batch.Cursor)
	}
	if get("?cursor=4", 200) != get("", 200) {
		t.Fatal("last valid cursor lost")
	}
	published := make(chan error, 1)
	time.AfterFunc(100*time.Millisecond, func() {
		_, err := db.PublishModuleEvent(t.Context(), first)
		published <- err
	})
	start := time.Now()
	page = get("?cursor=1004&wait=5", 200)
	if err := <-published; err != nil || !strings.Contains(page, `"id":1005`) || time.Since(start) >= 5*time.Second {
		t.Fatalf("long poll failed: %v %s", err, page)
	}
	if got := get("?cursor=1005&wait=1", 200); strings.TrimSpace(got) != `{"items":[],"cursor":1005}` {
		t.Fatal(got)
	}
}
