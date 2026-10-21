// Package render rasterizes IR pages into 1-bit label bitmaps
// (spec/docs/layout-rules.md §2–§9). Output depends only on DPI and label
// size; printer specifics (polarity, origin offset) belong to encoders.
package render

import (
	"fmt"
	"math"

	"github.com/yzrzr/LabelPrintingDesigner/go/bitmap"
	"github.com/yzrzr/LabelPrintingDesigner/go/fontreg"
	"github.com/yzrzr/LabelPrintingDesigner/go/internal/ir"
	"github.com/yzrzr/LabelPrintingDesigner/go/internal/layout"
	"github.com/yzrzr/LabelPrintingDesigner/go/internal/raster"

	"golang.org/x/image/font/sfnt"
	"golang.org/x/image/math/fixed"
)

// Page is one rendered label.
type Page struct {
	Bitmap *bitmap.Mono
	Copies int
}

// Rasterize renders every IR page.
func Rasterize(doc *ir.Document, fonts *fontreg.Registry) ([]Page, error) {
	r := &rasterizer{fonts: fonts, res: map[string]*fontreg.Resolution{}}
	pages := make([]Page, 0, len(doc.Pages))
	for _, p := range doc.Pages {
		m := bitmap.New(doc.WidthDots, doc.HeightDots)
		for i := range p.Ops {
			if err := r.op(m, &p.Ops[i]); err != nil {
				return nil, fmt.Errorf("render: page %d op %d (%s %s): %w", p.Index, i, p.Ops[i].Op, p.Ops[i].ElementID, err)
			}
		}
		pages = append(pages, Page{Bitmap: m, Copies: p.Copies})
	}
	return pages, nil
}

type rasterizer struct {
	fonts *fontreg.Registry
	res   map[string]*fontreg.Resolution
}

// layer is an element-local drawing surface with ink and cover masks.
type layer struct {
	x, y       int
	ink, cover *bitmap.Mono
}

func newLayer(r ir.Rect) *layer {
	return &layer{x: r.X, y: r.Y, ink: bitmap.New(r.W, r.H), cover: bitmap.New(r.W, r.H)}
}

// paint marks absolute pixel (px, py) as covered with the given ink.
func (l *layer) paint(px, py int, black bool) {
	x, y := px-l.x, py-l.y
	if !l.cover.In(x, y) {
		return
	}
	l.cover.Set(x, y, true)
	l.ink.Set(x, y, black)
}

func (l *layer) fill(x0, y0, x1, y1 int, black bool) {
	for y := y0; y < y1; y++ {
		for x := x0; x < x1; x++ {
			l.paint(x, y, black)
		}
	}
}

func (l *layer) composite(dst *bitmap.Mono) {
	for y := 0; y < l.cover.H; y++ {
		for x := 0; x < l.cover.W; x++ {
			if l.cover.Get(x, y) {
				dst.Set(l.x+x, l.y+y, l.ink.Get(x, y))
			}
		}
	}
}

