package modules

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"path"
	"strconv"
	"strings"
	"time"
)

// A ui page (ADR 8) is a document of blocks the module answers with and the
// panel draws. Its text is only text; what the panel keeps in check here is the
// size of it, not what it says.
const (
	UIVersion        = 2
	MaxDocumentBytes = 1 << 20
	MaxBlocks        = 200
	MaxSeries        = 8
	MaxPoints        = 2000
)

// Document is what a ui contribution's path answers. A block the panel does not
// know is passed on: the renderer shows it as unsupported.
type Document struct {
	UI     int              `json:"ui"`
	Blocks []map[string]any `json:"blocks"`
}

// ParseDocument reads and checks a document. It is the panel's guard against a
// module that sends more than a page can hold.
func ParseDocument(r io.Reader) (Document, error) {
	body, err := io.ReadAll(io.LimitReader(r, MaxDocumentBytes+1))
	if err != nil {
		return Document{}, err
	}
	if len(body) > MaxDocumentBytes {
		return Document{}, fmt.Errorf("the document is over %d bytes", MaxDocumentBytes)
	}
	var d Document
	if err := json.Unmarshal(body, &d); err != nil {
		return Document{}, fmt.Errorf("the document is not valid: %w", err)
	}
	switch {
	case d.UI == 0:
		return Document{}, fmt.Errorf(`the document has no "ui": %d`, UIVersion)
	case d.UI != UIVersion:
		return Document{}, fmt.Errorf("the document is ui %d, this panel understands %d", d.UI, UIVersion)
	case len(d.Blocks) > MaxBlocks:
		return Document{}, fmt.Errorf("the document has %d blocks, at most %d", len(d.Blocks), MaxBlocks)
	}
	if d.Blocks == nil {
		d.Blocks = []map[string]any{}
	}
	for i, b := range d.Blocks {
		if t, _ := b["type"].(string); t == "" {
			return Document{}, fmt.Errorf("block %d has no type", i)
		}
		if b["type"] == "form" {
			fields, _ := b["fields"].([]any)
			for _, raw := range fields {
				field, _ := raw.(map[string]any)
				if field["type"] == "password" {
					delete(field, "value")
				}
			}
		}
		if err := checkChart(b); err != nil {
			return Document{}, fmt.Errorf("block %d: %w", i, err)
		}
	}
	return d, nil
}

func checkChart(b map[string]any) error {
	if b["type"] != "chart" {
		return nil
	}
	series, _ := b["series"].([]any)
	if len(series) > MaxSeries {
		return fmt.Errorf("a chart has %d series, at most %d", len(series), MaxSeries)
	}
	for _, s := range series {
		m, _ := s.(map[string]any)
		if points, _ := m["points"].([]any); len(points) > MaxPoints {
			return fmt.Errorf("a series has %d points, at most %d", len(points), MaxPoints)
		}
	}
	return nil
}

func validPagePath(p string) bool {
	return strings.HasPrefix(p, "/") && !ambiguousPath(p) && path.Clean(p) == p &&
		p != "/manifest" && !strings.HasPrefix(p, "/manifest/") &&
		p != "/action" && !strings.HasPrefix(p, "/action/") &&
		p != "/internal" && !strings.HasPrefix(p, "/internal/")
}

// UIPage resolves exact legacy pages and descendants of declared /ui pages.
func (m Module) UIPage(p string) (Contribution, bool) {
	if !validPagePath(p) {
		return Contribution{}, false
	}
	var best Contribution
	found := false
	bestLen := -1
	for _, c := range m.Manifest.Contributions {
		root := strings.TrimSuffix(c.Path, "/")
		if c.Path == "/" {
			root = "/"
		}
		if !validPagePath(root) {
			continue
		}
		matches := p == root || ((root == "/ui" || strings.HasPrefix(root, "/ui/")) && strings.HasPrefix(p, root+"/"))
		if matches && len(root) > bestLen {
			best, found, bestLen = c, true, len(root)
		}
	}
	return best, found
}

