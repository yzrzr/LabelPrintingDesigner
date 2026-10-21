// Package render rasterizes IR pages into 1-bit label bitmaps
// (spec/docs/layout-rules.md §2–§9). Output depends only on DPI and label
// size; printer specifics (polarity, origin offset) belong to encoders.
package render

import (
	"fmt"
	"image"
	"math"

	"github.com/yzrzr/LabelPrintingDesigner/go/bitmap"
	"github.com/yzrzr/LabelPrintingDesigner/go/fontreg"
	"github.com/yzrzr/LabelPrintingDesigner/go/internal/ir"
	"github.com/yzrzr/LabelPrintingDesigner/go/internal/layout"

	"golang.org/x/image/font/sfnt"
	"golang.org/x/image/vector"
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
	r = math.Min(r, math.Min(x1-x0, y1-y0)/2)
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
	return dx*dx+dy*dy <= r*r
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
		dx, dy := float64(o.X2-o.X1), float64(o.Y2-o.Y1)
		length := math.Hypot(dx, dy)
		ux, uy := dx/length, dy/length
		nx, ny := -uy*float64(t)/2, ux*float64(t)/2
		w, h := l.cover.W, l.cover.H
		z := vector.NewRasterizer(w, h)
		seg := func(a, b float64) {
			ax, ay := float64(o.X1)+ux*a-float64(l.x), float64(o.Y1)+uy*a-float64(l.y)
			bx, by := float64(o.X1)+ux*b-float64(l.x), float64(o.Y1)+uy*b-float64(l.y)
			z.MoveTo(float32(ax+nx), float32(ay+ny))
			z.LineTo(float32(bx+nx), float32(by+ny))
			z.LineTo(float32(bx-nx), float32(by-ny))
			z.LineTo(float32(ax-nx), float32(ay-ny))
			z.ClosePath()
		}
		if len(o.DashDots) == 2 && o.Style != "solid" {
			on, off := float64(o.DashDots[0]), float64(o.DashDots[1])
			for a := 0.0; a < length; a += on + off {
				seg(a, math.Min(a+on, length))
			}
		} else {
			seg(0, length)
		}
		alphaToLayer(l, z)
	}
}

func abs(v int) int {
	if v < 0 {
		return -v
	}
	return v
}

func alphaToLayer(l *layer, z *vector.Rasterizer) {
	w, h := l.cover.W, l.cover.H
	a := image.NewAlpha(image.Rect(0, 0, w, h))
	z.Draw(a, a.Bounds(), image.Opaque, image.Point{})
	for y := 0; y < h; y++ {
		for x := 0; x < w; x++ {
			if a.Pix[y*a.Stride+x] >= 128 {
				l.paint(l.x+x, l.y+y, true)
			}
		}
	}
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
	shaper := &layout.Shaper{Res: res, SizeDots: o.Font.SizeDots}
	synthItalic := o.Font.Italic && !res.Face.Italic
	w, h := l.cover.W, l.cover.H
	// Glyph mask in layer coordinates.
	glyphs := bitmap.New(w, h)
	z := vector.NewRasterizer(w, h)
	drew := false
	offX, offY := float64(o.X-l.x), float64(o.Y-l.y)
	face := res.Face
	ascDots := float64(face.Ascent) * o.Font.SizeDots / float64(face.UnitsPerEm)
	t := max(1, roundHalfAway(o.Font.SizeDots*0.06))
	type deco struct{ x0, x1, y int }
	var decos []deco
	for _, line := range o.Lines {
		rs := []rune(line.Text)
		gs := shaper.Shape(rs)
		pen := offX + float64(line.X)
		base := offY + float64(line.Baseline)
		start := pen
		for i, g := range gs {
			{
				segs := g.Face.Outline(g.Index)
				scale := o.Font.SizeDots / float64(g.Face.UnitsPerEm) / 64
				open := false
				for _, s := range segs {
					tx := func(k int) (float32, float32) {
						fx := float64(s.Args[k].X) * scale
						fy := float64(s.Args[k].Y) * scale
						if synthItalic {
							fx -= 0.2 * fy
						}
						return float32(pen + fx), float32(base + fy)
					}
					switch s.Op {
					case sfnt.SegmentOpMoveTo:
						if open {
							z.ClosePath()
						}
						x, y := tx(0)
						z.MoveTo(x, y)
						open = true
					case sfnt.SegmentOpLineTo:
						x, y := tx(0)
						z.LineTo(x, y)
					case sfnt.SegmentOpQuadTo:
						x0, y0 := tx(0)
						x1, y1 := tx(1)
						z.QuadTo(x0, y0, x1, y1)
					case sfnt.SegmentOpCubeTo:
						x0, y0 := tx(0)
						x1, y1 := tx(1)
						x2, y2 := tx(2)
						z.CubeTo(x0, y0, x1, y1, x2, y2)
					}
				}
				if open {
					z.ClosePath()
					drew = true
				}
			}
			pen += g.Advance
			if i < len(gs)-1 {
				pen += o.LetterSpacingDots + line.ExtraSpacing
			}
		}
		end := start + line.Width + line.ExtraSpacing*float64(max(0, len(rs)-1))
		x0, x1 := roundHalfAway(start), roundHalfAway(end)
		if o.Underline {
			decos = append(decos, deco{x0, x1, roundHalfAway(base) + max(1, roundHalfAway(o.Font.SizeDots*0.1))})
		}
		if o.Strikethrough {
			decos = append(decos, deco{x0, x1, roundHalfAway(base) - roundHalfAway(ascDots*0.3)})
		}
	}
	if drew {
		a := image.NewAlpha(image.Rect(0, 0, w, h))
		z.Draw(a, a.Bounds(), image.Opaque, image.Point{})
		for y := 0; y < h; y++ {
			for x := 0; x < w; x++ {
				if a.Pix[y*a.Stride+x] >= 128 {
					glyphs.Set(x, y, true)
				}
			}
		}
	}
	for _, d := range decos {
		glyphs.FillRect(d.x0, d.y, d.x1, d.y+t, true)
	}
	// Clip to the text box (layer may be a larger rotation frame).
	bx0, by0 := o.X-l.x, o.Y-l.y
	for y := by0; y < by0+o.H; y++ {
		for x := bx0; x < bx0+o.W; x++ {
			g := glyphs.Get(x, y)
			if o.Reverse {
				l.paint(l.x+x, l.y+y, !g)
			} else if g {
				l.paint(l.x+x, l.y+y, true)
			}
		}
	}
	return nil
}

func roundHalfAway(v float64) int {
	if v < 0 {
		return -int(math.Floor(-v + 0.5))
	}
	return int(math.Floor(v + 0.5))
}
