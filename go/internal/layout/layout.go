// Package layout binds data to a template and resolves it into IR
// (spec/schema/ir-1.0.json) following spec/docs/layout-rules.md: data
// binding, text layout, list expansion, pagination and mm → dot rounding.
package layout

import (
	"context"
	"errors"
	"fmt"
	"math"
	"strconv"
	"strings"
	"time"

	"github.com/yzrzr/LabelPrintingDesigner/go/fontreg"
	"github.com/yzrzr/LabelPrintingDesigner/go/internal/expr"
	"github.com/yzrzr/LabelPrintingDesigner/go/internal/ir"
	"github.com/yzrzr/LabelPrintingDesigner/go/internal/template"
)

// FontMode controls what happens when a requested font is unavailable.
type FontMode int

const (
	// FontFallbackWarn falls back (fallback list → default font) and warns.
	FontFallbackWarn FontMode = iota
	// FontStrict refuses to render when a family is missing or its
	// fingerprint differs from the template.
	FontStrict
)

// ImageLoader fetches image bytes for a non-embedded src (URL or path).
type ImageLoader func(ctx context.Context, src string) ([]byte, error)

// Limits bounds a single render/print job (requirements 3.5.3).
type Limits struct {
	MaxLabels      int // total labels incl. copies; default 500
	MaxRowsPerList int // list items per label; default 200
}

// DefaultLimits are the P0 defaults.
var DefaultLimits = Limits{MaxLabels: 500, MaxRowsPerList: 200}

// ErrLimitExceeded is wrapped by errors for exceeded batch limits.
var ErrLimitExceeded = errors.New("batch limit exceeded")

type Options struct {
	Fonts    *fontreg.Registry
	FontMode FontMode
	// Now is the value of $now (default time.Now()).
	Now time.Time
	// Location is used for dates without zone (default time.Local).
	Location *time.Location
	// Images loads URL / path image sources; nil disables external images.
	Images ImageLoader
	// StrictImages turns image load failures into errors.
	StrictImages bool
	Limits       Limits
	// Copies overrides printProfile.copies when > 0.
	Copies  int
	Context context.Context
}

type ctx struct {
	t      *template.Template
	opt    Options
	dpi    float64
	doc    *ir.Document
	env    *expr.Env
	elID   string
	seen   map[string]bool
	fontOK map[string]bool
	images map[string]*decodedImage
}

// D converts millimetres to dots (layout-rules §1).
func D(mm float64, dpi int) int {
	return int(math.Round(mm * float64(dpi) / 25.4))
}

func (c *ctx) d(mm float64) int { return D(mm, int(c.dpi)) }

func (c *ctx) dMin1(mm float64) int {
	if v := c.d(mm); v > 1 {
		return v
	}
	return 1
}

func (c *ctx) warn(code, msg string) {
	key := code + "\x00" + c.elID + "\x00" + msg
	if c.seen[key] {
		return
	}
	c.seen[key] = true
	c.doc.Warnings = append(c.doc.Warnings, ir.Warning{Code: code, Message: msg, ElementID: c.elID})
}

