package layout

import (
	"cmp"
	"fmt"
	"math"
	"slices"
	"strings"

	"github.com/yzrzr/LabelPrintingDesigner/go/internal/expr"
	"github.com/yzrzr/LabelPrintingDesigner/go/internal/ir"
	"github.com/yzrzr/LabelPrintingDesigner/go/internal/template"
)

// stackChild is one child of a stack container during layout (§8A).
type stackChild struct {
	el     *template.Element
	ax, ay float64 // absolute position in mm
	b      ir.Rect // design box (unrotated), the op box before the shift
	// top, h: vertical design extent F = [top, top + h) used for banding;
	// rotated for 90/270, the drawn coverage for lines (§8A.2).
	top, h int
	// flow: a rotation-0 text. It grows (§8A.6) and is cut to h' at the
	// bottom edge, h' being its op box height (§8A.7). Other children keep
	// F and are removed whole when they cross.
	flow      bool
	collapsed bool // §8A.4: no ops, no space
	// height: actual height (§8A.6), then the height counted for the band
	// bottom (§8A.7): h' for flow text, max(0, min(h, avail)) when removed.
	height  int
	dy      int  // shift of the child's band (§8A.5)
	crossed bool // §8A.7: reaches past the bottom edge
	removed bool // §8A.7: crosses and emits no ops
}

// stackBand is a run of children whose design extents overlap (§8A.3).
type stackBand struct {
	members     []int // child indices in F.top order
	top, bottom int   // design range [bt, bb]
	lead        int   // gap above the band: bt − previous bb (first: bt − S.y0)
}

// stackElement lays out a vertical stack container (layout-rules §8A). The
// container itself emits nothing; its children are emitted in array order,
// moved down (or up) by their band's shift.
func (c *ctx) stackElement(e *template.Element, scope *expr.Scope, ax, ay float64, page, pages int) ([]ir.Op, error) {
	s := c.box(ax, ay, e.Width, e.Height)
	kids := make([]stackChild, len(e.Stack.Elements))
	for i := range e.Stack.Elements {
		kids[i] = c.stackDesign(&e.Stack.Elements[i], ax, ay)
	}
	bands := stackBands(kids, s.Y)

	// Collapse and actual heights, in array order (§8A.4, §8A.6).
	for i := range kids {
		c.elID = kids[i].el.ID
		if err := c.stackMeasure(&kids[i], scope, page, pages); err != nil {
			return nil, err
		}
	}
	c.elID = e.ID

	// Placement (§8A.5) with the bottom edge (§8A.7). A band whose children
	// all collapsed is removed together with its lead.
	edge := s.Y + s.H // S.y1
	cursor := s.Y
	for _, bd := range bands {
		live := slices.ContainsFunc(bd.members, func(i int) bool { return !kids[i].collapsed })
		if !live {
			continue
		}
		dy := cursor + bd.lead - bd.top
		bottom := math.MinInt
		for _, i := range bd.members {
			k := &kids[i]
			if k.collapsed {
				continue
			}
			k.dy = dy
			childTop := k.top + dy
			avail := edge - childTop
			if k.flow && avail >= 1 {
				h := min(k.height, avail) // h'
				k.crossed = h < k.height
				k.height = h
			} else if k.flow || childTop+k.h > edge {
				k.crossed, k.removed = true, true
				k.height = max(0, min(k.height, avail))
			}
			bottom = max(bottom, childTop+k.height)
		}
		cursor = bottom
	}

	// Output in array order (§8A.8).
	var ops []ir.Op
	for i := range kids {
		k := &kids[i]
		if k.collapsed || !k.el.IsPrintable() {
			continue
		}
		c.elID = k.el.ID
		if k.removed {
			// Not printed, but a binding that fails to evaluate fails the
			// label as it would at the top level. elementOps is not run: it
			// would warn about an element that is not printed.
			if src, ok := boundContent(k.el); ok {
				if _, err := expr.Interpolate(src, scope, c.env); err != nil {
					return nil, fmt.Errorf("layout: element %q: %w", k.el.ID, err)
				}
			}
			continue
		}
		b := k.b
		if k.flow {
			b.H = k.height // h'
		}
		o, err := c.elementOps(k.el, scope, k.ax, k.ay, b)
		if err != nil {
			return nil, err
		}
		shiftOps(o, k.dy)
		ops = append(ops, o...)
	}
	c.elID = e.ID

	// One stack-overflow per container and page, listing the crossing
	// children in array order (§8A.8).
	var crossed []string
	for i := range kids {
		if kids[i].crossed {
			crossed = append(crossed, kids[i].el.ID)
		}
	}
	if len(crossed) > 0 {
		c.warn("stack-overflow", fmt.Sprintf("stack content crosses the bottom edge: %s", strings.Join(crossed, ", ")))
	}
	return ops, nil
}

