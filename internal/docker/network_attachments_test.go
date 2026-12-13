package docker

import (
	"testing"

	"github.com/containerd/errdefs"
)

func TestNetworkAttachmentCheck(t *testing.T) {
	for _, tc := range []struct {
		name string
		n    Network
		want error
	}{
		{"missing worker", Network{EndpointsPartial: true}, errdefs.ErrUnavailable},
		{"worker endpoint", Network{Endpoints: []NetworkEndpoint{{NodeID: "worker"}}}, ErrNetworkConflict},
		{"empty", Network{}, nil},
	} {
		t.Run(tc.name, func(t *testing.T) {
			if got := tc.n.checkAttachments(); got != tc.want {
				t.Fatalf("got %v, want %v", got, tc.want)
			}
		})
	}
}
