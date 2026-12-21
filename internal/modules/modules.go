// Package modules discovers module services and their manifests.
//
// A module is a separate service in Swarm, marked with labels:
//
//	panel.module=<id>
//	panel.module.port=<port>   (optional, defaults to 8080)
//
// The core talks to it over HTTP inside the overlay network; a module has no
// docker.sock and asks the core to act.
package modules

import (
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"log"
	"net/http"
	"path"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"sync"
	"time"
	"unicode"

	"modularnost/internal/docker"
	"modularnost/internal/store"
)

const (
	LabelID           = "panel.module"
	LabelPort         = "panel.module.port"
	LabelPullRegistry = "panel.module.pull-registry"
)

// ContractVersion is the manifest format this core understands.
const ContractVersion = 4

var moduleID = regexp.MustCompile(`^[a-z][a-z0-9-]{0,62}$`)

func ValidID(id string) bool { return moduleID.MatchString(id) }

func ValidPort(port string) bool {
	_, err := strconv.ParseUint(port, 10, 16)
	return err == nil && port[0] != '0'
}

type Permissions struct {
	Required []string `json:"required"`
	Optional []string `json:"optional"`
}

func (p Permissions) All() []string { return slices.Concat(p.Required, p.Optional) }

// The places a module may put something in. A slot the core does not know is
// ignored, so a newer module does not break an older core.
const (
	SlotNav            = "nav"
	SlotServiceTab     = "service.tab"
	SlotServicesAction = "services.action"
)

type Manifest struct {
	Events        []EventType    `json:"events,omitempty"`
	Contract      int            `json:"contract"`
	Name          string         `json:"name"`
	Version       string         `json:"version"`
	Contributions []Contribution `json:"contributions"`
	Description   string         `json:"description,omitempty"`
	Permissions   Permissions    `json:"permissions"`
}

type EventType struct {
	Type  string `json:"type"`
	Title string `json:"title"`
}

var eventName = regexp.MustCompile(`^[a-z][a-z0-9_-]*(\.[a-z][a-z0-9_-]*)*$`)

// Contribution is one thing a module adds to the panel.
type Contribution struct {
	Slot  string `json:"slot"`
	Title string `json:"title"`
	Path  string `json:"path"` // on the module's HTTP service
	// Role is the lowest role that may see this and reach its path.
	Role string `json:"role,omitempty"`
	// Match narrows a service.tab to services that carry all these labels.
	Match map[string]string `json:"match,omitempty"`
}

func ambiguousPath(p string) bool {
	return strings.ContainsAny(p, "?#\\%;") || strings.IndexFunc(p, unicode.IsControl) >= 0
}

func (p Permissions) contains(perm string) bool {
	return slices.Contains(p.Required, perm) || slices.Contains(p.Optional, perm)
}

func (p Permissions) validate() error {
	seen := map[string]bool{}
	for _, perm := range p.All() {
		if !catalogPerm.MatchString(perm) || seen[perm] {
			return fmt.Errorf("invalid or duplicate permission %q", perm)
		}
		seen[perm] = true
	}
	return nil
}

// validate skips unknown slots for compatibility and rejects the whole manifest
// if a contribution to a known slot is invalid.
func (m *Manifest) validate() error {
	switch {
	case m.Contract == 0:
		return fmt.Errorf(`the manifest has no "contract": %d, see docs/modules.md`, ContractVersion)
	case m.Contract != ContractVersion:
		return fmt.Errorf("the manifest is contract %d, this panel understands %d", m.Contract, ContractVersion)
	case strings.TrimSpace(m.Name) == "":
		return fmt.Errorf("manifest requires a display name")
	case strings.TrimSpace(m.Version) == "":
		return fmt.Errorf("manifest requires a version")
	}
	if err := m.Permissions.validate(); err != nil {
		return err
	}
	seen := make(map[string]bool)
	for _, event := range m.Events {
		if !eventName.MatchString(event.Type) || len(event.Type) > 96 || seen[event.Type] || strings.TrimSpace(event.Title) == "" {
			return fmt.Errorf("invalid or duplicate event declaration %q", event.Type)
		}
		seen[event.Type] = true
	}
	known := m.Contributions[:0]
	roles := make(map[string]string)
	for i, c := range m.Contributions {
		switch c.Slot {
		case SlotNav, SlotServiceTab, SlotServicesAction:
		default:
			continue
		}
		if strings.TrimSpace(c.Title) == "" {
			return fmt.Errorf("contribution %d (%s): no title", i, c.Slot)
		}
		if !strings.HasPrefix(c.Path, "/") || ambiguousPath(c.Path) || strings.Contains(c.Path+"/", "/../") {
			return fmt.Errorf("contribution %d (%s): path %q must start with / and contain only plain path segments", i, c.Slot, c.Path)
		}
		if !slices.Contains([]string{"", store.RoleViewer, store.RoleOperator, store.RoleAdmin}, c.Role) {
			return fmt.Errorf("contribution %d (%s): unknown role %q", i, c.Slot, c.Role)
		}
		if c.Role == "" {
			c.Role = store.RoleOperator
		}
		key := path.Clean(c.Path)
		if role, exists := roles[key]; exists && role != c.Role {
			return fmt.Errorf("contribution %d (%s): conflicting roles for path %q", i, c.Slot, key)
		}
		roles[key] = c.Role
		known = append(known, c)
	}
	m.Contributions = known
	return nil
}