// Layout resolves template + data into IR. data is a decoded JSON value: an
// object (one record) or an array (one record per element).
func Layout(t *template.Template, data any, opt Options) (*ir.Document, error) {
	if opt.Fonts == nil {
		return nil, errors.New("layout: Options.Fonts is required")
	}
	if opt.Now.IsZero() {
		opt.Now = time.Now()
	}
	if opt.Location == nil {
		opt.Location = time.Local
	}
	if opt.Limits.MaxLabels <= 0 {
		opt.Limits.MaxLabels = DefaultLimits.MaxLabels
	}
	if opt.Limits.MaxRowsPerList <= 0 {
		opt.Limits.MaxRowsPerList = DefaultLimits.MaxRowsPerList
	}
	if opt.Context == nil {
		opt.Context = context.Background()
	}
	dpi := t.DPI()
	doc := &ir.Document{
		IRVersion:      ir.Version,
		TemplateID:     t.Meta.ID,
		DPI:            dpi,
		WidthDots:      D(t.Page.Width, dpi),
		HeightDots:     D(t.Page.Height, dpi),
		PrintDirection: t.Page.PrintDirection,
		Media: ir.Media{
			Type: t.MediaType(), GapMm: t.GapMm(), OffsetMm: t.Page.Media.Offset,
			GapDots: D(t.GapMm(), dpi), OffsetDots: D(t.Page.Media.Offset, dpi),
		},
		Warnings: []ir.Warning{},
		Pages:    []ir.Page{},
	}
	c := &ctx{t: t, opt: opt, dpi: float64(dpi), doc: doc, seen: map[string]bool{}, fontOK: map[string]bool{}, images: map[string]*decodedImage{}}
	c.env = &expr.Env{Location: opt.Location, Warn: c.warn}
	if t.Page.Columns != nil && t.Page.Columns.Count > 1 {
		c.warn("feature-unsupported", "multi-column labels are not supported in 1.0; rendering one column")
	}
	if t.PrintProfile.RenderMode == "native" {
		c.warn("feature-unsupported", "renderMode native is not supported in 1.0; using bitmap")
	}

	records := []any{data}
	if arr, ok := data.([]any); ok {
		records = arr
	}
	jobCopies := t.PrintProfile.Copies
	if opt.Copies > 0 {
		jobCopies = opt.Copies
	}
	if jobCopies <= 0 {
		jobCopies = 1
	}
	now := opt.Now.In(opt.Location).Format(time.RFC3339)
	total := 0
	for ri, rec := range records {
		base := &expr.Scope{Root: rec, Vars: map[string]any{"$now": now, "$copy": float64(1)}}
		scopes := []*expr.Scope{base}
		if t.DataBinding.Mode == "perItem" {
			scopes = nil
			alias := t.DataBinding.ItemAlias
			if alias == "" {
				alias = "item"
			}
			v, _, err := expr.Lookup(base, t.DataBinding.Source)
			if err != nil {
				return nil, fmt.Errorf("layout: dataBinding.source: %w", err)
			}
			items, _ := v.([]any)
			for i, it := range items {
				scopes = append(scopes, base.With(map[string]any{alias: it, "$index": float64(i + 1)}))
			}
		}
		for _, sc := range scopes {
			copies := jobCopies
			if cs := t.DataBinding.Copies; cs != "" {
				s, err := expr.Interpolate(cs, sc, c.env)
				if err != nil {
					return nil, fmt.Errorf("layout: dataBinding.copies: %w", err)
				}
				n, err := strconv.Atoi(strings.TrimSpace(s))
				if err != nil || n < 1 {
					f, ferr := strconv.ParseFloat(strings.TrimSpace(s), 64)
					if ferr != nil || f < 1 {
						n = 1
					} else {
						n = int(f)
					}
				}
				copies = n * jobCopies
			}
			pages, err := c.pageCount(t.Elements, sc)
			if err != nil {
				return nil, err
			}
			for p := 1; p <= pages; p++ {
				total += copies
				if total > opt.Limits.MaxLabels {
					return nil, fmt.Errorf("layout: job has more than %d labels (incl. copies): %w", opt.Limits.MaxLabels, ErrLimitExceeded)
				}
				ps := sc.With(map[string]any{"$page": float64(p), "$pages": float64(pages)})
				var ops []ir.Op
				for i := range t.Elements {
					o, err := c.element(&t.Elements[i], ps, 0, 0, p, pages)
					if err != nil {
						return nil, err
					}
					ops = append(ops, o...)
				}
				if ops == nil {
					ops = []ir.Op{}
				}
				doc.Pages = append(doc.Pages, ir.Page{Index: len(doc.Pages) + 1, Record: ri, Page: p, Pages: pages, Copies: copies, Ops: ops})
			}
		}
	}
	return doc, nil
}

