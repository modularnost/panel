package web

import (
	"cmp"
	"context"
	"encoding/json"
	"errors"
	"io"
	"maps"
	"net"
	"net/http"
	"net/url"
	"regexp"
	"slices"
	"strconv"
	"strings"

	"github.com/moby/moby/api/types/mount"

	"modularnost/internal/docker"
	"modularnost/internal/modules"
	"modularnost/internal/store"
)

// moduleAuth admits only a module with a valid token and the required permission.
func (s *Server) moduleAuth(perm string, next func(http.ResponseWriter, *http.Request, modules.Module)) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		name, token := r.Header.Get("X-Panel-Module"), r.Header.Get("X-Panel-Token")
		if name == "" || token == "" {
			writeAPIError(w, 401, "unauthorized", "Missing module credentials")
			return
		}
		m, ok := s.Modules.Authenticate(r.Context(), name, token)
		if !ok {
			writeAPIError(w, 401, "unauthorized", "Invalid module credentials")
			return
		}
		setAuditActor(r, m.Name, "module")
		if perm != "" && !m.Has(perm) {
			writeAPIError(w, 403, "permission_denied", "Permission "+perm+" not granted")
			return
		}
		next(w, r, m)
	}
}

func (s *Server) apiModuleSelf(w http.ResponseWriter, _ *http.Request, m modules.Module) {
	w.Header().Set("Cache-Control", "no-store")
	writeJSON(w, map[string]any{
		"id": m.Name, "contract": modules.ContractVersion,
		"permissions": map[string][]string{
			"granted": append([]string{}, m.Granted...),
			"pending": append([]string{}, m.Pending...),
			"denied":  append([]string{}, m.Denied...),
		},
	})
}

func writeJSON(w http.ResponseWriter, v any) {
	w.Header().Set("Content-Type", "application/json")
	json.NewEncoder(w).Encode(v)
}

type moduleList[T any] struct {
	Items []T `json:"items"`
}

func moduleBackendError(w http.ResponseWriter, err error) {
	writeAPIError(w, http.StatusBadGateway, "docker_error", backendMessage("docker_error", err))
}

func moduleBody(w http.ResponseWriter, r *http.Request, limit int64, dst any) bool {
	dec := json.NewDecoder(http.MaxBytesReader(w, r.Body, limit))
	dec.DisallowUnknownFields()
	if dec.Decode(dst) != nil || dec.Decode(new(any)) != io.EOF {
		writeAPIError(w, 400, "invalid_request", "Expected one JSON object with the documented fields")
		return false
	}
	return true
}

func (s *Server) moduleServiceByID(w http.ResponseWriter, r *http.Request) (docker.Service, bool) {
	sv, ok, err := s.findService(r.Context(), r.PathValue("id"))
	if err != nil {
		moduleBackendError(w, err)
		return docker.Service{}, false
	}
	if !ok {
		writeAPIError(w, 404, "not_found", "Service not found")
	}
	return sv, ok
}

func (s *Server) apiModuleService(w http.ResponseWriter, r *http.Request, _ modules.Module) {
	if sv, ok := s.moduleServiceByID(w, r); ok {
		writeJSON(w, toAPIService(sv, true))
	}
}

func (s *Server) apiServices(w http.ResponseWriter, r *http.Request, _ modules.Module) {
	svcs, err := s.Docker.Services(r.Context())
	if err != nil {
		moduleBackendError(w, err)
		return
	}
	items := make([]apiService, 0, len(svcs))
	for _, sv := range svcs {
		items = append(items, toAPIService(sv, false))
	}
	writeJSON(w, moduleList[apiService]{items})
}

type moduleTaskStats struct {
	Node       string  `json:"node"`
	Service    string  `json:"service"`
	Stack      string  `json:"stack"`
	Slot       int     `json:"slot"`
	CPU        float64 `json:"cpu"`
	Mem        uint64  `json:"mem"`
	MemLimit   uint64  `json:"mem_limit"`
	NetRX      uint64  `json:"net_rx"`
	NetTX      uint64  `json:"net_tx"`
	BlockRead  uint64  `json:"block_read"`
	BlockWrite uint64  `json:"block_write"`
	Err        string  `json:"err,omitempty"`
	Partial    bool    `json:"partial,omitempty"`
}

