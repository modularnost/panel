package web

import (
	"context"
	"log"
	"net/http"
	"strings"
	"sync"

	"github.com/danielgtaylor/huma/v2"

	"modularnost/internal/docker"
	"modularnost/internal/store"
)

type apiStackResult struct {
	Name     string `json:"name"`
	Output   string `json:"output,omitempty" doc:"What docker stack deploy printed"`
	Revision string `json:"revision,omitempty" doc:"Revision of the saved Compose configuration"`
}

type apiStackCompose struct {
	Compose          string  `json:"compose" doc:"The compose file; services missing from it are removed"`
	Environment      *string `json:"environment,omitempty" doc:"Compose variables, one NAME=value per line; omit to keep saved values, or send an empty string to clear them"`
	RegistryHost     *string `json:"registry_host,omitempty" maxLength:"255" doc:"Saved registry host; omit to keep the current selection, or send an empty string to clear it"`
	ExpectedRevision *string `json:"expected_revision,omitempty" doc:"Expected current revision when updating an existing managed stack"`
}

type stackResultOutput struct{ Body apiStackResult }

type stackLock struct {
	mu   sync.Mutex
	refs int
}

func (s *Server) lockStack(name string) func() {
	s.stackMu.Lock()
	if s.stackLocks == nil {
		s.stackLocks = make(map[string]*stackLock)
	}
	lock := s.stackLocks[name]
	if lock == nil {
		lock = &stackLock{}
		s.stackLocks[name] = lock
	}
	lock.refs++
	s.stackMu.Unlock()

	lock.mu.Lock()
	return func() {
		lock.mu.Unlock()
		s.stackMu.Lock()
		lock.refs--
		if lock.refs == 0 {
			delete(s.stackLocks, name)
		}
		s.stackMu.Unlock()
	}
}

// deployManagedStack deploys a managed stack and persists its Compose state under
// the stack lock, finishing the deploy event only after SaveStack succeeds.
func (s *Server) deployManagedStack(ctx context.Context, stored store.Stack, triggeredBy string) (string, error) {
	values, err := docker.ParseStackEnvironment(stored.Environment)
	if err != nil {
		return "", problem(http.StatusUnprocessableEntity, "invalid_input", err.Error())
	}
	auth, err := s.registryCredentials(stored.RegistryHost)
	if err != nil {
		return "", err
	}
	stored.UpdatedBy = triggeredBy
	finish, _ := s.DB.StartDeploy(store.DeployEvent{
		StackName: stored.Name, Source: "api", TriggeredBy: triggeredBy,
	})
	deployCtx, cancel := deployContext(ctx)
	defer cancel()
	out, err := s.Docker.DeployStack(deployCtx, stored.Name, stored.Compose, values, auth)
	if err != nil {
		finish("", "", err)
		return "", backendProblem(http.StatusBadGateway, "deploy_failed", err)
	}
	if err := s.DB.SaveStack(stored); err != nil {
		finish("", "", err)
		log.Printf("save stack %q after deploy: %v", stored.Name, err)
		return "", problem(http.StatusInternalServerError, "stack_save_failed", "Stack was deployed to Swarm, but saving its Compose configuration failed; redeploying may use the previous configuration.")
	}
	finish("", "", nil)
	return out, nil
}

