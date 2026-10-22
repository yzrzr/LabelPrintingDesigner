// Package assets embeds the copies of spec/schema and printers/*.json that
// the Go module needs. The copies are written by scripts/sync-go-assets and
// checked against the originals by TestAssetsInSync, so the module still
// builds when go/ is copied out of the repository.
package assets

import (
	"embed"
	"io/fs"
	"sort"
	"strings"
)

//go:embed schema/*.json profiles/*.json
var files embed.FS

const (
	TemplateSchemaURL     = "https://labelkit.internal/schemas/label-template/1.0.json"
	IRSchemaURL           = "https://labelkit.internal/schemas/label-ir/1.0.json"
	ProfileSchemaURL      = "https://labelkit.internal/schemas/printer-profile/1.0.json"
	CatalogSchemaURL      = "https://labelkit.internal/schemas/template-catalog/1.0.json"
	FontManifestSchemaURL = "https://labelkit.internal/schemas/font-manifest/1.0.json"
)

func mustRead(name string) []byte {
	b, err := files.ReadFile(name)
	if err != nil {
		panic(err)
	}
	return b
}

func TemplateSchema() []byte     { return mustRead("schema/label-template-1.0.json") }
func IRSchema() []byte           { return mustRead("schema/ir-1.0.json") }
func ProfileSchema() []byte      { return mustRead("schema/printer-profile-1.0.json") }
func CatalogSchema() []byte      { return mustRead("schema/template-catalog-1.0.json") }
func FontManifestSchema() []byte { return mustRead("schema/font-manifest-1.0.json") }

// Profile returns a built-in printer profile document by ID.
func Profile(id string) ([]byte, bool) {
	b, err := files.ReadFile("profiles/" + id + ".json")
	return b, err == nil
}

// ProfileIDs lists the built-in printer profile IDs.
func ProfileIDs() []string {
	entries, _ := fs.ReadDir(files, "profiles")
	var ids []string
	for _, e := range entries {
		ids = append(ids, strings.TrimSuffix(e.Name(), ".json"))
	}
	sort.Strings(ids)
	return ids
}

// Files exposes the embedded tree (schema/, profiles/).
func Files() fs.FS { return files }
