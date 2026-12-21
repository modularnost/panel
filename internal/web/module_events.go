package web

import (
	"bytes"
	"encoding/json"
	"errors"
	"net/http"
	"slices"
	"strconv"
	"time"

	"modularnost/internal/modules"
	"modularnost/internal/store"
)

type visibleEventType struct {
	Source string `json:"source"`
	modules.EventType
}

func (s *Server) apiModuleEventTypes(w http.ResponseWriter, r *http.Request, m modules.Module) {
	w.Header().Set("Cache-Control", "no-store")
	publishers, err := s.Modules.List(r.Context())
	if err != nil {
		moduleBackendError(w, err)
		return
	}
	types := []visibleEventType{}
	if m.Has("service:read") {
		types = append(types, visibleEventType{"core", modules.EventType{Type: "deploy.finished", Title: "Deployment finished"}})
	}
	for _, p := range publishers {
		if p.OK() && p.Has("event:publish") {
			for _, t := range p.Manifest.Events {
				types = append(types, visibleEventType{"module:" + p.Name, t})
			}
		}
	}
	writeJSON(w, moduleList[visibleEventType]{Items: types})
}

func (s *Server) apiPublishEvent(w http.ResponseWriter, r *http.Request, m modules.Module) {
	var in struct {
		Type          string          `json:"type"`
		SchemaVersion int32           `json:"schema_version"`
		Data          json.RawMessage `json:"data"`
	}
	if !moduleBody(w, r, 16<<10, &in) {
		return
	}
	declared := slices.ContainsFunc(m.Manifest.Events, func(t modules.EventType) bool { return t.Type == in.Type })
	if !declared || in.SchemaVersion < 1 || !bytes.HasPrefix(bytes.TrimSpace(in.Data), []byte("{")) {
		writeAPIError(w, 400, "invalid_request", "Expected a declared type, positive schema_version and data object")
		return
	}
	event, err := s.DB.PublishModuleEvent(r.Context(), store.ModuleEvent{
		Source: "module:" + m.Name, Type: in.Type, SchemaVersion: in.SchemaVersion, Data: in.Data,
	})
	if err != nil {
		writeAPIError(w, 500, "storage_error", "Could not publish event")
		return
	}
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(http.StatusCreated)
	writeJSON(w, event)
}

func (s *Server) apiModuleEvents(w http.ResponseWriter, r *http.Request, m modules.Module) {
	w.Header().Set("Cache-Control", "no-store")
	q := r.URL.Query()
	cursor := int64(-1)
	var err error
	if q.Has("cursor") {
		cursor, err = strconv.ParseInt(q.Get("cursor"), 10, 64)
		if err != nil || cursor < 0 || len(q["cursor"]) != 1 {
			writeAPIError(w, 400, "invalid_request", "Invalid cursor")
			return
		}
	}
	var seconds int
	if q.Has("wait") {
		seconds, err = strconv.Atoi(q.Get("wait"))
		if err != nil || seconds < 0 || seconds > 30 || len(q["wait"]) != 1 {
			writeAPIError(w, 400, "invalid_request", "Expected wait in seconds from 0 to 30")
			return
		}
	}
	deadline := time.Now().Add(time.Duration(seconds) * time.Second)
	for {
		changed := s.DB.ModuleEventsChanged()
		page, err := s.DB.ModuleEvents(r.Context(), cursor, m.Has("service:read"))
		switch {
		case errors.Is(err, store.ErrCursorExpired):
			writeAPIError(w, 410, "cursor_expired", "Resume without cursor after resynchronizing")
			return
		case errors.Is(err, store.ErrFutureCursor):
			writeAPIError(w, 400, "invalid_request", "Cursor beyond the latest event")
			return
		case err != nil:
			writeAPIError(w, 500, "storage_error", "Could not read events")
			return
		}
		cursor = page.Cursor
		remaining := time.Until(deadline)
		if len(page.Items) > 0 || remaining <= 0 {
			writeJSON(w, page)
			return
		}
		select {
		case <-r.Context().Done():
			return
		case <-changed:
		case <-time.After(remaining):
		}
		current, ok := s.Modules.Authenticate(r.Context(), m.Name, r.Header.Get("X-Panel-Token"))
		if !ok || !current.Has("event:read") {
			writeAPIError(w, 403, "permission_denied", "Event access revoked")
			return
		}
		m = current
	}
}
