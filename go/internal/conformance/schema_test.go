package conformance

import (
	"bytes"
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/santhosh-tekuri/jsonschema/v5"

	"github.com/yzrzr/LabelPrintingDesigner/go/internal/assets"
	"github.com/yzrzr/LabelPrintingDesigner/go/internal/testutil"
)

func TestFixtureSchemas(t *testing.T) {
	tpl := compileSchema(t, assets.TemplateSchemaURL, assets.TemplateSchema())
	root := fixturesDir(t)
	templates, _ := filepath.Glob(filepath.Join(root, "*", "template.json"))
	if len(templates) == 0 {
		t.Fatal("no templates")
	}
	for _, p := range templates {
		validateFile(t, tpl, p)
	}
	cat := compileSchema(t, assets.CatalogSchemaURL, assets.CatalogSchema())
	validateFile(t, cat, filepath.Join(root, "builtin-catalog.json"))
	prof := compileSchema(t, assets.ProfileSchemaURL, assets.ProfileSchema())
	for _, id := range assets.ProfileIDs() {
		b, ok := assets.Profile(id)
		if !ok {
			t.Fatal(id)
		}
		validateBytes(t, prof, id, b)
	}
	if repo := testutil.RepoRoot(t); repo != "" {
		font := compileSchema(t, assets.FontManifestSchemaURL, assets.FontManifestSchema())
		validateFile(t, font, filepath.Join(repo, "fonts", "manifest.json"))
	}
}

func compileSchema(t *testing.T, url string, b []byte) *jsonschema.Schema {
	t.Helper()
	c := jsonschema.NewCompiler()
	c.Draft = jsonschema.Draft2020
	if err := c.AddResource(url, bytes.NewReader(b)); err != nil {
		t.Fatal(err)
	}
	s, err := c.Compile(url)
	if err != nil {
		t.Fatal(err)
	}
	return s
}

func validateFile(t *testing.T, s *jsonschema.Schema, path string) {
	t.Helper()
	b, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	validateBytes(t, s, path, b)
}

func validateBytes(t *testing.T, s *jsonschema.Schema, name string, b []byte) {
	t.Helper()
	var doc any
	if err := json.Unmarshal(b, &doc); err != nil {
		t.Fatalf("%s: %v", name, err)
	}
	if err := s.Validate(doc); err != nil {
		t.Errorf("%s: %v", strings.TrimPrefix(name, fixturesDir(t)+"/"), err)
	}
}
