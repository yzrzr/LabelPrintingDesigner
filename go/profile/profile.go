// Package profile loads printer profiles (printers/profile.schema.json): the
// instruction language (encoder), transport and calibration values of a
// printer model. Templates never reference profiles; callers pick one at
// print time.
package profile

import (
	"bytes"
	"embed"
	"encoding/json"
	"fmt"
	"io/fs"
	"os"
	"sort"
	"strings"
	"sync"

	"github.com/santhosh-tekuri/jsonschema/v5"
)

type Profile struct {
	ProfileVersion     string        `json:"profileVersion"`
	ID                 string        `json:"id"`
	Vendor             string        `json:"vendor,omitempty"`
	Model              string        `json:"model,omitempty"`
	Description        string        `json:"description,omitempty"`
	WindowsPrinterName string        `json:"windowsPrinterName,omitempty"`
	CUPSQueueName      string        `json:"cupsQueueName,omitempty"`
	Language           string        `json:"language"`
	Transport          string        `json:"transport"`
	DPI                int           `json:"dpi"`
	MaxPrintWidthDots  int           `json:"maxPrintWidthDots,omitempty"`
	Media              Media         `json:"media"`
	OriginOffsetDots   Offset        `json:"originOffsetDots"`
	BitmapInvert       *bool         `json:"bitmapInvert,omitempty"`
	Density            *Range        `json:"density,omitempty"`
	Speed              *Range        `json:"speed,omitempty"`
	Direction          int           `json:"direction"`
	Mirror             int           `json:"mirror"`
	InitCommands       []string      `json:"initCommands,omitempty"`
	Capabilities       *Capabilities `json:"capabilities,omitempty"`
	Calibration        *Calibration  `json:"calibration,omitempty"`
}

type Media struct {
	Type       string  `json:"type,omitempty"`
	GapMm      float64 `json:"gapMm"`
	OffsetMm   float64 `json:"offsetMm"`
	MinWidthMm float64 `json:"minWidthMm,omitempty"`
	MaxWidthMm float64 `json:"maxWidthMm,omitempty"`
}

type Offset struct {
	X int `json:"x"`
	Y int `json:"y"`
}

type Range struct {
	Min     *float64 `json:"min,omitempty"`
	Max     *float64 `json:"max,omitempty"`
	Default float64  `json:"default"`
}

type Capabilities struct {
	NativeText     bool `json:"nativeText"`
	NativeBarcode  bool `json:"nativeBarcode"`
	Cutter         bool `json:"cutter"`
	Peeler         bool `json:"peeler"`
	MaxBitmapBytes int  `json:"maxBitmapBytes,omitempty"`
}

type Calibration struct {
	Status string `json:"status,omitempty"`
	Date   string `json:"date,omitempty"`
	Notes  string `json:"notes,omitempty"`
}

// Invert reports the bitmap polarity flag (default true: TSPL bit 0 = black).
func (p *Profile) Invert() bool { return p.BitmapInvert == nil || *p.BitmapInvert }

// Clamp limits v to the range, returning the clamped value and whether it changed.
func (r *Range) Clamp(v float64) (float64, bool) {
	if r == nil {
		return v, false
	}
	if r.Min != nil && v < *r.Min {
		return *r.Min, true
	}
	if r.Max != nil && v > *r.Max {
		return *r.Max, true
	}
	return v, false
}

// PrinterName returns the configured printer/queue name for a transport.
func (p *Profile) PrinterName(transport string) string {
	if transport == "cups-lp" {
		return p.CUPSQueueName
	}
	return p.WindowsPrinterName
}

// Clone returns a deep copy suitable for per-machine overrides.
func (p *Profile) Clone() *Profile {
	b, _ := json.Marshal(p)
	var c Profile
	_ = json.Unmarshal(b, &c)
	return &c
}

//go:embed schema/profile.schema.json builtin/*.json
var files embed.FS

var (
	schemaOnce sync.Once
	schema     *jsonschema.Schema
	schemaErr  error
)

// SchemaJSON returns the embedded printer profile schema.
func SchemaJSON() []byte {
	b, _ := files.ReadFile("schema/profile.schema.json")
	return b
}

func compiled() (*jsonschema.Schema, error) {
	schemaOnce.Do(func() {
		c := jsonschema.NewCompiler()
		c.Draft = jsonschema.Draft2020
		const url = "https://labelkit.internal/schemas/printer-profile/1.0.json"
		if err := c.AddResource(url, bytes.NewReader(SchemaJSON())); err != nil {
			schemaErr = err
			return
		}
		schema, schemaErr = c.Compile(url)
	})
	return schema, schemaErr
}

// Parse validates a profile document against the schema and decodes it.
func Parse(b []byte) (*Profile, error) {
	var doc any
	dec := json.NewDecoder(bytes.NewReader(b))
	dec.UseNumber()
	if err := dec.Decode(&doc); err != nil {
		return nil, fmt.Errorf("profile: invalid JSON: %w", err)
	}
	s, err := compiled()
	if err != nil {
		return nil, fmt.Errorf("profile: schema: %w", err)
	}
	if err := s.Validate(doc); err != nil {
		return nil, fmt.Errorf("profile: %w", err)
	}
	var p Profile
	if err := json.Unmarshal(b, &p); err != nil {
		return nil, fmt.Errorf("profile: %w", err)
	}
	return &p, nil
}

// LoadFile reads a profile JSON file.
func LoadFile(path string) (*Profile, error) {
	b, err := os.ReadFile(path)
	if err != nil {
		return nil, err
	}
	return Parse(b)
}

// Builtin returns a copy of a built-in profile by ID.
func Builtin(id string) (*Profile, error) {
	b, err := files.ReadFile("builtin/" + id + ".json")
	if err != nil {
		return nil, fmt.Errorf("profile: no built-in profile %q (have %s)", id, strings.Join(BuiltinIDs(), ", "))
	}
	return Parse(b)
}

// BuiltinIDs lists the built-in profile IDs.
func BuiltinIDs() []string {
	entries, _ := fs.ReadDir(files, "builtin")
	var ids []string
	for _, e := range entries {
		ids = append(ids, strings.TrimSuffix(e.Name(), ".json"))
	}
	sort.Strings(ids)
	return ids
}

// Resolve loads ref as a built-in ID or a file path.
func Resolve(ref string) (*Profile, error) {
	if _, err := os.Stat(ref); err == nil {
		return LoadFile(ref)
	}
	return Builtin(ref)
}
