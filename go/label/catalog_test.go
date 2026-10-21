package label_test

import (
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/yzrzr/LabelPrintingDesigner/go/internal/testutil"
	"github.com/yzrzr/LabelPrintingDesigner/go/label"
)

func TestLoadCatalog(t *testing.T) {
	b, err := os.ReadFile(filepath.Join(testutil.ModuleRoot(t), "testdata", "conformance", "builtin-catalog.json"))
	if err != nil {
		t.Fatal(err)
	}
	c, err := label.LoadCatalog(b)
	if err != nil {
		t.Fatal(err)
	}
	if c.LibraryID != "builtin" || !c.Readonly || len(c.Templates) != 3 {
		t.Fatalf("%+v", c)
	}
	if c.Categories[1].Children[0].ID != "price-tag" {
		t.Fatalf("categories = %+v", c.Categories)
	}
	e := c.Templates[2]
	if e.TemplateURL != "order-70x100/template.json" || e.Size.Width != 70 || e.Size.Height != 100 || e.MinPrintWidth != 70 {
		t.Fatalf("%+v", e)
	}
	if len(e.RequiredVariables) != 5 || e.RequiredVariables[0] != "order.orderNo" {
		t.Fatalf("required = %v", e.RequiredVariables)
	}
	if _, err := label.LoadCatalog([]byte(`{"libraryId":"x","name":"n","templates":[{"id":"a","name":"a","size":{"width":60,"height":40}}]}`)); err == nil || !strings.Contains(err.Error(), "schema") {
		t.Fatalf("entry without template or templateUrl: %v", err)
	}
}

func TestMissingVariables(t *testing.T) {
	tpl, err := label.LoadTemplateFile(filepath.Join(testutil.ModuleRoot(t), "testdata", "conformance", "order-60x40", "template.json"))
	if err != nil {
		t.Fatal(err)
	}
	full := map[string]any{
		"order": map[string]any{
			"orderNo": "SO1", "isUrgent": false, "totalAmount": 1.0,
			"receiver": map[string]any{"name": "a", "phone": "b", "address": "c"},
		},
		"items": []any{},
	}
	if m := label.MissingVariables(tpl, full); len(m) != 0 {
		t.Fatalf("complete record: %v", m)
	}
	partial := map[string]any{"order": map[string]any{"orderNo": "SO1", "receiver": map[string]any{}}, "items": []any{}}
	got := label.MissingVariables(tpl, partial)
	want := []string{"order.isUrgent", "order.totalAmount", "order.receiver.name", "order.receiver.phone", "order.receiver.address"}
	if strings.Join(got, ",") != strings.Join(want, ",") {
		t.Fatalf("got %v", got)
	}
	nullNo := map[string]any{
		"order": map[string]any{
			"orderNo": nil, "isUrgent": false, "totalAmount": 1.0,
			"receiver": map[string]any{"name": "a", "phone": "b", "address": "c"},
		},
		"items": []any{},
	}
	if m := label.MissingVariables(tpl, nullNo); len(m) != 1 || m[0] != "order.orderNo" {
		t.Fatalf("null: %v", m)
	}
	if m := label.MissingVariables(tpl, []any{}); len(m) != len(tpl.Meta.RequiredVariables) {
		t.Fatalf("empty batch: %v", m)
	}
	if m := label.MissingVariables(tpl, []any{full, partial}); strings.Join(m, ",") != strings.Join(want, ",") {
		t.Fatalf("mixed batch: %v", m)
	}
	plain, err := label.LoadTemplateFile(filepath.Join(testutil.ModuleRoot(t), "testdata", "conformance", "elements-60x40", "template.json"))
	if err != nil {
		t.Fatal(err)
	}
	if m := label.MissingVariables(plain, map[string]any{}); m != nil {
		t.Fatalf("no contract: %v", m)
	}
}
