package modules

import (
	"fmt"
	"strings"
	"testing"
)

func TestComposedDocument(t *testing.T) {
	nested := func(n int) string {
		return strings.Repeat(`{"type":"group","children":[`, n) + `{"type":"divider"}` + strings.Repeat(`]}`, n)
	}
	for name, tc := range map[string]struct {
		block string
		valid bool
	}{
		"composition":      {`{"type":"row","children":[{"type":"collapse","label":"More","children":[{"type":"badge","text":"ok"},{"type":"future","children":[1]}]}]}`, true},
		"form":             {`{"type":"form","children":[{"type":"group","children":[{"type":"text","name":"a"},{"type":"password","name":"p","value":"secret"}]},{"type":"button","action":"/action/save"}]}`, true},
		"duplicate":        {`{"type":"form","children":[{"type":"text","name":"a"},{"type":"row","children":[{"type":"text","name":"a"}]}]}`, false},
		"nested form":      {`{"type":"form","children":[{"type":"group","children":[{"type":"form","children":[]}]}]}`, false},
		"fixed values":     {`{"type":"form","children":[{"type":"button","values":{}}]}`, false},
		"missing children": {`{"type":"row"}`, false},
		"depth limit":      {nested(8), true},
		"depth exceeded":   {nested(9), false},
		"count exceeded":   {`{"type":"group","children":[` + strings.Repeat(`{"type":"divider"},`, 199) + `{"type":"divider"}]}`, false},
	} {
		doc, err := ParseDocument(strings.NewReader(`{"ui":2,"blocks":[` + tc.block + `]}`))
		if (err == nil) != tc.valid {
			t.Errorf("%s: %v", name, err)
		}
		if strings.Contains(fmt.Sprint(doc), "secret") {
			t.Errorf("%s: password escaped", name)
		}
	}
}