func (s *Server) apiStats(w http.ResponseWriter, r *http.Request, m modules.Module) {
	// An optional ?service= narrows it to one service.
	stats, err := s.Metrics.Stats(r.Context(), r.FormValue("service"))
	if err != nil {
		writeAPIError(w, http.StatusBadGateway, "metrics_unavailable", backendMessage("metrics_unavailable", err))
		return
	}
	if r.FormValue("page_interest") == "1" {
		hint := "none"
		if paths := s.Pages.WatchedPaths(m.Name); len(paths) > 0 {
			hint = url.Values{"path": paths}.Encode()
		}
		w.Header().Set("Cache-Control", "no-store")
		w.Header().Set("X-Panel-Watched-Pages", hint)
	}
	items := make([]moduleTaskStats, 0, len(stats))
	for _, st := range stats {
		items = append(items, moduleTaskStats(st))
	}
	writeJSON(w, moduleList[moduleTaskStats]{items})
}

func (s *Server) apiUpdateService(w http.ResponseWriter, r *http.Request, m modules.Module) {
	s.deployModuleService(w, r, m, "")
}

// labelOwner marks a service a module created: only that module may move it to
// another image, and a module cannot set it (or any panel.* label) itself.
const labelOwner = "panel.owner"

type moduleService struct {
	Name     string            `json:"name"`
	Image    string            `json:"image"`
	Env      []string          `json:"env"`
	Labels   map[string]string `json:"labels"`
	Replicas uint64            `json:"replicas"`
}

func validateModuleServiceLabels(name string, labels map[string]string) error {
	name = strings.ToLower(name)
	for key := range labels {
		if strings.HasPrefix(key, "panel.") {
			return errors.New("labels: panel.* is the panel's, got " + strconv.Quote(key))
		}
		if label, ok := strings.CutPrefix(strings.ToLower(key), "traefik."); ok && !moduleTraefikLabelAllowed(name, label) {
			return errors.New("labels: reserved label " + strconv.Quote(key))
		}
	}
	return nil
}

func moduleTraefikLabelAllowed(name, label string) bool {
	switch label {
	case "enable", "swarm.network", "docker.network", "swarm.lbswarm", "docker.lbswarm":
		return true
	}
	path, ok := strings.CutPrefix(label, "http.")
	if !ok {
		return false
	}
	kind, path, _ := strings.Cut(path, ".")
	resource, field, ok := strings.Cut(path, ".")
	if !ok || field == "" || (resource != name && !strings.HasPrefix(resource, name+"-")) {
		return false
	}
	switch kind {
	case "routers":
		return field != "priority"
	case "services", "middlewares":
		return true
	default:
		return false
	}
}

func (m moduleService) validate() error {
	if !docker.ValidName(m.Name) {
		return errors.New("name: letters, digits, dot, dash and underscore only")
	}
	if strings.TrimSpace(m.Image) == "" {
		return errors.New("image is required")
	}
	if err := validateModuleServiceLabels(m.Name, m.Labels); err != nil {
		return err
	}
	for _, e := range m.Env {
		if !envRe.MatchString(e) {
			return errors.New("env: each entry must be KEY=value")
		}
	}
	return nil
}