func (r *rasterizer) op(dst *bitmap.Mono, o *ir.Op) error {
	var bounds ir.Rect
	if o.Rotation != 0 && o.Frame != nil {
		bounds = *o.Frame
	} else {
		bounds = opBounds(o)
	}
	if bounds.W <= 0 || bounds.H <= 0 {
		return nil
	}
	l := newLayer(bounds)
	var err error
	switch o.Op {
	case "rect":
		drawRect(l, o)
	case "line":
		drawLine(l, o)
	case "barcode":
		x := o.X + o.QuietDots
		for i, w := range o.Bars {
			if i%2 == 0 {
				l.fill(x, o.Y, x+w, o.Y+o.H, true)
			}
			x += w
		}
	case "qrcode":
		off := o.QuietZone * o.ModuleDots
		for y, row := range o.Matrix {
			for x := 0; x < len(row); x++ {
				if row[x] == '1' {
					px, py := o.X+off+x*o.ModuleDots, o.Y+off+y*o.ModuleDots
					l.fill(px, py, px+o.ModuleDots, py+o.ModuleDots, true)
				}
			}
		}
	case "bitmap":
		var m *bitmap.Mono
		m, err = bitmap.FromBase64(o.W, o.H, o.Data)
		if err == nil {
			for y := 0; y < o.H; y++ {
				for x := 0; x < o.W; x++ {
					l.paint(o.X+x, o.Y+y, m.Get(x, y))
				}
			}
		}
	case "text":
		err = r.drawText(l, o)
	default:
		return fmt.Errorf("unknown op %q", o.Op)
	}
	if err != nil {
		return err
	}
	if o.Rotation != 0 && o.Frame != nil {
		f := o.Frame
		ink, cover := l.ink.Rotate(o.Rotation), l.cover.Rotate(o.Rotation)
		x, y := f.X, f.Y
		if o.Rotation == 90 || o.Rotation == 270 {
			x = f.X + floorDiv(f.W-f.H, 2)
			y = f.Y + floorDiv(f.H-f.W, 2)
		}
		l = &layer{x: x, y: y, ink: ink, cover: cover}
	}
	l.composite(dst)
	return nil
}

func floorDiv(a, b int) int { return int(math.Floor(float64(a) / float64(b))) }

func opBounds(o *ir.Op) ir.Rect {
	if o.Op == "line" {
		x0, x1 := min(o.X1, o.X2), max(o.X1, o.X2)
		y0, y1 := min(o.Y1, o.Y2), max(o.Y1, o.Y2)
		t := o.ThicknessDots
		return ir.Rect{X: x0 - t, Y: y0 - t, W: x1 - x0 + 2*t + 1, H: y1 - y0 + 2*t + 1}
	}
	return ir.Rect{X: o.X, Y: o.Y, W: o.W, H: o.H}
}

// ---- rect ----

func insideRounded(px, py float64, x0, y0, x1, y1, r float64) bool {
	if px < x0 || py < y0 || px > x1 || py > y1 {
		return false
	}
	if r <= 0 {
		return true
	}
	cx, cy := px, py
	switch {
	case px < x0+r:
		cx = x0 + r
	case px > x1-r:
		cx = x1 - r
	}
	switch {
	case py < y0+r:
		cy = y0 + r
	case py > y1-r:
		cy = y1 - r
	}
	dx, dy := px-cx, py-cy
	return float64(dx*dx)+float64(dy*dy) <= float64(r*r)
}

func drawRect(l *layer, o *ir.Op) {
	x0, y0, x1, y1 := float64(o.X), float64(o.Y), float64(o.X+o.W), float64(o.Y+o.H)
	b := float64(o.BorderDots)
	r := float64(o.RadiusDots)
	ri := math.Max(0, r-b)
	for py := o.Y; py < o.Y+o.H; py++ {
		for px := o.X; px < o.X+o.W; px++ {
			cx, cy := float64(px)+0.5, float64(py)+0.5
			if !insideRounded(cx, cy, x0, y0, x1, y1, r) {
				continue
			}
			border := b > 0 && !insideRounded(cx, cy, x0+b, y0+b, x1-b, y1-b, ri)
			switch o.Fill {
			case "black":
				l.paint(px, py, true)
			case "white":
				l.paint(px, py, border)
			default:
				if border {
					l.paint(px, py, true)
				}
			}
		}
	}
}

// ---- line ----

func dashOn(pos int, dash []int) bool {
	if len(dash) != 2 || dash[0] <= 0 {
		return true
	}
	period := dash[0] + dash[1]
	return pos%period < dash[0]
}