// Viewer is who is looking at a page, as the module is told.
type Viewer struct{ Username, Role string }

// sign adds how the module knows the request is the panel's and who is looking.
func (r *Registry) sign(req *http.Request, m Module, v Viewer) {
	token, now := r.moduleToken(m), time.Now().Unix()
	req.Header.Set("X-Panel-Module", m.Name)
	req.Header.Set("X-Panel-Token", token)
	req.Header.Set("X-Panel-User", v.Username)
	req.Header.Set("X-Panel-Role", v.Role)
	req.Header.Set("X-Panel-Time", strconv.FormatInt(now, 10))
	req.Header.Set("X-Panel-User-Sig", SignUser(token, m.Name, v.Username, v.Role, now))
}

// FetchPage asks a module for the document of one of its pages. The request is
// the panel's own: nothing the browser sent, cookies included, goes with it.
func (r *Registry) FetchPage(ctx context.Context, m Module, p string, query url.Values, v Viewer) (Document, error) {
	u := m.BaseURL + path.Clean("/"+p)
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, u, nil)
	if err != nil {
		return Document{}, err
	}
	req.URL.RawQuery = query.Encode()
	req.Header.Set("Accept", "application/json")
	r.sign(req, m, v)
	resp, err := r.http.Do(req)
	if err != nil {
		return Document{}, err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return Document{}, fmt.Errorf("the page returned %s", resp.Status)
	}
	return ParseDocument(resp.Body)
}

// MaxActionValues and MaxActionAnswer bound what crosses on an action: a form
// is a few fields, and the answer is a sentence.
const (
	MaxActionValues = 50
	MaxActionAnswer = 4 << 10
)

// ActionPath accepts only a canonical path below /action/.
func ActionPath(p string) (string, bool) {
	if !strings.HasPrefix(p, "/action/") || ambiguousPath(p) || path.Clean(p) != p {
		return "", false
	}
	return p, true
}

type ActionResult struct {
	Message  string            `json:"message"`
	Refresh  bool              `json:"refresh,omitempty"`
	Navigate *ActionNavigation `json:"navigate,omitempty"`
	Error    *ActionValidation `json:"error,omitempty"`
}

type ActionNavigation struct {
	Path string `json:"path"`
}

type ActionValidation struct {
	Message string            `json:"message,omitempty"`
	Fields  map[string]string `json:"fields"`
}

// Act forwards validated JSON fields to a module action.
func (r *Registry) Act(ctx context.Context, m Module, action string, values map[string]any, v Viewer) (ActionResult, error) {
	if values == nil {
		values = map[string]any{}
	}
	body, err := json.Marshal(values)
	if err != nil {
		return ActionResult{}, err
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, m.BaseURL+action, bytes.NewReader(body))
	if err != nil {
		return ActionResult{}, err
	}
	req.Header.Set("Content-Type", "application/json")
	r.sign(req, m, v)
	resp, err := r.http.Do(req)
	if err != nil {
		return ActionResult{}, err
	}
	defer resp.Body.Close()

	answer, err := io.ReadAll(io.LimitReader(resp.Body, MaxActionAnswer+1))
	if err != nil || len(answer) > MaxActionAnswer {
		return ActionResult{}, errors.New("invalid action response size")
	}
	var out ActionResult
	if len(answer) > 0 {
		if err := json.Unmarshal(answer, &out); err != nil {
			return ActionResult{}, errors.New("invalid action response")
		}
	}
	if out.Error != nil && (resp.StatusCode/100 == 2 || resp.StatusCode == 400 || resp.StatusCode == 422) {
		return ActionResult{Error: out.Error}, nil
	}
	if resp.StatusCode/100 != 2 {
		return ActionResult{}, fmt.Errorf("the action returned %s", resp.Status)
	}
	if out.Navigate != nil {
		p := out.Navigate.Path
		if _, ok := m.UIPage(p); !ok {
			return ActionResult{}, errors.New("invalid module navigation")
		}
	}
	return out, nil
}