// Contributions of one slot, in the order the module declared them.
func (m Module) In(slot string) []Contribution {
	var out []Contribution
	for _, c := range m.Manifest.Contributions {
		if c.Slot == slot {
			out = append(out, c)
		}
	}
	return out
}

// RoleFor is the lowest role that may reach path below the module's root: the
// longest declared path that is a prefix at a segment boundary wins, and what
// no contribution covers needs operator, as every module did before.
func (m Module) RoleFor(p string) string {
	p = path.Clean("/" + p)
	role, best := store.RoleOperator, -1
	for _, c := range m.Manifest.Contributions {
		root := strings.TrimSuffix(path.Clean(c.Path), "/")
		if (root == "" || p == root || strings.HasPrefix(p, root+"/")) && len(root) > best {
			role, best = c.Role, len(root)
		}
	}
	return role
}

// SignUser is how a module learns who is looking at its page without trusting
// a header anybody could add: an HMAC, keyed with the module's own token, over
// the user, the role, the time and the module's name.
func SignUser(token, module, user, role string, unix int64) string {
	mac := hmac.New(sha256.New, []byte(token))
	fmt.Fprintf(mac, "v1\n%s\n%s\n%d\n%s", user, role, unix, module)
	return hex.EncodeToString(mac.Sum(nil))
}

// What a module that does not answer is doing: a service that has not come up
// is not the same as one that came up and serves no manifest.
const (
	StateReady    = "ready"
	StateStarting = "starting" // fewer replicas running than wanted, nothing has failed
	StateFailed   = "failed"   // its tasks are rejected or fail: Err is Swarm's reason
	StateError    = "error"    // it runs, and the manifest could not be fetched
)

type Module struct {
	Name         string // from the label, not the manifest: labels are the routing truth
	Version      string
	Service      string // swarm service name
	BaseURL      string
	PullRegistry string
	Manifest     Manifest
	Requested    []string
	Approved     []string
	Pending      []string
	Granted      []string
	Denied       []string
	State        string
	Err          string // why it is not ready
	LabelError   string
	CatalogError string
	Digest       string
	ServiceID    string
	approval     *catalogApproval
}

// InstallationID survives task restarts but changes when Swarm recreates the service.
func (m Module) InstallationID() string {
	if m.ServiceID == "" {
		return m.Name
	}
	return m.Name + ":" + m.ServiceID
}

func (m Module) StorageOwner() store.ModuleOwner {
	return store.ModuleOwner{Name: m.Name, ServiceID: m.ServiceID, Digest: m.Digest, Catalog: m.CatalogManaged()}
}

func (m Module) OK() bool { return m.Err == "" }

// classify says why a module's manifest could not be fetched. failure is what
// Swarm reports for its tasks, and only matters while not all replicas run.
func classify(running, desired uint64, failure string, fetch error) (state, msg string) {
	switch {
	case running >= desired:
		return StateError, fetch.Error()
	case failure != "":
		return StateFailed, failure
	default:
		return StateStarting, fmt.Sprintf("starting (%d/%d)", running, desired)
	}
}

func (m Module) Has(perm string) bool {
	return slices.Contains(m.Granted, perm)
}

func (m Module) CatalogManaged() bool {
	return m.approval != nil || m.CatalogError != ""
}

type ApprovalReader interface {
	GetModuleApproval(context.Context, string) ([]string, error)
}

type Registry struct {
	dk        *docker.Client
	secret    []byte
	http      *http.Client
	approvals ApprovalReader

	mu         sync.Mutex
	pinned     []Module
	cached     []Module
	at         time.Time
	generation uint64
	refreshing *discoveryRefresh
}

const ttl = 15 * time.Second
const refreshGrace = 5 * time.Second
const maxManifestRequests = 8
const maxManifestBytes = 64 << 10

type discoveryRefresh struct {
	done       chan struct{}
	generation uint64
	err        error
}