func (c *ctx) listItems(e *template.Element, scope *expr.Scope) ([]any, error) {
	v, ok, err := expr.Lookup(scope, e.List.Source)
	if err != nil {
		return nil, fmt.Errorf("layout: list %q source: %w", e.ID, err)
	}
	if !ok || v == nil {
		c.elID = e.ID
		c.warn("variable-missing", fmt.Sprintf("list source %s is missing", e.List.Source))
		return nil, nil
	}
	items, isArr := v.([]any)
	if !isArr {
		return nil, fmt.Errorf("layout: list %q: %s is not an array", e.ID, e.List.Source)
	}
	if len(items) > c.opt.Limits.MaxRowsPerList {
		return nil, fmt.Errorf("layout: list %q has %d rows, limit is %d: %w", e.ID, len(items), c.opt.Limits.MaxRowsPerList, ErrLimitExceeded)
	}
	return items, nil
}

func (c *ctx) rowsPerPage(e *template.Element) (int, error) {
	l := e.List
	hh, fh := 0.0, 0.0
	if l.Header != nil {
		hh = l.Header.Height
	}
	if l.Footer != nil {
		fh = l.Footer.Height
	}
	rows := int(math.Floor((e.Height-hh-fh)/l.RowHeight + 1e-9))
	if rows < 1 {
		return 0, fmt.Errorf("layout: list %q has no room for a row", e.ID)
	}
	return rows, nil
}

func (c *ctx) pageCount(els []template.Element, scope *expr.Scope) (int, error) {
	pages := 1
	for i := range els {
		e := &els[i]
		if e.List == nil || !e.IsPrintable() || e.List.Overflow != "paginate" {
			continue
		}
		if vis, _ := expr.Condition(scope, e.VisibleIf); !vis {
			continue
		}
		items, err := c.listItems(e, scope)
		if err != nil {
			return 0, err
		}
		rows, err := c.rowsPerPage(e)
		if err != nil {
			return 0, err
		}
		if n := (len(items) + rows - 1) / rows; n > pages {
			pages = n
		}
	}
	return pages, nil
}

// box returns the element box in dots for absolute mm position.
func (c *ctx) box(x, y, w, h float64) ir.Rect {
	x0, y0 := c.d(x), c.d(y)
	return ir.Rect{X: x0, Y: y0, W: c.d(x+w) - x0, H: c.d(y+h) - y0}
}

func (c *ctx) element(e *template.Element, scope *expr.Scope, ox, oy float64, page, pages int) ([]ir.Op, error) {
	c.elID = e.ID
	if !e.IsPrintable() {
		return nil, nil
	}
	switch e.ShowOn {
	case "firstPage":
		if page != 1 {
			return nil, nil
		}
	case "lastPage":
		if page != pages {
			return nil, nil
		}
	}
	if e.VisibleIf != "" {
		vis, ok := expr.Condition(scope, e.VisibleIf)
		if !ok {
			c.warn("feature-unsupported", fmt.Sprintf("visibleIf %q uses syntax outside the 1.0 subset; element is shown", e.VisibleIf))
		}
		if !vis {
			return nil, nil
		}
	}
	ax, ay := ox+e.X, oy+e.Y
	b := c.box(ax, ay, e.Width, e.Height)
	var ops []ir.Op
	var err error
	switch e.Type {
	case "text":
		ops, err = c.textElement(e, scope, b)
	case "image":
		ops, err = c.imageElement(e, scope, b)
	case "barcode":
		ops, err = c.barcodeElement(e, scope, b)
	case "qrcode":
		ops, err = c.qrElement(e, scope, b)
	case "line":
		ops = c.lineElement(e, ax, ay)
	case "rect":
		ops = c.rectElement(e, b)
	case "list":
		if e.Rotation != 0 {
			c.warn("feature-unsupported", "list regions cannot be rotated; rotation ignored")
		}
		return c.listElement(e, scope, ax, ay, page, pages)
	}
	if err != nil {
		return nil, fmt.Errorf("layout: element %q: %w", e.ID, err)
	}
	// Lines take their direction from x2/y2 and ignore rotation (§7.1).
	if e.Rotation != 0 && e.Type != "list" && e.Type != "line" {
		frame := b
		for i := range ops {
			ops[i].Rotation = e.Rotation
			ops[i].Frame = &frame
		}
	}
	for i := range ops {
		ops[i].ElementID = e.ID
	}
	return ops, nil
}

