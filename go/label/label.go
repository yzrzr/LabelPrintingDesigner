// Package label is the SDK entry point: template + data → IR → 1-bit label
// bitmaps → printer job. Printing lives in the printer package (encoders and
// transports selected by a printer profile).
//
//	fonts := fontreg.New()
//	_ = fonts.LoadManifestFile("fonts/manifest.json")
//	tpl, _ := label.LoadTemplateFile("order.label.json")
//	res, _ := label.Render(tpl, data, label.Options{Fonts: fonts})
//	prof, _ := profile.Builtin("4barcode-3b-t362u")
//	p, _ := printer.Open(prof, printer.Options{})
//	_, _ = p.Print(ctx, res.Job("order"))
package label

import (
	"bytes"
	"encoding/json"
	"fmt"
	"runtime/debug"

	"github.com/yzrzr/LabelPrintingDesigner/go/internal/ir"
	"github.com/yzrzr/LabelPrintingDesigner/go/internal/layout"
	"github.com/yzrzr/LabelPrintingDesigner/go/internal/render"
	"github.com/yzrzr/LabelPrintingDesigner/go/internal/template"
	"github.com/yzrzr/LabelPrintingDesigner/go/printer"
)

type (
	// Template is a loaded, schema-validated label template.
	Template = template.Template
	// Document is the resolved layout IR (spec/schema/ir-1.0.json).
	Document = ir.Document
	Warning  = ir.Warning
	// Options configures binding and layout (fonts, $now, limits, images).
	Options     = layout.Options
	FontMode    = layout.FontMode
	ImageLoader = layout.ImageLoader
	Limits      = layout.Limits
)

const (
	FontFallbackWarn = layout.FontFallbackWarn
	FontStrict       = layout.FontStrict
)

var (
	// ErrLimitExceeded is wrapped by Render when a batch limit is hit.
	ErrLimitExceeded = printer.ErrLimitExceeded
)

const (
	DefaultMaxLabels      = layout.DefaultMaxLabels
	DefaultMaxRowsPerList = layout.DefaultMaxRowsPerList
)

// DefaultLimits returns the P0 limits. Changing the result does not affect later renders.
func DefaultLimits() Limits { return layout.DefaultLimits() }

// LoadTemplate validates (schema, version, migrations) and decodes a template.
func LoadTemplate(b []byte) (*Template, error) { return template.Load(b) }

// LoadTemplateFile reads and loads a template file.
func LoadTemplateFile(path string) (*Template, error) { return template.LoadFile(path) }

// TemplateSchema returns the embedded label-template JSON Schema.
func TemplateSchema() []byte { return template.SchemaJSON() }

// Result is a rendered job.
type Result struct {
	Template *Template
	IR       *Document
	Pages    []printer.Page
	Warnings []Warning
}

// MaxDataJSON bounds DecodeData input.
const MaxDataJSON = 16 << 20

// Render binds data, lays out and rasterizes every label.
// A panic from a bad template or data value becomes an error.
func Render(t *Template, data any, opt Options) (res *Result, err error) {
	defer func() {
		if r := recover(); r != nil {
			res, err = nil, fmt.Errorf("label: render panic: %v\n%s", r, debug.Stack())
		}
	}()
	doc, err := layout.Layout(t, data, opt)
	if err != nil {
		return nil, err
	}
	pages, err := render.Rasterize(doc, opt.Fonts)
	if err != nil {
		return nil, err
	}
	res = &Result{Template: t, IR: doc, Warnings: doc.Warnings}
	for _, p := range pages {
		res.Pages = append(res.Pages, printer.Page{Bitmap: p.Bitmap, Copies: p.Copies})
	}
	return res, nil
}

// Job builds a printer job (label size, media, print settings, pages).
func (r *Result) Job(name string) *printer.Job {
	t := r.Template
	if name == "" {
		name = t.Meta.Name
	}
	if name == "" {
		name = "label"
	}
	return &printer.Job{
		Name:            name,
		WidthMm:         t.Page.Width,
		HeightMm:        t.Page.Height,
		Media:           printer.Media{Type: t.MediaType(), GapMm: t.GapMm(), OffsetMm: t.Page.Media.Offset},
		PrintDirection:  t.Page.PrintDirection,
		Density:         t.PrintProfile.Density,
		Speed:           t.PrintProfile.Speed,
		DPI:             t.DPI(),
		Pages:           r.Pages,
		TemplateID:      t.Meta.ID,
		TemplateVersion: t.Meta.Version,
	}
}

// DecodeData decodes JSON print data (numbers as float64, like JavaScript).
func DecodeData(b []byte) (any, error) {
	if len(b) > MaxDataJSON {
		return nil, fmt.Errorf("label: data JSON exceeds %d bytes", MaxDataJSON)
	}
	b = bytes.TrimSpace(b)
	if len(b) == 0 {
		return map[string]any{}, nil
	}
	var v any
	if err := json.Unmarshal(b, &v); err != nil {
		return nil, fmt.Errorf("label: invalid data JSON: %w", err)
	}
	return v, nil
}
