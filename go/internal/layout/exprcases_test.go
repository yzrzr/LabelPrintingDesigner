package layout

import (
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
	"time"

	"github.com/yzrzr/LabelPrintingDesigner/go/fontreg"
	"github.com/yzrzr/LabelPrintingDesigner/go/internal/expr"
	"github.com/yzrzr/LabelPrintingDesigner/go/internal/ir"
	"github.com/yzrzr/LabelPrintingDesigner/go/internal/template"
	"github.com/yzrzr/LabelPrintingDesigner/go/internal/testutil"
)

type exprCase struct {
	Name     string          `json:"name"`
	Kind     string          `json:"kind"`
	Template string          `json:"template"`
	Data     json.RawMessage `json:"data"`
	Input    string          `json:"input"`
	Output   string          `json:"output"`
	Outputs  []string        `json:"outputs"`
	Copies   int             `json:"copies"`
	Items    json.RawMessage `json:"items"`
	Error    string          `json:"error"`
	Visible  *bool           `json:"visible"`
	Warnings []string        `json:"warnings"`
}

func TestExprCases(t *testing.T) {
	b, err := os.ReadFile(filepath.Join(testutil.ModuleRoot(t), "testdata", "conformance", "expr-cases.json"))
	if err != nil {
		t.Fatal(err)
	}
	var file struct {
		Cases []exprCase `json:"cases"`
	}
	if err := json.Unmarshal(b, &file); err != nil {
		t.Fatal(err)
	}
	if len(file.Cases) < 20 {
		t.Fatalf("expected the shared boundary table, got %d cases", len(file.Cases))
	}
	loc, err := time.LoadLocation("Asia/Shanghai")
	if err != nil {
		t.Fatal(err)
	}
	fonts := testutil.Fonts(t)
	for _, c := range file.Cases {
		t.Run(c.Name, func(t *testing.T) {
			kind := c.Kind
			if kind == "" {
				kind = "expr"
			}
			switch kind {
			case "visibleIf":
				var data any
				if err := json.Unmarshal(c.Data, &data); err != nil {
					t.Fatal(err)
				}
				scope := &expr.Scope{Root: data, Vars: map[string]any{"$now": "2026-10-21T10:00:00+08:00"}}
				got, ok := expr.Condition(scope, &expr.Env{Location: loc}, c.Template)
				warnings := []string{}
				if !ok {
					warnings = append(warnings, "feature-unsupported")
				}
				if c.Visible == nil || got != *c.Visible {
					t.Errorf("visible %v, want %v", got, c.Visible)
				}
				if !reflect.DeepEqual(warnings, c.Warnings) {
					t.Errorf("warnings %v, want %v", warnings, c.Warnings)
				}
			case "expr":
				var data any
				if len(c.Data) > 0 {
					if err := json.Unmarshal(c.Data, &data); err != nil {
						t.Fatal(err)
					}
				}
				var warnings []string
				env := &expr.Env{Location: loc, Warn: func(code, _ string) { warnings = append(warnings, code) }}
				scope := &expr.Scope{Root: data, Vars: map[string]any{"$now": "2026-10-21T10:00:00+08:00"}}
				got, err := expr.Interpolate(c.Template, scope, env)
				if err != nil {
					t.Fatal(err)
				}
				if got != c.Output {
					t.Errorf("output %q, want %q", got, c.Output)
				}
				if warnings == nil {
					warnings = []string{}
				}
				if !reflect.DeepEqual(warnings, c.Warnings) {
					t.Errorf("warnings %v, want %v", warnings, c.Warnings)
				}
			case "copies":
				doc, err := layoutCopies(t, c.Input, fonts, loc)
				if c.Error != "" {
					if err == nil || !errors.Is(err, ErrLimitExceeded) || !strings.Contains(err.Error(), c.Error) {
						t.Fatalf("err = %v, want %s", err, c.Error)
					}
					return
				}
				if err != nil {
					t.Fatal(err)
				}
				if len(doc.Pages) != 1 || doc.Pages[0].Copies != c.Copies {
					t.Fatalf("pages=%d copies=%d, want 1 page of %d", len(doc.Pages), pageCopies(doc), c.Copies)
				}
				var warnings []string
				for _, w := range doc.Warnings {
					warnings = append(warnings, w.Code)
				}
				if warnings == nil {
					warnings = []string{}
				}
				if !reflect.DeepEqual(warnings, c.Warnings) {
					t.Errorf("warnings %v, want %v", warnings, c.Warnings)
				}
			case "perItem":
				raw, err := json.Marshal(map[string]any{
					"schemaVersion": "1.0",
					"page":          map[string]any{"width": 40, "height": 15},
					"printProfile":  map[string]any{"dpi": 203},
					"dataBinding":   map[string]any{"mode": "perItem", "source": "items", "itemAlias": "item"},
					"elements": []any{map[string]any{
						"id": "t", "type": "text", "x": 1, "y": 1, "width": 30, "height": 8,
						"props": map[string]any{
							"content": c.Template,
							"font":    map[string]any{"family": "SourceHanSansSC", "size": 8},
						},
					}},
				})
				if err != nil {
					t.Fatal(err)
				}
				tpl, err := template.Load(raw)
				if err != nil {
					t.Fatal(err)
				}
				doc, err := Layout(tpl, layoutData(c.Items), Options{Fonts: fonts, Now: testutil.FixedNow, Location: loc})
				if err != nil {
					t.Fatal(err)
				}
				var got []string
				for _, p := range doc.Pages {
					for _, op := range p.Ops {
						if op.ElementID != "t" {
							continue
						}
						for _, l := range op.Lines {
							got = append(got, l.Text)
						}
					}
				}
				if got == nil {
					got = []string{}
				}
				want := c.Outputs
				if want == nil {
					want = []string{}
				}
				if !reflect.DeepEqual(got, want) {
					t.Errorf("outputs %q, want %q", got, want)
				}
				var warnings []string
				for _, w := range doc.Warnings {
					warnings = append(warnings, w.Code)
				}
				if warnings == nil {
					warnings = []string{}
				}
				if !reflect.DeepEqual(warnings, c.Warnings) {
					t.Errorf("warnings %v, want %v", warnings, c.Warnings)
				}
			default:
				t.Fatalf("unknown kind %q", kind)
			}
		})
	}
}

func layoutCopies(t *testing.T, input string, fonts *fontreg.Registry, loc *time.Location) (*ir.Document, error) {
	t.Helper()
	raw, err := json.Marshal(map[string]any{
		"schemaVersion": "1.0",
		"page":          map[string]any{"width": 20, "height": 10},
		"dataBinding":   map[string]any{"copies": input},
		"elements":      []any{},
	})
	if err != nil {
		t.Fatal(err)
	}
	tpl, err := template.Load(raw)
	if err != nil {
		t.Fatal(err)
	}
	return Layout(tpl, map[string]any{}, Options{Fonts: fonts, Now: testutil.FixedNow, Location: loc})
}

func pageCopies(doc *ir.Document) int {
	if doc == nil || len(doc.Pages) == 0 {
		return 0
	}
	return doc.Pages[0].Copies
}

func layoutData(items json.RawMessage) any {
	var v any
	if err := json.Unmarshal(items, &v); err != nil {
		panic(err)
	}
	return map[string]any{"items": v}
}
