// Package agent serves container stats, network and volume operations, and
// registry probes on each node. The panel runs it as a global service (ADR 3)
// because each Docker socket exposes its own node's resources.
package agent

import (
	"context"
	"crypto/cipher"
	"crypto/ed25519"
	"encoding/json"
	"fmt"
	"io"
	"log"
	"net"
	"net/http"
	neturl "net/url"
	"sync"
	"time"

	"modularnost/internal/docker"
	"modularnost/internal/nodecred"
)

const (
	maxAgentResponse = 8 << 20
	maxAgentRows     = 32 << 10
	maxStatsRequests = 16
)

func Token(secret string) string {
	return nodecred.AgentToken(secret)
}

func Routes(creds Credentials, node string, dk *docker.Client) http.Handler {
	mux := http.NewServeMux()
	auth := creds.authenticate
	registerNetworkRoutes(mux, dk, auth)
	registerVolumeRoutes(mux, dk, auth)
	registerRegistryProbeRoute(mux, dk, creds.probeCipher, auth)
	mux.HandleFunc("GET /host-usage", auth(func(w http.ResponseWriter, r *http.Request) {
		localOperationResponse(w, ReadHostUsage(r.Context()), nil)
	}))
	mux.HandleFunc("GET /stats", auth(func(w http.ResponseWriter, r *http.Request) {
		stats, err := dk.Stats(r.Context(), r.FormValue("service"))
		if err != nil {
			log.Printf("agent: collect stats: %v", err)
			http.Error(w, "could not load metrics", http.StatusBadGateway)
			return
		}
		for i := range stats {
			stats[i].Node = node
		}
		w.Header().Set("Content-Type", "application/json")
		w.Header().Set("X-Panel-Memory-Limit", "configured")
		json.NewEncoder(w).Encode(stats)
	}))
	mux.HandleFunc("GET /health", func(w http.ResponseWriter, r *http.Request) {
		w.Write([]byte("ok"))
	})
	return mux
}

// Collector gathers stats from every agent, falling back to the local socket
// when no agents are deployed (a single-node cluster does not need them).
type Collector struct {
	service     string // swarm service name of the agent, e.g. "panel_agent"
	port        string
	signingKey  ed25519.PrivateKey
	legacyToken string
	probeCipher cipher.AEAD
	local       localStatsReader
	lookupHost  func(context.Context, string) ([]string, error)
	http        *http.Client
	statsSlots  chan struct{}
	samplesMu   sync.Mutex
	samples     map[string]*statsSample
	collecting  int
	sampleNow   func() time.Time
}

type localStatsReader interface {
	Stats(context.Context, string) ([]docker.TaskStats, error)
	NodeName(context.Context) (string, error)
}

func NewCollector(service, port, secret string, local *docker.Client) *Collector {
	return &Collector{
		service: service, port: port, local: local,
		signingKey:  nodecred.AgentSigningKey(secret),
		legacyToken: Token(secret),
		probeCipher: registryProbeCipher(nodecred.AgentProbeKey(secret)),
		lookupHost:  net.DefaultResolver.LookupHost,
		statsSlots:  make(chan struct{}, maxStatsRequests),
		http: &http.Client{
			Timeout: 10 * time.Second,
			CheckRedirect: func(*http.Request, []*http.Request) error {
				return http.ErrUseLastResponse
			},
		},
	}
}

// Stats returns stats for the whole cluster, or for one service when named.
func (c *Collector) Stats(ctx context.Context, service string) ([]docker.TaskStats, error) {
	return c.sample(ctx, service, c.collect)
}

