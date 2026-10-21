// Package labelkit is the SDK entry point: template + data → IR → 1-bit
// label bitmaps. Printing lives in the printer package (encoders and
// transports selected by a printer profile).
//
//	fonts := fontreg.New()
//	_ = fonts.LoadManifestFile("fonts/manifest.json")
//	tpl, _ := template.LoadFile("order.label.json")
//	res, _ := labelkit.Render(tpl, data, labelkit.RenderOptions{Fonts: fonts})
//	// res.Pages[i].Bitmap is 1 = black, res.IR is the resolved layout.
package labelkit

import (
	"bytes"
	"encoding/json"
	"fmt"

	"corp.internal/labelkit/ir"
	"corp.internal/labelkit/layout"
	"corp.internal/labelkit/render"
	"corp.internal/labelkit/template"
)

// RenderOptions configures binding and layout (fonts, $now, limits, images).
type RenderOptions = layout.Options

const (
	FontFallbackWarn = layout.FontFallbackWarn
	FontStrict       = layout.FontStrict
)

// Result is a rendered job.
type Result struct {
	IR       *ir.Document
	Pages    []render.Page
	Warnings []ir.Warning
}

// Render binds data, lays out and rasterizes every label.
func Render(t *template.Template, data any, opt RenderOptions) (*Result, error) {
	doc, err := layout.Layout(t, data, opt)
	if err != nil {
		return nil, err
	}
	pages, err := render.Rasterize(doc, opt.Fonts)
	if err != nil {
		return nil, err
	}
	return &Result{IR: doc, Pages: pages, Warnings: doc.Warnings}, nil
}

// DecodeData decodes JSON print data (numbers as float64, like JavaScript).
func DecodeData(b []byte) (any, error) {
	b = bytes.TrimSpace(b)
	if len(b) == 0 {
		return map[string]any{}, nil
	}
	var v any
	if err := json.Unmarshal(b, &v); err != nil {
		return nil, fmt.Errorf("labelkit: invalid data JSON: %w", err)
	}
	return v, nil
}