func drawLine(l *layer, o *ir.Op) {
	t := o.ThicknessDots
	switch {
	case o.Y1 == o.Y2:
		n := abs(o.X2 - o.X1)
		if n == 0 {
			l.fill(o.X1, o.Y1, o.X1+t, o.Y1+t, true)
			return
		}
		for i := 0; i < n; i++ {
			if !dashOn(i, o.DashDots) {
				continue
			}
			x := o.X1 + i
			if o.X2 < o.X1 {
				x = o.X1 - 1 - i
			}
			l.fill(x, o.Y1, x+1, o.Y1+t, true)
		}
	case o.X1 == o.X2:
		n := abs(o.Y2 - o.Y1)
		for i := 0; i < n; i++ {
			if !dashOn(i, o.DashDots) {
				continue
			}
			y := o.Y1 + i
			if o.Y2 < o.Y1 {
				y = o.Y1 - 1 - i
			}
			l.fill(o.X1, y, o.X1+t, y+1, true)
		}
	default:
		drawDiagonal(l, o)
	}
}

// drawDiagonal fills each (dash) segment of a slanted line as a quadrilateral
// on a grid anchored at floor(min − t/2 − 1) (layout-rules §7.1).
func drawDiagonal(l *layer, o *ir.Op) {
	t := float64(o.ThicknessDots)
	sx, sy, ex, ey := float64(o.X1), float64(o.Y1), float64(o.X2), float64(o.Y2)
	half := float64(t/2) + 1
	bx := math.Floor(math.Min(sx, ex) - half)
	by := math.Floor(math.Min(sy, ey) - half)
	bw := int(math.Ceil(math.Max(sx, ex)+half) - bx)
	bh := int(math.Ceil(math.Max(sy, ey)+half) - by)
	dx, dy := o.X2-o.X1, o.Y2-o.Y1
	length := math.Sqrt(float64(dx*dx + dy*dy))
	ux, uy := (ex-sx)/length, (ey-sy)/length
	nx, ny := float64(float64(-uy*t)/2), float64(float64(ux*t)/2)
	set := func(x, y int) { l.paint(int(bx)+x, int(by)+y, true) }
	seg := func(a, b float64) {
		ax, ay := sx+float64(ux*a)-bx, sy+float64(uy*a)-by
		cx, cy := sx+float64(ux*b)-bx, sy+float64(uy*b)-by
		raster.Polygon(bw, bh, [][2]float64{{ax + nx, ay + ny}, {cx + nx, cy + ny}, {cx - nx, cy - ny}, {ax - nx, ay - ny}}, set)
	}
	if len(o.DashDots) == 2 {
		on, off := float64(o.DashDots[0]), float64(o.DashDots[1])
		for a := 0.0; a < length; a += on + off {
			seg(a, math.Min(length, a+on))
		}
	} else {
		seg(0, length)
	}
}

func abs(v int) int {
	if v < 0 {
		return -v
	}
	return v
}

// ---- text ----

func (r *rasterizer) resolve(f *ir.Font) (*fontreg.Resolution, error) {
	key := fmt.Sprintf("%s|%d|%v", f.Family, f.Weight, f.Italic)
	if res, ok := r.res[key]; ok {
		return res, nil
	}
	res, err := layout.ResolveFont(r.fonts, f.Family, f.Weight, f.Italic)
	if err != nil {
		return nil, err
	}
	r.res[key] = res
	return res, nil
}