func (c *Collector) collect(ctx context.Context, service string) ([]docker.TaskStats, error) {
	addrs, discoveryErr := c.agents(ctx)
	if len(addrs) == 0 {
		stats, err := c.local.Stats(ctx, service)
		if err != nil {
			return nil, err
		}
		node, _ := c.local.NodeName(ctx)
		for i := range stats {
			stats[i].Node = node
		}
		if discoveryErr != nil {
			stats = append(stats, docker.TaskStats{
				Node: "tasks." + c.service, Err: discoveryErr.Error(), Partial: true,
			})
		}
		return stats, nil
	}

	var (
		mu  sync.Mutex
		wg  sync.WaitGroup
		out []docker.TaskStats
	)
	pending := addrs
schedule:
	for len(pending) > 0 && ctx.Err() == nil {
		select {
		case c.statsSlots <- struct{}{}:
		case <-ctx.Done():
			break schedule
		}
		addr := pending[0]
		pending = pending[1:]
		wg.Go(func() {
			defer func() { <-c.statsSlots }()
			stats, err := c.fetch(ctx, addr, service)
			mu.Lock()
			defer mu.Unlock()
			if err != nil {
				// An unreachable node becomes a row, not a failed page.
				log.Printf("agent: collect stats from %s: %v", addr, err)
				out = append(out, docker.TaskStats{Node: addr, Err: "could not load metrics", Partial: true})
				return
			}
			out = append(out, stats...)
		})
	}
	wg.Wait()
	for _, addr := range pending {
		out = append(out, docker.TaskStats{Node: addr, Err: "could not load metrics", Partial: true})
	}
	docker.SortStats(out)
	return out, nil
}

// agents resolves the agent service to one address per running task. Swarm
// publishes those under tasks.<service>, unlike the load-balanced service name.
func (c *Collector) agents(ctx context.Context) ([]string, error) {
	if c.service == "" {
		return nil, nil
	}
	ips, err := c.lookupHost(ctx, "tasks."+c.service)
	if err != nil {
		return nil, fmt.Errorf("agent discovery failed: %w", err)
	}
	addrs := make([]string, 0, len(ips))
	for _, ip := range ips {
		addrs = append(addrs, net.JoinHostPort(ip, c.port))
	}
	return addrs, nil
}

func (c *Collector) fetch(ctx context.Context, addr, service string) ([]docker.TaskStats, error) {
	url := "http://" + addr + "/stats"
	if service != "" {
		url += "?service=" + neturl.QueryEscape(service)
	}
	req, err := c.signedRequest(ctx, http.MethodGet, url, nil)
	if err != nil {
		return nil, err
	}
	resp, err := c.http.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("agent: %s", resp.Status)
	}
	if resp.ContentLength > maxAgentResponse {
		return nil, fmt.Errorf("agent stats exceed %d bytes", maxAgentResponse)
	}
	rows, err := decodeStats(resp.Body)
	// Older agents can report host RAM as the container limit.
	if resp.Header.Get("X-Panel-Memory-Limit") != "configured" {
		for i := range rows {
			rows[i].MemLimit = 0
		}
	}
	return rows, err
}

func decodeStats(body io.Reader) ([]docker.TaskStats, error) {
	input := &io.LimitedReader{R: body, N: maxAgentResponse + 1}
	dec := json.NewDecoder(input)
	first, err := dec.Token()
	if err != nil {
		return nil, fmt.Errorf("read agent stats: %w", err)
	}
	var stats []docker.TaskStats
	switch first {
	case nil: // An empty node can return null.
	case json.Delim('['):
		for dec.More() {
			if len(stats) >= maxAgentRows {
				return nil, fmt.Errorf("agent stats exceed %d rows", maxAgentRows)
			}
			var row docker.TaskStats
			if err := dec.Decode(&row); err != nil {
				return nil, fmt.Errorf("read agent stats row: %w", err)
			}
			stats = append(stats, row)
		}
		if _, err := dec.Token(); err != nil {
			return nil, fmt.Errorf("read end of agent stats: %w", err)
		}
	default:
		return nil, fmt.Errorf("expected an array of agent stats")
	}
	if _, err := dec.Token(); err != io.EOF || input.N == 0 {
		return nil, fmt.Errorf("invalid or oversized agent stats response")
	}
	return stats, nil
}
