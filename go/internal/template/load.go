package template

import (
	"bytes"
	"encoding/json"
	"fmt"
	"os"
	"strconv"
	"strings"
	"sync"

	"github.com/santhosh-tekuri/jsonschema/v5"

	"github.com/yzrzr/LabelPrintingDesigner/go/internal/assets"
)

// SupportedMajor is the highest template major version this package reads.
const SupportedMajor = 1

// MaxTemplateBytes bounds the size of a template document.
const MaxTemplateBytes = 16 << 20

// SchemaJSON returns the embedded label-template-1.0 JSON Schema.
func SchemaJSON() []byte { return assets.TemplateSchema() }

var (
	schemaOnce sync.Once
	schema     *jsonschema.Schema
	schemaErr  error
)

func compiledSchema() (*jsonschema.Schema, error) {
	schemaOnce.Do(func() {
		c := jsonschema.NewCompiler()
		c.Draft = jsonschema.Draft2020
		const url = assets.TemplateSchemaURL
		if err := c.AddResource(url, bytes.NewReader(SchemaJSON())); err != nil {
			schemaErr = err
			return
		}
		schema, schemaErr = c.Compile(url)
	})
	return schema, schemaErr
}

// Migration upgrades a decoded document from one schema version to the next.
type Migration struct {
	From, To string
	Apply    func(doc map[string]any) error
}

// migrations is ordered; 1.0 is the first version so it is empty for now.
var migrations []Migration

// Validate checks a decoded JSON document against the template schema.
func Validate(doc any) error {
	s, err := compiledSchema()
	if err != nil {
		return fmt.Errorf("template: schema: %w", err)
	}
	if err := s.Validate(doc); err != nil {
		return fmt.Errorf("template: schema validation failed: %w", err)
	}
	return nil
}

// LoadFile reads and loads a template file.
func LoadFile(path string) (*Template, error) {
	b, err := os.ReadFile(path)
	if err != nil {
		return nil, err
	}
	return Load(b)
}

// Load parses a template: size limit → version check → migration → schema
// validation → typed decode → semantic checks.
func Load(data []byte) (*Template, error) {
	if len(data) > MaxTemplateBytes {
		return nil, fmt.Errorf("template: document exceeds %d bytes", MaxTemplateBytes)
	}
	var doc map[string]any
	dec := json.NewDecoder(bytes.NewReader(data))
	dec.UseNumber()
	if err := dec.Decode(&doc); err != nil {
		return nil, fmt.Errorf("template: invalid JSON: %w", err)
	}
	ver, _ := doc["schemaVersion"].(string)
	major, err := majorOf(ver)
	if err != nil {
		return nil, err
	}
	if major > SupportedMajor {
		return nil, fmt.Errorf("template: schemaVersion %s is newer than supported major version %d", ver, SupportedMajor)
	}
	for _, m := range migrations {
		if doc["schemaVersion"] == m.From {
			if err := m.Apply(doc); err != nil {
				return nil, fmt.Errorf("template: migrate %s→%s: %w", m.From, m.To, err)
			}
			doc["schemaVersion"] = m.To
		}
	}
	if err := Validate(doc); err != nil {
		return nil, err
	}
	raw, err := json.Marshal(doc)
	if err != nil {
		return nil, err
	}
	var t Template
	if err := json.Unmarshal(raw, &t); err != nil {
		return nil, fmt.Errorf("template: %w", err)
	}
	t.Raw = raw
	if err := t.check(); err != nil {
		return nil, err
	}
	return &t, nil
}

func majorOf(ver string) (int, error) {
	parts := strings.SplitN(ver, ".", 2)
	if len(parts) != 2 {
		return 0, fmt.Errorf("template: invalid schemaVersion %q", ver)
	}
	n, err := strconv.Atoi(parts[0])
	if err != nil {
		return 0, fmt.Errorf("template: invalid schemaVersion %q", ver)
	}
	return n, nil
}

func (t *Template) check() error {
	seen := map[string]bool{}
	var walk func(els []Element, scope string) error
	walk = func(els []Element, scope string) error {
		local := map[string]bool{}
		for i := range els {
			e := &els[i]
			key := e.ID
			if scope == "" {
				if seen[key] {
					return fmt.Errorf("template: duplicate element id %q", key)
				}
				seen[key] = true
			} else {
				if local[key] {
					return fmt.Errorf("template: duplicate element id %q in %s", key, scope)
				}
				local[key] = true
			}
			if e.Stack != nil {
				// Stack children share the global id namespace.
				if err := walk(e.Stack.Elements, ""); err != nil {
					return err
				}
			}
			if e.List != nil {
				l := e.List
				if l.RowHeight <= 0 {
					return fmt.Errorf("template: list %q: rowHeight must be > 0", e.ID)
				}
				if l.Header != nil {
					if err := walk(l.Header.Elements, e.ID+".header"); err != nil {
						return err
					}
				}
				if err := walk(l.Row.Elements, e.ID+".row"); err != nil {
					return err
				}
				if l.Footer != nil {
					if err := walk(l.Footer.Elements, e.ID+".footer"); err != nil {
						return err
					}
				}
			}
		}
		return nil
	}
	return walk(t.Elements, "")
}

// DPI returns the target DPI (default 203).
func (t *Template) DPI() int {
	if t.PrintProfile.DPI == 0 {
		return 203
	}
	return t.PrintProfile.DPI
}

// MediaType returns the media type (default gap).
func (t *Template) MediaType() string {
	if t.Page.Media.Type == "" {
		return "gap"
	}
	return t.Page.Media.Type
}

// GapMm returns the gap/black mark height (default 2mm for gap media).
func (t *Template) GapMm() float64 {
	if t.Page.Media.Gap != nil {
		return *t.Page.Media.Gap
	}
	if t.MediaType() == "continuous" {
		return 0
	}
	return 2
}