// apiCreateService runs a service for a module on the panel's network. It
// publishes no port: traffic comes in through the labels, by Traefik.
func (s *Server) apiCreateService(w http.ResponseWriter, r *http.Request, m modules.Module) {
	var in moduleService
	if !moduleBody(w, r, 64<<10, &in) {
		return
	}
	if err := in.validate(); err != nil {
		writeAPIError(w, 400, "validation_failed", err.Error())
		return
	}
	self, _ := s.Docker.Self(r.Context())
	if self.Network == "" {
		writeAPIError(w, 502, "network_unavailable", "The panel does not know its network")
		return
	}
	labels := maps.Clone(in.Labels)
	if labels == nil {
		labels = map[string]string{}
	}
	labels[labelOwner] = m.Name
	image := strings.TrimSpace(in.Image)
	auth, err := s.encodeRegistryAuth(m.PullRegistry, image)
	if err != nil {
		moduleBackendError(w, err)
		return
	}

	finish, _ := s.DB.StartDeploy(store.DeployEvent{
		ServiceName: in.Name, Source: "module", TriggeredBy: "module:" + m.Name,
	})
	deployCtx, cancel := deployContext(r.Context())
	defer cancel()
	id, err := s.Docker.CreateService(deployCtx, docker.NewService{
		Name: in.Name, Image: image, Replicas: in.Replicas,
		Env: in.Env, Networks: []string{self.Network}, Labels: labels, RegistryAuth: auth,
	})
	finish("", "", err)
	if err != nil {
		moduleBackendError(w, err)
		return
	}
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(http.StatusCreated)
	writeJSON(w, map[string]string{"id": id, "name": in.Name})
}

var tagRe = regexp.MustCompile(`^[A-Za-z0-9_][A-Za-z0-9_.-]{0,127}$`)

// apiSetServiceImage moves a service the module created to another tag of its
// image, a new service version being a new tag.
func (s *Server) apiSetServiceImage(w http.ResponseWriter, r *http.Request, m modules.Module) {
	var in struct {
		Tag string `json:"tag"`
	}
	if !moduleBody(w, r, 4<<10, &in) {
		return
	}
	if !tagRe.MatchString(in.Tag) {
		writeAPIError(w, 400, "validation_failed", "Invalid image tag")
		return
	}
	s.deployModuleService(w, r, m, in.Tag)
}

func (s *Server) deployModuleService(w http.ResponseWriter, r *http.Request, m modules.Module, tag string) {
	sv, ok := s.moduleServiceByID(w, r)
	if !ok {
		return
	}
	forbidden := errors.New("service was not created by this module")
	if tag != "" && sv.Labels[labelOwner] != m.Name {
		writeAPIError(w, 403, "resource_forbidden", forbidden.Error())
		return
	}
	finish, _ := s.DB.StartDeploy(store.DeployEvent{ServiceName: sv.Name, StackName: sv.Stack, Source: "module", TriggeredBy: "module:" + m.Name})
	ctx, cancel := deployContext(r.Context())
	defer cancel()
	d, err := s.Docker.DeployByID(ctx, sv.ID, tag, func(image string, labels map[string]string) (string, error) {
		if tag == "" {
			return "", nil
		}
		if labels[labelOwner] != m.Name {
			return "", forbidden
		}
		return s.encodeRegistryAuth(m.PullRegistry, image)
	})
	finish(d.OldDigest, d.NewDigest, err)
	logWarnings(d)
	switch {
	case errors.Is(err, docker.ErrServiceGone):
		writeAPIError(w, 404, "not_found", "Service not found")
	case errors.Is(err, forbidden):
		writeAPIError(w, 403, "resource_forbidden", forbidden.Error())
	case err != nil:
		moduleBackendError(w, err)
	default:
		writeJSON(w, struct {
			ID string `json:"id"`
			apiRedeploy
		}{sv.ID, apiRedeploy{Service: sv.Name, OldDigest: d.OldDigest, NewDigest: d.NewDigest, Warnings: append([]string{}, d.Warnings...)}})
	}
}

type moduleInstall struct {
	Name, Image, Port, Service, Network string
	Env                                 []string
}

var envRe = regexp.MustCompile(`^[A-Za-z_][A-Za-z0-9_]*=`)

