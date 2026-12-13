package docker

import (
	"testing"

	"github.com/moby/moby/api/types/network"
)

func TestNetworkKind(t *testing.T) {
	for _, tc := range []struct {
		name                      string
		ingress, protected, panel bool
	}{
		{"custom_ingress", true, true, false},
		{"bridge", false, true, false},
		{"ops_default", false, true, true},
		{"panel_default", false, false, false},
	} {
		n := networkInfo(network.Network{Name: tc.name, Ingress: tc.ingress}, Self{Network: "ops_default"})
		if n.Protected != tc.protected || n.PanelNetwork != tc.panel {
			t.Errorf("%s: protected=%t panel=%t", tc.name, n.Protected, n.PanelNetwork)
		}
	}
}
