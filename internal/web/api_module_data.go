package web

import (
	"context"
	"errors"
	"net/http"

	"github.com/danielgtaylor/huma/v2"

	"modularnost/internal/docker"
	"modularnost/internal/modules"
	"modularnost/internal/store"
)

type apiRetainedModule struct {
	Name      string `json:"name"`
	ServiceID string `json:"service_id"`
	Digest    string `json:"digest"`
	Catalog   bool   `json:"catalog"`
	TargetID  string `json:"target_id,omitempty"`
}

type retainedOutput struct {
	Body []apiRetainedModule `nullable:"false"`
}
type apiModuleDataAction struct {
	Action   string `json:"action" enum:"restore,purge"`
	Confirm  string `json:"confirm" doc:"Removed Swarm service ID"`
	TargetID string `json:"target_id,omitempty" doc:"Required for restore"`
}

// Check live Swarm services too: a missing manifest does not mean an uninstall.
func (s *Server) retainedModules(ctx context.Context) ([]apiRetainedModule, error) {
	owners, err := s.DB.ModuleOwners(ctx)
	if err != nil {
		return nil, backendProblem(500, "internal", err)
	}
	out := []apiRetainedModule{}
	if len(owners) == 0 {
		return out, nil
	}
	services, err := s.Docker.Services(ctx)
	if err != nil {
		return nil, backendProblem(502, "docker_unavailable", err)
	}
	live := map[string]docker.Service{}
	for _, sv := range services {
		live[sv.ID] = sv
	}
	for _, o := range owners {
		if _, ok := live[o.ServiceID]; ok {
			continue
		}
		item := apiRetainedModule{Name: o.Name, ServiceID: o.ServiceID, Digest: o.Digest, Catalog: o.Catalog}
		if m, ok := s.Modules.Get(ctx, o.Name); ok && m.OK() && o.Matches(m.StorageOwner()) {
			sv := live[m.ServiceID]
			_, catalog := sv.Labels[modules.LabelCatalogApproval]
			if sv.Labels[modules.LabelID] == o.Name && sv.Digest == o.Digest && catalog == o.Catalog {
				item.TargetID = m.ServiceID
			}
		}
		out = append(out, item)
	}
	return out, nil
}

func (s *Server) registerModuleData(api huma.API, admin huma.Middlewares) {
	const path = "/api/v1/module-data"
	huma.Register(api, huma.Operation{
		OperationID: "list-retained-modules", Method: http.MethodGet, Path: path,
		Summary: "List settings and secrets retained after module removal", Middlewares: admin, Security: signedIn,
	}, func(ctx context.Context, _ *struct{}) (*retainedOutput, error) {
		items, err := s.retainedModules(ctx)
		return &retainedOutput{Body: items}, err
	})
	huma.Register(api, huma.Operation{
		OperationID: "manage-module-data", Method: http.MethodPost, Path: path + "/{name}/{id}",
		Summary: "Restore or permanently delete a removed installation's panel data", DefaultStatus: http.StatusNoContent, Middlewares: admin, Security: signedIn,
	}, func(ctx context.Context, in *struct {
		Name string `path:"name"`
		ID   string `path:"id"`
		Body apiModuleDataAction
	}) (*struct{}, error) {
		if in.Body.Confirm != in.ID {
			return nil, problem(422, "confirmation_required", "Confirm the removed service ID")
		}
		s.moduleMu.Lock()
		defer s.moduleMu.Unlock()
		items, err := s.retainedModules(ctx)
		if err != nil {
			return nil, err
		}
		for _, item := range items {
			if item.Name != in.Name || item.ServiceID != in.ID {
				continue
			}
			source := store.ModuleOwner{Name: item.Name, ServiceID: item.ServiceID, Digest: item.Digest, Catalog: item.Catalog}
			switch in.Body.Action {
			case "restore":
				if item.TargetID == "" || item.TargetID != in.Body.TargetID {
					return nil, problem(409, "owner_mismatch", "Reinstall the same module and image before restoring")
				}
				target := source
				target.ServiceID = item.TargetID
				err = s.DB.RecoverModuleStorage(ctx, source, &target, s.ModuleEncryption)
			case "purge":
				if in.Body.TargetID != "" {
					return nil, problem(422, "invalid_input", "Purge does not accept a target")
				}
				err = s.DB.RecoverModuleStorage(ctx, source, nil, nil)
			default:
				return nil, problem(422, "invalid_input", "Unknown data action")
			}
			switch {
			case errors.Is(err, store.ErrModuleStorageConflict):
				return nil, problem(409, "storage_conflict", "The destination already has data or the source changed")
			case errors.Is(err, store.ErrModuleSecretUnavailable):
				return nil, problem(503, "secret_unavailable", "The original encryption key is required")
			case err != nil:
				return nil, backendProblem(500, "internal", err)
			}
			return nil, nil
		}
		return nil, problem(404, "not_found", "No retained data for this installation")
	})
}