// validate refuses what would end up in a label, a service name or the
// environment of a new service.
func (m moduleInstall) validate() error {
	if !modules.ValidID(m.Name) {
		return errors.New("name: start with a lowercase letter and use up to 63 lowercase letters, digits or hyphens")
	}
	if strings.TrimSpace(m.Image) == "" {
		return errors.New("image is required")
	}
	if m.Port != "" {
		if !modules.ValidPort(m.Port) {
			return errors.New("port: a number from 1 to 65535")
		}
	}
	if m.Service != "" && !docker.ValidName(m.Service) {
		return errors.New("service: letters, digits, dot, dash and underscore only")
	}
	if m.Network != "" && !docker.ValidName(m.Network) {
		return errors.New("network: letters, digits, dot, dash and underscore only")
	}
	for _, e := range m.Env {
		if strings.HasPrefix(e, "PANEL_MODULE_NAME=") {
			return errors.New("PANEL_MODULE_NAME is set from the module ID")
		}
		if !envRe.MatchString(e) {
			return errors.New("env: each entry is KEY=value, got " + strconv.Quote(e))
		}
	}
	return nil
}

// corePort is the port of a listen address such as ":9000"; 8080 when it has none.
func corePort(addr string) string {
	_, port, _ := net.SplitHostPort(addr)
	return cmp.Or(port, "8080")
}

var errModuleExists = errors.New("a module with this ID is already installed")
var errModuleStorage = errors.New("the module storage node is unavailable")

// deployModule creates the service with the labels the panel uses for discovery
// and supplies the overlay network and the core's address when available.
func (s *Server) deployModule(ctx context.Context, m moduleInstall, registryHost, auth string, entry *modules.CatalogEntry, selection *catalogVolumeSelection) (string, error) {
	m.Name, m.Image = strings.TrimSpace(m.Name), strings.TrimSpace(m.Image)
	m.Port, m.Service = strings.TrimSpace(m.Port), strings.TrimSpace(m.Service)
	m.Network = strings.TrimSpace(m.Network)
	if err := m.validate(); err != nil {
		return "", err
	}

	s.moduleMu.Lock()
	defer s.moduleMu.Unlock()
	services, err := s.Docker.Services(ctx)
	if err != nil {
		return "", err
	}
	for _, service := range services {
		if service.Labels[modules.LabelID] == m.Name {
			return "", errModuleExists
		}
	}
	self, err := s.Docker.Self(ctx)
	if entry != nil && (err != nil || self.Service == "" || self.Network == "") {
		return "", errors.New("the panel could not resolve its Swarm network")
	}
	env := append(slices.Clone(m.Env), "PANEL_MODULE_NAME="+m.Name)
	if self.Service != "" {
		env = append(env, "PANEL_CORE_URL=http://"+net.JoinHostPort(self.Service, corePort(s.Addr)))
	}
	labels := map[string]string{
		modules.LabelID:   m.Name,
		modules.LabelPort: cmp.Or(m.Port, "8080"),
	}
	if registryHost != "" {
		labels[registryLabel] = registryHost
	}
	service := cmp.Or(m.Service, m.Name+"_module")
	if m.Service == "" && len(service) > 63 {
		service = m.Name
	}
	spec := docker.NewService{
		Name:         service,
		Image:        m.Image,
		Replicas:     1,
		Env:          env,
		Networks:     []string{cmp.Or(m.Network, self.Network)},
		Labels:       labels,
		RegistryAuth: auth,
	}
	if entry != nil {
		labels[modules.LabelCatalogApproval] = entry.ApprovalLabel()
		if volume := entry.Install.DataVolume; volume != nil {
			s.volumeMu.Lock()
			defer s.volumeMu.Unlock()
			name := strings.ToLower(m.Name)
			node, source, err := s.ensureModuleVolume(ctx, name, moduleVolumeName(name), selection)
			if err != nil {
				return "", err
			}
			spec.NodeID = node
			spec.Mounts = []mount.Mount{{Type: mount.TypeVolume, Source: source, Target: volume.MountPath}}
		}
	}
	deployCtx, cancel := deployContext(ctx)
	defer cancel()
	_, err = s.Docker.CreateService(deployCtx, spec)
	if err != nil {
		return "", err
	}
	// The module is not up yet, but the list must stop showing the old state.
	s.Modules.Forget()
	return service, nil
}