func NewRegistry(dk *docker.Client, secret string, approvals ApprovalReader) *Registry {
	return &Registry{
		dk:        dk,
		secret:    []byte(secret),
		approvals: approvals,
		http: &http.Client{
			Timeout: 5 * time.Second,
			CheckRedirect: func(*http.Request, []*http.Request) error {
				return http.ErrUseLastResponse
			},
		},
	}
}

// Token derives a module credential in a separate domain from system services.
func (r *Registry) Token(module string) string {
	mac := hmac.New(sha256.New, r.secret)
	mac.Write([]byte("module:" + module))
	return hex.EncodeToString(mac.Sum(nil))
}

func (r *Registry) ValidToken(module, token string) bool {
	return hmac.Equal([]byte(r.Token(module)), []byte(token))
}

// List returns modules with their manifests. Cached in memory for a short TTL,
// never in the database (ADR 2).
func (r *Registry) List(ctx context.Context) ([]Module, error) {
	return r.list(ctx, false)
}

func (r *Registry) list(ctx context.Context, requireFresh bool) ([]Module, error) {
	for {
		if err := ctx.Err(); err != nil {
			return nil, err
		}
		r.mu.Lock()
		age := time.Since(r.at)
		flight := r.refreshing
		if age < ttl || (!requireFresh && flight != nil && age < ttl+refreshGrace) {
			cached := r.cached
			r.mu.Unlock()
			return cached, nil
		}
		if flight == nil {
			flight = &discoveryRefresh{done: make(chan struct{}), generation: r.generation}
			r.refreshing = flight
			pinned := r.pinned
			go r.refreshDiscovery(ctx, flight, pinned)
		}
		r.mu.Unlock()

		select {
		case <-ctx.Done():
			return nil, ctx.Err()
		case <-flight.done:
		}
		r.mu.Lock()
		current := flight.generation == r.generation
		r.mu.Unlock()
		if err := ctx.Err(); err != nil {
			return nil, err
		}
		if current && flight.err != nil {
			return nil, flight.err
		}
	}
}

func (r *Registry) refreshDiscovery(ctx context.Context, flight *discoveryRefresh, pinned []Module) {
	// Allow multiple batches of manifest requests within one refresh interval.
	ctx, cancel := context.WithTimeout(context.WithoutCancel(ctx), ttl)
	defer cancel()
	mods, err := r.discover(ctx, pinned)
	if err == nil {
		err = ctx.Err()
	}
	r.mu.Lock()
	if flight.generation == r.generation && err == nil {
		r.cached, r.at = mods, time.Now()
	}
	flight.err = err
	r.refreshing = nil
	close(flight.done)
	r.mu.Unlock()
}

func (r *Registry) discover(ctx context.Context, pinned []Module) ([]Module, error) {
	if pinned != nil {
		mods := slices.Clone(pinned)
		for i := range mods {
			r.loadPermissions(ctx, &mods[i])
		}
		return mods, nil
	}
	svcs, err := r.dk.ServicesWithLabel(ctx, LabelID)
	if err != nil {
		return nil, err
	}
	return r.discoverServices(ctx, svcs)
}

func (r *Registry) discoverServices(ctx context.Context, svcs []docker.Service) ([]Module, error) {
	names := make(map[string]int)
	for _, sv := range svcs {
		if id, ok := sv.Labels[LabelID]; ok {
			names[id]++
		}
	}
	mods := make([]Module, 0, len(svcs))
	var wg sync.WaitGroup
	slots := make(chan struct{}, maxManifestRequests)
	for _, sv := range svcs {
		name, ok := sv.Labels[LabelID]
		if !ok {
			continue
		}
		port := sv.Labels[LabelPort]
		if port == "" {
			port = "8080"
		}
		m := Module{
			Name:         name,
			Service:      sv.Name,
			PullRegistry: sv.Labels[LabelPullRegistry],
			ServiceID:    sv.ID,
			Digest:       sv.Digest,
		}
		if !ValidID(name) {
			m.LabelError = LabelID + " must match " + moduleID.String()
		} else if !ValidPort(port) {
			m.LabelError = LabelPort + " must be a decimal port in the range 1–65535 without leading zeros"
		}
		if m.LabelError != "" {
			m.State, m.Err = StateError, m.LabelError
			mods = append(mods, m)
			continue
		}
		m.BaseURL = "http://" + sv.Name + ":" + port
		if names[name] > 1 {
			m.State, m.Err = StateError, "multiple services use this module ID"
			mods = append(mods, m)
			continue
		}
		if approval, ok := sv.Labels[LabelCatalogApproval]; ok {
			if err := m.loadApproval(approval, sv.Image+"@"+sv.Digest); err != nil {
				m.State, m.Err = StateError, err.Error()
				m.CatalogError = err.Error()
				mods = append(mods, m)
				continue
			}
		}
		mods = append(mods, m)
		entry := &mods[len(mods)-1]
		select {
		case slots <- struct{}{}:
		case <-ctx.Done():
			wg.Wait()
			return nil, ctx.Err()
		}
		wg.Go(func() {
			defer func() { <-slots }()
			r.loadManifest(ctx, entry, sv)
			r.loadPermissions(ctx, entry)
		})
	}
	wg.Wait()
	slices.SortFunc(mods, func(a, b Module) int { return strings.Compare(a.Name, b.Name) })
	return mods, nil
}

