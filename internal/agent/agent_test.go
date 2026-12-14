package agent

import (
	"context"
	"errors"
	"io"
	"net/http"
	"slices"
	"strings"
	"sync/atomic"
	"testing"
	"testing/synctest"

	"modularnost/internal/docker"
)

type localStatsStub struct{}

func (localStatsStub) Stats(_ context.Context, service string) ([]docker.TaskStats, error) {
	return []docker.TaskStats{{Service: service, Slot: 1, Mem: 128}}, nil
}

func (localStatsStub) NodeName(context.Context) (string, error) {
	return "manager", nil
}

func TestStatsLocalFallback(t *testing.T) {
	for _, tc := range []struct {
		name, agentService string
		wantFailure        docker.TaskStats
	}{
		{name: "no agents configured"},
		{
			name: "DNS failure", agentService: "panel_agent",
			wantFailure: docker.TaskStats{
				Node: "tasks.panel_agent", Err: "agent discovery failed: DNS unavailable", Partial: true,
			},
		},
	} {
		t.Run(tc.name, func(t *testing.T) {
			c := NewCollector(tc.agentService, "8080", "", nil)
			c.local = localStatsStub{}
			c.lookupHost = func(_ context.Context, host string) ([]string, error) {
				if tc.agentService == "" || host != "tasks."+tc.agentService {
					t.Errorf("unexpected lookup for %q", host)
				}
				return nil, errors.New("DNS unavailable")
			}
			want := []docker.TaskStats{{Node: "manager", Service: "web", Slot: 1, Mem: 128}}
			if tc.wantFailure.Partial {
				want = append(want, tc.wantFailure)
			}
			for range 2 {
				got, err := c.Stats(t.Context(), "web")
				if err != nil || !slices.Equal(got, want) {
					t.Fatalf("stats = %+v, %v; want %+v", got, err, want)
				}
			}
		})
	}
}

type statsTransport func(*http.Request) (*http.Response, error)

func (f statsTransport) RoundTrip(req *http.Request) (*http.Response, error) {
	return f(req)
}

func TestAgentStopsAtRedirects(t *testing.T) {
	c := NewCollector("panel_agent", "8080", "secret", nil)
	c.http.Transport = statsTransport(func(req *http.Request) (*http.Response, error) {
		if req.URL.Path != "/stats" {
			t.Fatal("followed a redirect with the agent credentials")
		}
		return &http.Response{
			StatusCode: http.StatusTemporaryRedirect, Header: http.Header{"Location": {"/other"}}, Body: http.NoBody,
		}, nil
	})
	if _, err := c.fetch(t.Context(), "192.0.2.1:8080", ""); err == nil {
		t.Error("accepted a redirect as a stats response")
	}
}

func TestStatsMemoryLimitSource(t *testing.T) {
	c := NewCollector("panel_agent", "8080", "secret", nil)
	for source, want := range map[string]uint64{"": 0, "configured": 512} {
		c.http.Transport = statsTransport(func(*http.Request) (*http.Response, error) {
			return &http.Response{
				StatusCode: http.StatusOK,
				Header:     http.Header{"X-Panel-Memory-Limit": {source}},
				Body:       io.NopCloser(strings.NewReader(`[{"mem_limit":512}]`)),
			}, nil
		})
		rows, err := c.fetch(t.Context(), "192.0.2.1:8080", "")
		if err != nil || len(rows) != 1 || rows[0].MemLimit != want {
			t.Fatalf("source %q: rows=%v err=%v, want limit %d", source, rows, err, want)
		}
	}
}

func TestStatsResponseLimits(t *testing.T) {
	c := NewCollector("panel_agent", "8080", "secret", nil)
	for _, tc := range []struct {
		name, body string
		valid      bool
	}{
		{"empty node", "null", true},
		{"empty list", "[]", true},
		{"truncated", "[{}", false},
		{"trailing data", "[]{}", false},
		{"oversize", "[]" + strings.Repeat(" ", maxAgentResponse), false},
		{"too many rows", "[" + strings.Repeat("{},", maxAgentRows) + "{}]", false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			c.http.Transport = statsTransport(func(*http.Request) (*http.Response, error) {
				return &http.Response{StatusCode: http.StatusOK, Body: io.NopCloser(strings.NewReader(tc.body))}, nil
			})
			if _, err := c.fetch(t.Context(), "192.0.2.1:8080", ""); (err == nil) != tc.valid {
				t.Errorf("valid = %t, error %v", tc.valid, err)
			}
		})
	}
}

func TestStatsDeadlineMarksQueuedAgentsPartial(t *testing.T) {
	c := NewCollector("agent", "8080", "secret", nil)
	c.lookupHost = func(context.Context, string) ([]string, error) {
		return []string{"192.0.2.1", "192.0.2.2"}, nil
	}
	for range cap(c.statsSlots) {
		c.statsSlots <- struct{}{}
	}
	ctx, cancel := context.WithCancel(t.Context())
	cancel()
	rows, err := c.collect(ctx, "")
	if err != nil || len(rows) != 2 || !rows[0].Partial || !rows[1].Partial {
		t.Fatalf("queued nodes after deadline = %+v, %v", rows, err)
	}
}

func TestStatsLimitsConcurrentAgentRequests(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		c := NewCollector("panel_agent", "8080", "secret", nil)
		c.lookupHost = func(context.Context, string) ([]string, error) {
			return make([]string, 40), nil
		}
		var started atomic.Int32
		release := make(chan struct{})
		c.http.Transport = statsTransport(func(*http.Request) (*http.Response, error) {
			started.Add(1)
			<-release
			return &http.Response{StatusCode: http.StatusOK, Body: io.NopCloser(strings.NewReader("[{}]"))}, nil
		})
		for _, service := range []string{"web", "db"} {
			go func() {
				if got, err := c.collect(t.Context(), service); err != nil || len(got) != 40 {
					t.Errorf("got %d rows for %s, error %v", len(got), service, err)
				}
			}()
		}
		synctest.Wait()
		if n := started.Load(); n == 0 || n > maxStatsRequests {
			t.Errorf("%d requests in flight, want 1–%d", n, maxStatsRequests)
		}
		close(release)
	})
}

func TestStatsKeepsDataWhenAnAgentFails(t *testing.T) {
	c := NewCollector("panel_agent", "8080", "", nil)
	c.lookupHost = func(context.Context, string) ([]string, error) {
		return []string{"192.0.2.1", "192.0.2.2"}, nil
	}
	c.http.Transport = statsTransport(func(req *http.Request) (*http.Response, error) {
		if req.URL.Hostname() == "192.0.2.2" {
			return nil, errors.New("agent unavailable")
		}
		return &http.Response{
			StatusCode: http.StatusOK,
			Body:       io.NopCloser(strings.NewReader(`[{"node":"worker","service":"web","slot":1,"mem":256}]`)),
		}, nil
	})
	want := []docker.TaskStats{
		{Node: "192.0.2.2:8080", Err: "could not load metrics", Partial: true},
		{Node: "worker", Service: "web", Slot: 1, Mem: 256},
	}
	got, err := c.Stats(t.Context(), "web")
	if err != nil || !slices.Equal(got, want) {
		t.Fatalf("stats = %+v, %v; want %+v", got, err, want)
	}
}