func (c *ctx) listElement(e *template.Element, scope *expr.Scope, ax, ay float64, page, pages int) ([]ir.Op, error) {
	l := e.List
	items, err := c.listItems(e, scope)
	if err != nil {
		return nil, err
	}
	rows, err := c.rowsPerPage(e)
	if err != nil {
		return nil, err
	}
	alias := l.ItemAlias
	if alias == "" {
		alias = "item"
	}
	ls := scope.With(map[string]any{"$count": float64(len(items))})
	var ops []ir.Op
	emit := func(els []template.Element, sc *expr.Scope, ox, oy float64) error {
		for i := range els {
			o, err := c.element(&els[i], sc, ox, oy, page, pages)
			if err != nil {
				return err
			}
			ops = append(ops, o...)
		}
		return nil
	}
	hh := 0.0
	if l.Header != nil {
		hh = l.Header.Height
		if err := emit(l.Header.Elements, ls, ax, ay); err != nil {
			return nil, err
		}
	}
	start, end := 0, len(items)
	indicator := false
	if l.Overflow == "paginate" {
		start = (page - 1) * rows
		if start > len(items) {
			start = len(items)
		}
		if end > start+rows {
			end = start + rows
		}
	} else if len(items) > rows {
		end = rows
		if l.TruncateIndicator != nil {
			end = rows - 1
			indicator = true
		}
	}
	shown := end - start
	if indicator {
		shown++
	}
	var separator func(k int) ir.Op
	if sep := l.RowSeparator; sep != nil {
		t := sep.Thickness
		if t == 0 {
			t = 0.125
		}
		td := c.dMin1(t)
		style := sep.Style
		if style == "" {
			style = "solid"
		}
		separator = func(k int) ir.Op {
			rowY := ay + hh + float64(float64(k)*l.RowHeight)
			y := c.d(rowY+l.RowHeight) - td
			return ir.Op{Op: "line", ElementID: e.ID, X1: c.d(ax), Y1: y, X2: c.d(ax + e.Width), Y2: y, ThicknessDots: td, Style: style, DashDots: defaultDash(style, td)}
		}
	}
	for k := start; k < end; k++ {
		rs := ls.With(map[string]any{alias: items[k], "$index": float64(k + 1)})
		if err := emit(l.Row.Elements, rs, ax, ay+hh+float64(float64(k-start)*l.RowHeight)); err != nil {
			return nil, err
		}
		if separator != nil && k-start < shown-1 {
			ops = append(ops, separator(k-start))
		}
	}
	c.elID = e.ID
	if indicator {
		ti := l.TruncateIndicator
		ry := ay + hh + float64(float64(end-start)*l.RowHeight)
		b := c.box(ax, ry, e.Width, l.RowHeight)
		text, err := expr.Interpolate(ti.Content, ls, c.env)
		if err != nil {
			return nil, fmt.Errorf("layout: list %q truncateIndicator: %w", e.ID, err)
		}
		tp := &template.TextProps{Font: ti.Font, Align: ti.Align, VAlign: "middle", Overflow: "ellipsis"}
		op, err := c.textOp(tp, text, b, "truncate-indicator")
		if err != nil {
			return nil, err
		}
		op.ElementID = e.ID
		ops = append(ops, op)
	}
	if l.Footer != nil && page == pages {
		if err := emit(l.Footer.Elements, ls, ax, ay+e.Height-l.Footer.Height); err != nil {
			return nil, err
		}
	}
	return ops, nil
}