func (s *Server) registerStackActions(api huma.API) {
	operator := s.humaAuth(api, store.RoleOperator)
	admin := s.humaAuth(api, store.RoleAdmin)

	type deployInput struct {
		Name string `path:"name"`
		Body apiStackCompose
	}
	registerDeploy := func(method, operation, summary string) {
		huma.Register(api, huma.Operation{
			OperationID: operation, Method: method, Path: "/api/v1/stacks/{name}",
			Summary: summary, Middlewares: admin, Security: signedIn,
		}, func(ctx context.Context, in *deployInput) (*stackResultOutput, error) {
			if !docker.ValidName(in.Name) {
				return nil, problem(http.StatusUnprocessableEntity, "invalid_input", "name: letters, digits, dot, dash and underscore only")
			}
			if strings.TrimSpace(in.Body.Compose) == "" {
				return nil, problem(http.StatusUnprocessableEntity, "invalid_input", "compose: the file is empty")
			}
			defer s.lockStack(in.Name)()
			stored, exists, err := s.DB.Stack(in.Name)
			if err != nil {
				return nil, backendProblem(http.StatusInternalServerError, "internal", err)
			}
			if method == http.MethodPost {
				if !exists {
					exists, err = s.Docker.StackExists(ctx, in.Name)
					if err != nil {
						return nil, backendProblem(http.StatusBadGateway, "docker_unavailable", err)
					}
				}
				if exists {
					return nil, problem(http.StatusConflict, "stack_exists", "A stack with this name already exists. Choose another name.")
				}
			} else if in.Body.ExpectedRevision != nil {
				currentRevision := ""
				if exists {
					currentRevision = stackRevision(stored)
				}
				if currentRevision != *in.Body.ExpectedRevision {
					return nil, problem(http.StatusConflict, "stack_conflict", "Stack configuration changed on the server. Reload and review before saving.")
				}
			}
			stored.Name, stored.Compose = in.Name, in.Body.Compose
			if in.Body.Environment != nil {
				stored.Environment = *in.Body.Environment
			}
			if in.Body.RegistryHost != nil {
				stored.RegistryHost = *in.Body.RegistryHost
			}
			me, _ := ctx.Value(ctxKey{}).(store.User)
			out, err := s.deployManagedStack(ctx, stored, me.Username)
			if err != nil {
				return nil, err
			}
			return &stackResultOutput{Body: apiStackResult{Name: in.Name, Output: out, Revision: stackRevision(stored)}}, nil
		})
	}
	registerDeploy(http.MethodPost, "create-stack", "Create a stack only if its name is unused")
	registerDeploy(http.MethodPut, "deploy-stack", "Create a stack or update it from a compose file, and keep the file")

	huma.Register(api, huma.Operation{
		OperationID: "redeploy-stack", Method: http.MethodPost, Path: "/api/v1/stacks/{name}/redeploy",
		Summary:     "Deploy the stored compose file again, or force-update the services of an adopted stack",
		Middlewares: operator, Security: signedIn,
	}, func(ctx context.Context, in *struct {
		Name string `path:"name"`
	}) (*stackResultOutput, error) {
		defer s.lockStack(in.Name)()
		st, ok, err := s.DB.Stack(in.Name)
		if err != nil {
			return nil, backendProblem(http.StatusInternalServerError, "internal", err)
		}
		me, _ := ctx.Value(ctxKey{}).(store.User)
		finish, _ := s.DB.StartDeploy(store.DeployEvent{
			StackName: in.Name, Source: "api", TriggeredBy: me.Username})
		deployCtx, cancel := deployContext(ctx)
		defer cancel()

		var out string
		if ok {
			auth, authErr := s.registryCredentials(st.RegistryHost)
			err = authErr
			if err == nil {
				var values map[string]string
				values, err = docker.ParseStackEnvironment(st.Environment)
				if err == nil {
					out, err = s.Docker.DeployStack(deployCtx, in.Name, st.Compose, values, auth)
				}
			}
		} else {
			var done []docker.Deploy
			done, err = s.Docker.RedeployStack(deployCtx, in.Name, s.serviceRegistryAuth)
			logWarnings(done...)
		}
		finish("", "", err)
		if err != nil {
			return nil, backendProblem(http.StatusBadGateway, "deploy_failed", err)
		}
		return &stackResultOutput{Body: apiStackResult{Name: in.Name, Output: out}}, nil
	})

	huma.Register(api, huma.Operation{
		OperationID: "delete-stack", Method: http.MethodDelete, Path: "/api/v1/stacks/{name}",
		Summary: "Remove every service of the stack and forget its compose file", DefaultStatus: http.StatusNoContent,
		Middlewares: admin, Security: signedIn,
	}, func(ctx context.Context, in *struct {
		Name string `path:"name"`
	}) (*struct{}, error) {
		defer s.lockStack(in.Name)()
		svcs, err := s.Docker.Services(ctx)
		if err != nil {
			return nil, backendProblem(http.StatusBadGateway, "docker_unavailable", err)
		}
		live := false
		for _, sv := range svcs {
			live = live || sv.Stack == in.Name
		}
		_, stored, err := s.DB.Stack(in.Name)
		if err != nil {
			return nil, backendProblem(http.StatusInternalServerError, "internal", err)
		}
		if !live && !stored {
			return nil, problem(http.StatusNotFound, "not_found", "no such stack")
		}
		if live {
			if err := s.Docker.RemoveStack(ctx, in.Name); err != nil {
				return nil, backendProblem(http.StatusBadGateway, "docker_error", err)
			}
		}
		if err := s.DB.DeleteStack(in.Name); err != nil {
			return nil, backendProblem(http.StatusInternalServerError, "internal", err)
		}
		return nil, nil
	})
}
