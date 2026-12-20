package modules

import (
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"slices"
	"strings"
)

const LabelCatalogApproval = "panel.module.catalog"

type catalogApproval struct {
	Name        string      `json:"name"`
	Contract    int         `json:"contract"`
	ID          string      `json:"id"`
	Image       string      `json:"image"`
	Version     string      `json:"version"`
	Permissions Permissions `json:"permissions"`
}

func (e CatalogEntry) ApprovalLabel() string {
	body, _ := json.Marshal(catalogApproval{
		ID: e.ID, Name: e.Name, Contract: e.Requires.Contract,
		Image: e.Install.Image, Version: e.Install.Version, Permissions: e.Permissions,
	})
	return string(body)
}

func (m *Module) loadApproval(raw, image string) error {
	var approval catalogApproval
	if err := json.Unmarshal([]byte(raw), &approval); err != nil || approval.Contract != ContractVersion || strings.TrimSpace(approval.Name) == "" ||
		approval.Permissions.Required == nil || approval.Permissions.Optional == nil || approval.Permissions.validate() != nil ||
		!catalogVersion.MatchString(approval.Version) || !catalogImage.MatchString(approval.Image) {
		return errors.New("invalid catalog approval")
	}
	if approval.ID != m.Name {
		return errors.New("module ID differs from the approved catalog entry")
	}
	if image != approval.Image {
		return errors.New("running image differs from the approved catalog image")
	}
	m.approval = &approval
	return nil
}

func (m Module) verifyApprovedManifest() error {
	a := m.approval
	if a == nil {
		return nil
	}
	if m.Manifest.Contract != a.Contract {
		return errors.New("manifest contract differs from the catalog")
	}
	if m.Manifest.Name != a.Name {
		return errors.New("manifest display name differs from the catalog")
	}
	if m.Manifest.Version != a.Version {
		return errors.New("manifest version differs from the catalog")
	}
	same := func(x, y []string) bool {
		return slices.Equal(slices.Sorted(slices.Values(x)), slices.Sorted(slices.Values(y)))
	}
	p := m.Manifest.Permissions
	if !same(p.Required, a.Permissions.Required) || !same(p.Optional, a.Permissions.Optional) {
		return errors.New("manifest permissions differ from the catalog")
	}
	return nil
}

func (r *Registry) moduleToken(m Module) string {
	if m.approval == nil {
		return r.Token(m.InstallationID())
	}
	mac := hmac.New(sha256.New, r.secret)
	fmt.Fprintf(mac, "catalog-module:%s:%s:%s", m.Name, m.ServiceID, m.approval.Image)
	return hex.EncodeToString(mac.Sum(nil))
}

func (r *Registry) Authenticate(ctx context.Context, name, token string) (Module, bool) {
	if !r.ValidToken(name, token) {
		r.mu.Lock()
		cached := slices.ContainsFunc(r.cached, func(m Module) bool {
			return m.Name == name && hmac.Equal([]byte(r.moduleToken(m)), []byte(token))
		})
		r.mu.Unlock()
		if !cached {
			return Module{}, false
		}
	}
	m, ok := r.Get(ctx, name)
	return m, ok && m.OK() && hmac.Equal([]byte(r.moduleToken(m)), []byte(token))
}
