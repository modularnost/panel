package web

import (
	"bytes"
	"database/sql"
	"encoding/json"
	"errors"
	"net/http"
	"regexp"

	"modularnost/internal/modules"
	"modularnost/internal/store"
)

func moduleStorageAvailable(w http.ResponseWriter, m modules.Module) bool {
	w.Header().Set("Cache-Control", "no-store")
	if m.ServiceID == "" {
		writeAPIError(w, 503, "installation_unavailable", "Missing module installation ID")
		return false
	}
	return true
}

func (s *Server) apiModuleSettings(w http.ResponseWriter, r *http.Request, m modules.Module) {
	if !moduleStorageAvailable(w, m) {
		return
	}
	id := m.InstallationID()
	if r.Method == http.MethodPut {
		var doc json.RawMessage
		if !moduleBody(w, r, 64<<10, &doc) {
			return
		}
		if !bytes.HasPrefix(bytes.TrimSpace(doc), []byte("{")) {
			writeAPIError(w, 400, "invalid_request", "Expected a JSON settings object")
			return
		}
		if err := s.DB.SaveModuleSettings(r.Context(), m.StorageOwner(), doc); err != nil {
			writeAPIError(w, 500, "storage_error", "Could not save settings")
			return
		}
		w.WriteHeader(http.StatusNoContent)
		return
	}
	doc, err := s.DB.ModuleSettings(r.Context(), id)
	if err != nil {
		writeAPIError(w, 500, "storage_error", "Could not read settings")
		return
	}
	writeJSON(w, doc)
}

var moduleSecretName = regexp.MustCompile(`^[a-zA-Z0-9_][a-zA-Z0-9_.-]{0,127}$`)

func (s *Server) apiModuleSecret(w http.ResponseWriter, r *http.Request, m modules.Module) {
	if !moduleStorageAvailable(w, m) {
		return
	}
	id, name := m.InstallationID(), r.PathValue("secret")
	if !moduleSecretName.MatchString(name) {
		writeAPIError(w, 400, "invalid_request", "Invalid secret name")
		return
	}
	var value string
	var err error
	switch r.Method {
	case http.MethodPut:
		var in struct {
			Value *string `json:"value"`
		}
		if !moduleBody(w, r, 64<<10, &in) {
			return
		}
		if in.Value == nil {
			writeAPIError(w, 400, "invalid_request", "Expected a string value")
			return
		}
		err = s.DB.SetModuleSecret(r.Context(), m.StorageOwner(), name, in.Value, s.ModuleEncryption)
	case http.MethodDelete:
		err = s.DB.SetModuleSecret(r.Context(), m.StorageOwner(), name, nil, s.ModuleEncryption)
	default:
		value, err = s.DB.ModuleSecret(r.Context(), id, name, s.ModuleEncryption)
	}
	switch {
	case errors.Is(err, sql.ErrNoRows):
		writeAPIError(w, 404, "not_found", "Secret not found")
	case errors.Is(err, store.ErrModuleSecretUnavailable):
		writeAPIError(w, 503, "secret_unavailable", "Secret encryption unavailable")
	case err != nil:
		writeAPIError(w, 500, "storage_error", "Could not access secret")
	case r.Method == http.MethodPut || r.Method == http.MethodDelete:
		w.WriteHeader(http.StatusNoContent)
	default:
		writeJSON(w, map[string]string{"value": value})
	}
}
