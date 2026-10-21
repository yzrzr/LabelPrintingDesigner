package label

import (
	"bytes"
	"encoding/json"
	"fmt"
	"os"
	"sync"

	"github.com/santhosh-tekuri/jsonschema/v5"

	"github.com/yzrzr/LabelPrintingDesigner/go/internal/assets"
)

// Catalog is a template library directory (spec/schema/template-catalog-1.0.json).
// An inline template is kept as JSON; LoadCatalog does not validate it as a
// label template. Load the bytes with LoadTemplate when the host opens it.
type Catalog struct {
	CatalogVersion string            `json:"catalogVersion,omitempty"`
	LibraryID      string            `json:"libraryId"`
	Name           string            `json:"name"`
	Version        string            `json:"version,omitempty"`
	Readonly       bool              `json:"readonly,omitempty"`
	Categories     []CatalogCategory `json:"categories,omitempty"`
	Templates      []CatalogEntry    `json:"templates"`
}

// CatalogCategory is one level of the library tree.
type CatalogCategory struct {
	ID       string            `json:"id"`
	Name     string            `json:"name"`
	Children []CatalogCategory `json:"children,omitempty"`
}

// CatalogSize is a label size in millimetres.
type CatalogSize struct {
	Width  float64 `json:"width"`
	Height float64 `json:"height"`
}

// CatalogEntry is one template in a library.
type CatalogEntry struct {
	ID                string          `json:"id"`
	Name              string          `json:"name"`
	Description       string          `json:"description,omitempty"`
	CategoryID        string          `json:"categoryId,omitempty"`
	Tags              []string        `json:"tags,omitempty"`
	Size              CatalogSize     `json:"size"`
	MinPrintWidth     float64         `json:"minPrintWidth,omitempty"`
	Printers          []string        `json:"printers,omitempty"`
	Version           string          `json:"version,omitempty"`
	Changelog         string          `json:"changelog,omitempty"`
	Thumbnail         string          `json:"thumbnail,omitempty"`
	RequiredVariables []string        `json:"requiredVariables,omitempty"`
	VariantGroup      string          `json:"variantGroup,omitempty"`
	TemplateURL       string          `json:"templateUrl,omitempty"`
	Template          json.RawMessage `json:"template,omitempty"`
}

// CatalogSchema returns the embedded template-catalog JSON Schema.
func CatalogSchema() []byte { return assets.CatalogSchema() }

const maxCatalogBytes = 16 << 20

var (
	catalogSchemaOnce sync.Once
	catalogSchema     *jsonschema.Schema
	catalogSchemaErr  error
)

func compiledCatalogSchema() (*jsonschema.Schema, error) {
	catalogSchemaOnce.Do(func() {
		c := jsonschema.NewCompiler()
		c.Draft = jsonschema.Draft2020
		if err := c.AddResource(assets.CatalogSchemaURL, bytes.NewReader(CatalogSchema())); err != nil {
			catalogSchemaErr = err
			return
		}
		catalogSchema, catalogSchemaErr = c.Compile(assets.CatalogSchemaURL)
	})
	return catalogSchema, catalogSchemaErr
}

// LoadCatalogFile reads and validates a catalog file.
func LoadCatalogFile(path string) (*Catalog, error) {
	b, err := os.ReadFile(path)
	if err != nil {
		return nil, err
	}
	return LoadCatalog(b)
}

// LoadCatalog validates a catalog against template-catalog-1.0.json and decodes it.
func LoadCatalog(b []byte) (*Catalog, error) {
	if len(b) > maxCatalogBytes {
		return nil, fmt.Errorf("label: catalog exceeds %d bytes", maxCatalogBytes)
	}
	var doc any
	dec := json.NewDecoder(bytes.NewReader(b))
	dec.UseNumber()
	if err := dec.Decode(&doc); err != nil {
		return nil, fmt.Errorf("label: catalog: invalid JSON: %w", err)
	}
	s, err := compiledCatalogSchema()
	if err != nil {
		return nil, fmt.Errorf("label: catalog schema: %w", err)
	}
	if err := s.Validate(doc); err != nil {
		return nil, fmt.Errorf("label: catalog schema validation failed: %w", err)
	}
	raw, err := json.Marshal(doc)
	if err != nil {
		return nil, err
	}
	var c Catalog
	if err := json.Unmarshal(raw, &c); err != nil {
		return nil, fmt.Errorf("label: catalog: %w", err)
	}
	return &c, nil
}