// A catalog override only applies to this installation and approved image.
func (m Module) ApprovalKey() string {
	if m.approval != nil {
		return "catalog:" + m.ServiceID + ":" + m.Name + ":" + m.approval.Image
	}
	return strings.ToLower(m.InstallationID())
}

func (r *Registry) loadPermissions(ctx context.Context, m *Module) {
	p := m.Manifest.Permissions
	m.Requested = slices.Compact(slices.Sorted(slices.Values(p.All())))
	m.Granted, m.Pending, m.Denied = nil, nil, nil
	if r.approvals != nil {
		approved, err := r.approvals.GetModuleApproval(ctx, m.ApprovalKey())
		if err != nil {
			log.Printf("module %s: %v", m.Name, err)
			approved = []string{}
		}
		m.Approved = approved
	}
	// No override means the install approval covers required permissions only.
	if m.approval != nil && m.Approved == nil && m.OK() {
		m.Approved = slices.Sorted(slices.Values(p.Required))
	}
	for _, perm := range m.Requested {
		switch {
		case slices.Contains(m.Approved, perm) && (m.approval == nil || m.approval.Permissions.contains(perm)):
			m.Granted = append(m.Granted, perm)
		case slices.Contains(p.Required, perm):
			m.Pending = append(m.Pending, perm)
		default:
			m.Denied = append(m.Denied, perm)
		}
	}
}

func (r *Registry) loadManifest(ctx context.Context, m *Module, sv docker.Service) {
	if err := r.fetchManifest(ctx, m); err != nil {
		m.Manifest = Manifest{}
		var failure string
		if sv.Running < sv.Desired {
			failure, _ = r.dk.LastFailure(ctx, sv.ID)
		}
		m.State, m.Err = classify(sv.Running, sv.Desired, failure, err)
		if m.State != StateStarting {
			log.Printf("module %s: %s", m.Name, m.Err)
		}
	} else {
		m.State = StateReady
		m.Version = m.Manifest.Version
	}
}

func (r *Registry) fetchManifest(ctx context.Context, m *Module) error {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, m.BaseURL+"/manifest", nil)
	if err != nil {
		return err
	}
	// Discovery also hands the module its token, before any user request and
	// again on every refresh, so a restarted core repairs itself.
	req.Header.Set("X-Panel-Module", m.Name)
	req.Header.Set("X-Panel-Token", r.moduleToken(*m))
	resp, err := r.http.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return fmt.Errorf("/manifest returned %s", resp.Status)
	}
	body, err := io.ReadAll(io.LimitReader(resp.Body, maxManifestBytes+1))
	if err != nil {
		return fmt.Errorf("read the manifest: %w", err)
	}
	if len(body) > maxManifestBytes {
		return fmt.Errorf("the manifest is over %d bytes", maxManifestBytes)
	}
	if err := json.Unmarshal(body, &m.Manifest); err != nil {
		return fmt.Errorf("the manifest is not valid: %w", err)
	}
	if err := m.verifyApprovedManifest(); err != nil {
		m.CatalogError = err.Error()
		return err
	}
	return m.Manifest.validate()
}

// Refresh keeps discovery running with nobody watching, so scheduled modules
// get their token before the first page view.
func (r *Registry) Refresh(ctx context.Context) {
	for {
		if _, err := r.list(ctx, true); err != nil && ctx.Err() == nil {
			log.Printf("module discovery: %v", err)
		}
		select {
		case <-ctx.Done():
			return
		case <-time.After(ttl):
		}
	}
}

// Pin supplies discovered manifests to tests without asking Docker.
func (r *Registry) Pin(mods ...Module) {
	r.mu.Lock()
	r.generation++
	r.pinned = append([]Module{}, mods...)
	r.cached, r.at = r.pinned, time.Time{}
	r.mu.Unlock()
}

// Forget expires the cache but keeps the catalog token precheck available.
func (r *Registry) Forget() {
	r.mu.Lock()
	r.generation++
	r.at = time.Time{}
	r.mu.Unlock()
}

func (r *Registry) Get(ctx context.Context, name string) (Module, bool) {
	mods, err := r.list(ctx, true)
	if err != nil {
		return Module{}, false
	}
	for _, m := range mods {
		if m.Name == name {
			return m, true
		}
	}
	return Module{}, false
}