// stackDesign computes a child's design box and vertical extent (§8A.2).
func (c *ctx) stackDesign(el *template.Element, ax, ay float64) stackChild {
	cx, cy := ax+el.X, ay+el.Y
	b := c.box(cx, cy, el.Width, el.Height)
	k := stackChild{el: el, ax: cx, ay: cy, b: b, top: b.Y, h: b.H, flow: el.Type == "text" && el.Rotation == 0}
	switch {
	case el.Type == "line":
		// The drawn coverage of §7.1, not the selection box.
		l := c.lineElement(el, cx, cy)[0]
		t := l.ThicknessDots
		switch {
		case l.Y1 == l.Y2: // horizontal, or a t×t dot
			k.top, k.h = l.Y1, t
		case l.X1 == l.X2: // vertical
			k.top, k.h = min(l.Y1, l.Y2), max(l.Y1, l.Y2)-min(l.Y1, l.Y2)
		default: // slanted: the rasterization grid rows
			half := float64(float64(t)/2) + 1
			by := math.Floor(float64(min(l.Y1, l.Y2)) - half)
			k.top = int(by)
			k.h = int(math.Ceil(float64(max(l.Y1, l.Y2))+half) - by)
		}
	case el.Rotation == 90 || el.Rotation == 270:
		// The rotated frame of §3.
		k.top = b.Y + int(math.Floor(float64(b.H-b.W)/2))
		k.h = b.W
	}
	return k
}

// stackBands groups children into bands by design extent (§8A.3).
func stackBands(kids []stackChild, sy int) []stackBand {
	order := make([]int, len(kids))
	for i := range order {
		order[i] = i
	}
	slices.SortStableFunc(order, func(a, b int) int { return cmp.Compare(kids[a].top, kids[b].top) })
	var bands []stackBand
	for _, i := range order {
		k := &kids[i]
		if n := len(bands); n > 0 && k.top < bands[n-1].bottom {
			bd := &bands[n-1]
			bd.members = append(bd.members, i)
			bd.bottom = max(bd.bottom, k.top+k.h)
			continue
		}
		prev := sy
		if n := len(bands); n > 0 {
			prev = bands[n-1].bottom
		}
		bands = append(bands, stackBand{members: []int{i}, top: k.top, bottom: k.top + k.h, lead: k.top - prev})
	}
	return bands
}

// stackMeasure decides whether a child collapses on this page (§8A.4) and
// computes its actual height (§8A.6). printable = false children are not
// collapsed: they keep their space but emit no ops.
func (c *ctx) stackMeasure(k *stackChild, scope *expr.Scope, page, pages int) error {
	el := k.el
	if !c.visible(el, scope, page, pages) {
		k.collapsed = true
		return nil
	}
	k.height = k.h
	src, ok := boundContent(el)
	if !ok { // line, rect
		return nil
	}
	v, err := expr.Interpolate(src, scope, c.env)
	if err != nil {
		// Not empty and not grown. The output step reports the error for
		// printable children, printed or not.
		return nil
	}
	if el.Type != "text" {
		k.collapsed = v == ""
		return nil
	}
	if strings.Trim(v, " \t\n\r") == "" {
		k.collapsed = true
		return nil
	}
	if k.flow {
		h, err := c.textGrowHeight(el.Text, v, k.b)
		if err != nil {
			return fmt.Errorf("layout: element %q: %w", el.ID, err)
		}
		k.height = h
	}
	return nil
}

// boundContent is the bindable content of a child: the text content, image
// src or barcode / qrcode content. Lines and rects have none.
func boundContent(el *template.Element) (string, bool) {
	switch el.Type {
	case "text":
		return el.Text.Content, true
	case "image":
		return el.Image.Src, true
	case "barcode":
		return el.Barcode.Content, true
	case "qrcode":
		return el.QRCode.Content, true
	}
	return "", false
}

// shiftOps moves ops vertically by dy dots (§8A.8): the box y (line end
// points for lines), the rotation frame and the bitmap clip. Frames are
// copied because the ops of one element share a frame.
func shiftOps(ops []ir.Op, dy int) {
	if dy == 0 {
		return
	}
	for i := range ops {
		o := &ops[i]
		if o.Op == "line" {
			o.Y1 += dy
			o.Y2 += dy
		} else {
			o.Y += dy
		}
		if o.Frame != nil {
			f := *o.Frame
			f.Y += dy
			o.Frame = &f
		}
		if o.Clip != nil {
			r := *o.Clip
			r.Y += dy
			o.Clip = &r
		}
	}
}