func (r *rasterizer) drawText(l *layer, o *ir.Op) error {
	if o.Font == nil {
		return fmt.Errorf("text op without font")
	}
	res, err := r.resolve(o.Font)
	if err != nil {
		return err
	}
	s := o.Font.SizeDots
	shaper := &layout.Shaper{Res: res, SizeDots: s}
	shear := o.Font.Italic && !res.Face.Italic
	// Glyph mask in text-box coordinates (layout-rules §4.7).
	w, h := o.W, o.H
	glyphs := bitmap.New(w, h)
	face := res.Face
	t := max(1, roundHalfAway(s*0.06))
	for _, line := range o.Lines {
		pen := float64(line.X)
		base := float64(line.Baseline)
		for _, g := range shaper.Shape([]rune(line.Text)) {
			if g.Rune != ' ' {
				drawGlyph(glyphs, g.Face.Outline(g.Index), pen, base, s/float64(g.Face.UnitsPerEm), shear)
			}
			pen += g.Advance + o.LetterSpacingDots + line.ExtraSpacing
		}
		x0, x1 := line.X, line.X+roundHalfAway(line.Width)
		if o.Underline {
			glyphs.FillRect(x0, line.Baseline+max(1, roundHalfAway(s*0.1)), x1, line.Baseline+max(1, roundHalfAway(s*0.1))+t, true)
		}
		if o.Strikethrough {
			y := line.Baseline - roundHalfAway(float64(face.Ascent)*s/float64(face.UnitsPerEm)*0.3)
			glyphs.FillRect(x0, y, x1, y+t, true)
		}
	}
	for y := 0; y < h; y++ {
		for x := 0; x < w; x++ {
			g := glyphs.Get(x, y)
			if o.Reverse {
				l.paint(o.X+x, o.Y+y, !g)
			} else if g {
				l.paint(o.X+x, o.Y+y, true)
			}
		}
	}
	return nil
}

// drawGlyph fills one glyph outline into m. Each glyph is rasterized on its
// own grid whose origin is the floor of its outline's bounding box, and
// pixels with coverage ≥ 0.5 are OR-ed into m.
func drawGlyph(m *bitmap.Mono, segs []sfnt.Segment, penX, baseline, scale float64, shear bool) {
	if len(segs) == 0 {
		return
	}
	// sfnt outlines are 26.6 fixed point with y down; the formulas below use
	// font units with y up.
	tx := func(p fixed.Point26_6) (float64, float64) {
		x, y := float64(p.X)/64, -float64(p.Y)/64
		X := penX + float64(x*scale)
		Y := baseline - float64(y*scale)
		if shear {
			X = X + float64(0.2*(baseline-Y))
		}
		return X, Y
	}
	minX, minY := math.Inf(1), math.Inf(1)
	maxX, maxY := math.Inf(-1), math.Inf(-1)
	for _, sg := range segs {
		n := 1
		switch sg.Op {
		case sfnt.SegmentOpQuadTo:
			n = 2
		case sfnt.SegmentOpCubeTo:
			n = 3
		}
		for k := 0; k < n; k++ {
			X, Y := tx(sg.Args[k])
			minX, maxX = math.Min(minX, X), math.Max(maxX, X)
			minY, maxY = math.Min(minY, Y), math.Max(maxY, Y)
		}
	}
	gx0, gy0 := int(math.Floor(minX)), int(math.Floor(minY))
	gw, gh := int(math.Ceil(maxX))-gx0+1, int(math.Ceil(maxY))-gy0+1
	if gx0 >= m.W || gy0 >= m.H || gx0+gw <= 0 || gy0+gh <= 0 {
		return
	}
	z := raster.New(gw, gh)
	fx, fy := float64(gx0), float64(gy0)
	for _, sg := range segs {
		switch sg.Op {
		case sfnt.SegmentOpMoveTo:
			x, y := tx(sg.Args[0])
			z.MoveTo(x-fx, y-fy)
		case sfnt.SegmentOpLineTo:
			x, y := tx(sg.Args[0])
			z.LineTo(x-fx, y-fy)
		case sfnt.SegmentOpQuadTo:
			x1, y1 := tx(sg.Args[0])
			x, y := tx(sg.Args[1])
			z.QuadTo(x1-fx, y1-fy, x-fx, y-fy)
		case sfnt.SegmentOpCubeTo:
			x1, y1 := tx(sg.Args[0])
			x2, y2 := tx(sg.Args[1])
			x, y := tx(sg.Args[2])
			z.CubeTo(x1-fx, y1-fy, x2-fx, y2-fy, x-fx, y-fy)
		}
	}
	z.ClosePath()
	z.Mask(func(x, y int) { m.Set(gx0+x, gy0+y, true) })
}

func roundHalfAway(v float64) int { return int(math.Round(v)) }
