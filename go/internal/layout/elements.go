package layout

import (
	"fmt"
	"math"
	"strings"

	"github.com/yzrzr/LabelPrintingDesigner/go/internal/barcode"
	"github.com/yzrzr/LabelPrintingDesigner/go/internal/expr"
	"github.com/yzrzr/LabelPrintingDesigner/go/internal/ir"
	"github.com/yzrzr/LabelPrintingDesigner/go/internal/template"
)

func (c *ctx) barcodeElement(e *template.Element, scope *expr.Scope, b ir.Rect) ([]ir.Op, error) {
	p := e.Barcode
	content, err := expr.Interpolate(p.Content, scope, c.env)
	if err != nil {
		return nil, err
	}
	mw := p.ModuleWidth
	if mw == 0 {
		mw = 0.25
	}
	m := c.dMin1(mw)
	lin, err := barcode.EncodeLinear(p.Symbology, content, m, p.Ratio, p.Checksum)
	if err != nil {
		return nil, err
	}
	quiet := 0
	if p.QuietZone {
		quiet = 10 * m
	}
	W := 2*quiet + lin.Width()
	ox := 0
	switch p.Align {
	case "center":
		ox = int(math.Floor(float64(b.W-W) / 2))
	case "right":
		ox = b.W - W
	}
	if W > b.W {
		c.warn("barcode-overflow", fmt.Sprintf("barcode is %d dots wide, box is %d", W, b.W))
	}
	hr := p.HumanReadable
	show := hr == nil || hr.Show == nil || *hr.Show
	pos := "bottom"
	var hriFont template.FontSpec
	gap := 0.5
	if hr != nil {
		if hr.Position != "" {
			pos = hr.Position
		}
		if hr.Font != nil {
			hriFont = *hr.Font
		}
		if hr.Gap != nil {
			gap = *hr.Gap
		}
	}
	if hriFont.Family == "" {
		hriFont.Family = c.opt.Fonts.DefaultFamily()
	}
	if hriFont.Size == 0 {
		hriFont.Size = 8
	}
	hriH, g := 0, 0
	if show {
		hriH = roundHalfAway(1.2 * (hriFont.Size * c.dpi / 72))
		g = c.d(gap)
	}
	barH := b.H - (hriH + g)
	if p.BarHeight != nil {
		barH = c.dMin1(*p.BarHeight)
	}
	if barH < 1 {
		barH = 1
	}
	barY := b.Y
	hriY := b.Y + barH + g
	if show && pos == "top" {
		barY = b.Y + hriH + g
		hriY = b.Y
	}
	hriMode := "none"
	if show {
		hriMode = pos
	}
	ops := []ir.Op{{
		Op: "barcode", X: b.X + ox, Y: barY, W: W, H: barH, Symbology: p.Symbology, Data: lin.Data,
		ModuleDots: m, Bars: lin.Bars, QuietDots: quiet, HRI: hriMode,
	}}
	if show {
		tp := &template.TextProps{Font: hriFont, Align: "center", VAlign: "middle", Overflow: "clip"}
		op, err := c.textOp(tp, lin.HRI, ir.Rect{X: b.X + ox, Y: hriY, W: W, H: hriH}, "hri")
		if err != nil {
			return nil, err
		}
		ops = append(ops, op)
	}
	return ops, nil
}

func (c *ctx) qrElement(e *template.Element, scope *expr.Scope, b ir.Rect) ([]ir.Op, error) {
	p := e.QRCode
	content, err := expr.Interpolate(p.Content, scope, c.env)
	if err != nil {
		return nil, err
	}
	if p.Encoding == "gbk" {
		c.warn("feature-unsupported", "QR gbk encoding is not supported in 1.0; using UTF-8")
	}
	q, err := barcode.EncodeQR(content, p.ECLevel)
	if err != nil {
		return nil, err
	}
	if p.Version > q.Version {
		c.warn("feature-unsupported", fmt.Sprintf("QR version %d requested; 1.0 uses the minimal version %d", p.Version, q.Version))
	}
	n := q.Size + 2*p.QuietZone
	var md int
	if p.ModuleSize != nil {
		md = c.dMin1(*p.ModuleSize)
	} else {
		md = b.W
		if b.H < md {
			md = b.H
		}
		md /= n
		if md < 1 {
			md = 1
		}
	}
	T := n * md
	ox, oy := int(math.Floor(float64(b.W-T)/2)), int(math.Floor(float64(b.H-T)/2))
	if T > b.W || T > b.H {
		c.warn("barcode-overflow", fmt.Sprintf("QR code is %d dots, box is %d×%d", T, b.W, b.H))
		ox, oy = 0, 0
	}
	matrix := make([]string, q.Size)
	for y := 0; y < q.Size; y++ {
		var sb strings.Builder
		for x := 0; x < q.Size; x++ {
			if q.Modules[y][x] {
				sb.WriteByte('1')
			} else {
				sb.WriteByte('0')
			}
		}
		matrix[y] = sb.String()
	}
	ec := p.ECLevel
	if ec == "" {
		ec = "M"
	}
	return []ir.Op{{
		Op: "qrcode", X: b.X + ox, Y: b.Y + oy, W: T, H: T, Data: content, ECLevel: ec,
		Version: q.Version, Mask: &q.Mask, Size: q.Size, QuietZone: p.QuietZone, ModuleDots: md, Matrix: matrix,
	}}, nil
}

func defaultDash(style string, t int) []int {
	switch style {
	case "dashed":
		return []int{max(2, 3*t), max(2, 2*t)}
	case "dotted":
		return []int{t, t}
	}
	return nil
}

func (c *ctx) lineElement(e *template.Element, ax, ay float64) []ir.Op {
	p := e.Line
	th := p.Thickness
	if th == 0 {
		th = 0.25
	}
	t := c.dMin1(th)
	style := p.Style
	if style == "" {
		style = "solid"
	}
	op := ir.Op{Op: "line", X1: c.d(ax), Y1: c.d(ay), X2: c.d(ax + p.X2), Y2: c.d(ay + p.Y2), ThicknessDots: t, Style: style}
	if len(p.Dash) == 2 && style != "solid" {
		op.DashDots = []int{c.dMin1(p.Dash[0]), c.dMin1(p.Dash[1])}
	} else {
		op.DashDots = defaultDash(style, t)
	}
	return []ir.Op{op}
}

func (c *ctx) rectElement(e *template.Element, b ir.Rect) []ir.Op {
	p := e.Rect
	if p == nil {
		p = &template.RectProps{}
	}
	bw := 0.25
	if p.BorderWidth != nil {
		bw = *p.BorderWidth
	}
	border := 0
	if bw > 0 {
		border = c.dMin1(bw)
	}
	fill := p.Fill
	if fill == "" {
		fill = "none"
	}
	r := min(c.d(p.Radius), min(b.W, b.H)/2)
	return []ir.Op{{Op: "rect", X: b.X, Y: b.Y, W: b.W, H: b.H, BorderDots: border, Fill: fill, RadiusDots: max(0, r)}}
}
