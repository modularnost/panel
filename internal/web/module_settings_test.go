package web

import (
	"bytes"
	"crypto/cipher"
	"log"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"modularnost/internal/modules"
	"modularnost/internal/store"
)

func TestModuleStorage(t *testing.T) {
	var logs bytes.Buffer
	defer log.SetOutput(log.Writer())
	log.SetOutput(&logs)
	path := t.TempDir() + "/panel.db"
	open := func() *store.DB {
		db, err := store.Open(path)
		if err != nil {
			t.Fatal(err)
		}
		return db
	}
	key := func(b byte) cipher.AEAD {
		c, err := store.ModuleCipher(bytes.Repeat([]byte{b}, 32))
		if err != nil {
			t.Fatal(err)
		}
		return c
	}
	db := open()
	defer func() { db.Close() }()
	s := &Server{DB: db, ModuleEncryption: key(1)}
	var h http.Handler
	install := func(id string) string {
		reg := modules.NewRegistry(nil, "panel", db)
		m := modules.Module{Name: "demo", ServiceID: id}
		reg.Pin(m)
		s.Modules = reg
		h = s.Routes()
		return reg.Token(m.InstallationID())
	}
	const settings = "/internal/settings"
	const secret = "/internal/secrets/telegram"
	const value = `{"value":"private-token"}`
	const doc = `{"enabled":true,"number":9007199254740993}`
	token := install("one")
	call := func(method, url, body string, status int) string {
		t.Helper()
		req := httptest.NewRequest(method, url, strings.NewReader(body))
		req.Header.Set("X-Panel-Module", "demo")
		req.Header.Set("X-Panel-Token", token)
		res := httptest.NewRecorder()
		h.ServeHTTP(res, req)
		if res.Code != status || res.Header().Get("Cache-Control") != "no-store" && status != 401 {
			t.Fatalf("%s %s: %d want %d", method, url, res.Code, status)
		}
		if status != 200 && strings.Contains(res.Body.String(), "private-token") {
			t.Fatal("secret in response")
		}
		return strings.TrimSpace(res.Body.String())
	}
	if call("GET", settings, "", 200) != "{}" {
		t.Fatal("initial settings")
	}
	call("PUT", settings, doc, 204)
	call("PUT", settings, `{"padding":"`+strings.Repeat("x", 64<<10)+`"}`, 400)
	for _, body := range []string{"null", "[]", "{", "{}{}"} {
		call("PUT", settings, body, 400)
	}
	call("PUT", secret, `{"value":"old"}`, 204)
	call("PUT", secret, value, 204)
	call("PUT", secret, `{"value":null}`, 400)
	call("PUT", secret+"%2Fother", value, 400)
	call("PUT", secret, `{"value":"private-token","extra":1}`, 400)
	call("GET", secret+"?module=other", "", 200)
	var sealed []byte
	if err := db.QueryRow("SELECT ciphertext FROM module_secrets").Scan(&sealed); err != nil || bytes.Contains(sealed, []byte("private-token")) {
		t.Fatal("missing or plaintext secret", err)
	}
	db.Close()
	db = open()
	s.DB = db
	replacement := install("two")
	call("GET", secret, "", 401)
	token = replacement
	call("GET", secret, "", 404)
	call("PUT", secret, `{"value":"independent"}`, 204)
	if call("GET", settings, "", 200) != "{}" {
		t.Fatal("inherited settings")
	}
	token = install("one")
	if call("GET", settings, "", 200) != doc {
		t.Fatal("settings changed")
	}
	for _, c := range []cipher.AEAD{nil, key(2)} {
		s.ModuleEncryption = c
		call("GET", secret, "", 503)
		call("PUT", secret, `{"value":"replace"}`, 503)
		call("DELETE", secret, "", 503)
	}
	s.ModuleEncryption = key(1)
	if call("GET", secret, "", 200) != value {
		t.Fatal("secret changed")
	}
	call("DELETE", secret, "", 204)
	call("GET", secret, "", 404)
	token = install("two")
	if call("GET", secret, "", 200) != `{"value":"independent"}` {
		t.Fatal("cross-installation deletion")
	}
	events, err := db.AuditEvents(t.Context(), 100, 0, store.AuditFilter{})
	if err != nil || len(events) == 0 {
		t.Fatal("missing audit events", err)
	}
	for _, event := range events {
		if strings.Contains(event.Route+event.Target, "private-token") || strings.Contains(event.Target, "telegram") {
			t.Fatal("secret in audit log")
		}
	}
	if strings.Contains(logs.String(), "private-token") {
		t.Fatal("secret in application log")
	}
}
