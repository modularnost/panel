package web

import (
	"context"
	"net/http"
	"strings"
	"time"

	"github.com/danielgtaylor/huma/v2"

	"modularnost/internal/store"
)

var auditActions = map[string]string{
	"POST " + hookRoute:                                 "Trigger webhook",
	"POST /internal/services/{name}/update":             "Update service",
	"POST /internal/firewall/applied":                   "Report firewall status",
	"POST /api/v1/auth/login":                           "Sign in",
	"POST /api/v1/auth/logout":                          "Sign out",
	"POST /api/v1/configs":                              "Create config",
	"DELETE /api/v1/configs/{id}":                       "Delete config",
	"DELETE /api/v1/firewall/peers":                     "Remove firewall peer",
	"POST /api/v1/firewall/peers":                       "Allow firewall peer",
	"DELETE /api/v1/firewall/ports":                     "Close port",
	"POST /api/v1/firewall/ports":                       "Open port",
	"POST /api/v1/module-catalog/refresh":               "Refresh module catalog",
	"POST /api/v1/module-catalog/{id}/builder":          "Install builder",
	"POST /api/v1/module-catalog/{id}/install":          "Install module",
	"POST /api/v1/module-catalog/{id}/preflight":        "Check module requirements",
	"PUT /api/v1/module-catalog/{id}/registry":          "Provision registry",
	"POST /api/v1/module-catalog/{id}/registry/verify":  "Verify registry",
	"POST /api/v1/modules":                              "Deploy module",
	"DELETE /api/v1/modules/{name}":                     "Remove module",
	"POST /api/v1/modules/{name}/action":                "Run module action",
	"DELETE /api/v1/modules/{name}/permissions":         "Revoke module permissions",
	"PUT /api/v1/modules/{name}/permissions":            "Update module permissions",
	"POST /api/v1/network-nodes/{node}/networks":        "Create node network",
	"DELETE /api/v1/network-nodes/{node}/networks/{id}": "Remove node network",
	"POST /api/v1/networks":                             "Create network",
	"DELETE /api/v1/networks/{id}":                      "Remove network",
	"POST /api/v1/nodes/join/rotate":                    "Rotate join token",
	"PUT /api/v1/nodes/{id}/availability":               "Update node availability",
	"DELETE /api/v1/nodes/{node}/volumes/{name}":        "Delete volume",
	"PUT /api/v1/nodes/{node}/volumes/{name}":           "Create volume",
	"DELETE /api/v1/registries/{host}":                  "Remove registry",
	"PUT /api/v1/registries/{host}":                     "Save registry",
	"POST /api/v1/secrets":                              "Create secret",
	"DELETE /api/v1/secrets/{id}":                       "Delete secret",
	"DELETE /api/v1/services/{id}":                      "Delete service",
	"PUT /api/v1/services/{id}/configs":                 "Update service configs",
	"POST /api/v1/services/{id}/networks":               "Configure service networks",
	"POST /api/v1/services/{id}/redeploy":               "Redeploy service",
	"PUT /api/v1/services/{id}/secrets":                 "Update service secrets",
	"PUT /api/v1/services/{id}/traefik":                 "Configure Traefik",
	"POST /api/v1/services/{id}/volumes":                "Mount volume",
	"DELETE /api/v1/stacks/{name}":                      "Delete stack",
	"POST /api/v1/stacks/{name}":                        "Create stack",
	"PUT /api/v1/stacks/{name}":                         "Deploy stack",
	"POST /api/v1/stacks/{name}/redeploy":               "Redeploy stack",
	"POST /api/v1/tokens":                               "Create API token",
	"DELETE /api/v1/tokens/{id}":                        "Revoke API token",
	"POST /api/v1/updates/apply":                        "Apply update",
	"POST /api/v1/updates/check":                        "Check for updates",
	"POST /api/v1/updates/rollback":                     "Roll back update",
	"POST /api/v1/users":                                "Create user",
	"DELETE /api/v1/users/{id}":                         "Delete user",
	"PATCH /api/v1/users/{id}":                          "Update user",
	"POST /api/v1/webhooks":                             "Create webhook",
	"DELETE /api/v1/webhooks/{id}":                      "Delete webhook",
}

type auditListOutput struct {
	CacheControl string             `header:"Cache-Control"`
	Body         []store.AuditEvent `nullable:"false"`
}

func (s *Server) registerAudit(api huma.API) {
	admin := s.humaAuth(api, store.RoleAdmin)
	huma.Register(api, huma.Operation{
		OperationID: "list-audit-events", Method: http.MethodGet, Path: "/api/v1/audit",
		Summary: "Audit events, newest first", Middlewares: admin, Security: signedIn,
	}, func(ctx context.Context, in *struct {
		Limit    int    `query:"limit" default:"100" minimum:"1" maximum:"500"`
		BeforeID int64  `query:"before_id" minimum:"1" doc:"Only events with an ID lower than this value"`
		Search   string `query:"search" doc:"Match actor, method, route or target"`
		Status   int    `query:"status" minimum:"1" maximum:"599" doc:"HTTP status code or class (1 to 5)"`
		Hours    int    `query:"hours" minimum:"1" maximum:"2160" doc:"Only events within the last N hours"`
	}) (*auditListOutput, error) {
		if in.Status > 5 && in.Status < 100 {
			return nil, huma.Error400BadRequest("Expected an HTTP status code or class")
		}
		filter := store.AuditFilter{Search: strings.TrimSpace(in.Search), Status: in.Status}
		if filter.Search != "" {
			term := strings.ToLower(filter.Search)
			for key, label := range auditActions {
				if strings.Contains(strings.ToLower(label), term) {
					filter.Actions = append(filter.Actions, key)
				}
			}
		}
		if in.Hours > 0 {
			filter.Since = time.Now().Add(-time.Duration(in.Hours) * time.Hour)
		}
		events, err := s.DB.AuditEvents(ctx, in.Limit, in.BeforeID, filter)
		if err != nil {
			return nil, backendProblem(http.StatusInternalServerError, "internal", err)
		}
		for i, event := range events {
			events[i].Action = auditActions[event.Method+" "+event.Route]
		}
		return &auditListOutput{CacheControl: "no-store", Body: events}, nil
	})
}
