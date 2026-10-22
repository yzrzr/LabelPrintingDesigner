// Package raster is a float32 coverage accumulator for filled outlines
// (layout-rules §4.7, §7.1). It follows the floating-point path of
// golang.org/x/image/vector step by step so that the Go SDK and the
// TypeScript designer produce identical coverage. Every float32 product is
// converted explicitly to keep compilers from fusing multiply-adds, which
// would change results on arm64.
package raster

import "math"

// Rasterizer accumulates signed area for a W×H grid. Coordinates are in
// pixels relative to the grid's top-left corner.
type Rasterizer struct {
	W, H                       int
	buf                        []float32
	penX, penY, firstX, firstY float32
	open                       bool
}

// New returns an empty rasterizer.
func New(w, h int) *Rasterizer {
	return &Rasterizer{W: w, H: h, buf: make([]float32, max(0, w*h))}
}

func f32(v float64) float32 { return float32(v) }

func (z *Rasterizer) MoveTo(x, y float64) {
	z.ClosePath()
	z.penX, z.penY = f32(x), f32(y)
	z.firstX, z.firstY = z.penX, z.penY
	z.open = true
}

func (z *Rasterizer) ClosePath() {
	if z.open && (z.penX != z.firstX || z.penY != z.firstY) {
		z.lineTo(z.firstX, z.firstY)
	}
	z.open = false
}

func (z *Rasterizer) LineTo(x, y float64) { z.lineTo(f32(x), f32(y)) }

func (z *Rasterizer) lineTo(bx, by float32) {
	ax, ay := z.penX, z.penY
	z.penX, z.penY = bx, by
	dir := float32(1)
	if ay > by {
		dir = -1
		ax, ay, bx, by = bx, by, ax, ay
	}
	if float64(by-ay) <= 0.000001 {
		return
	}
	dxdy := float32((bx - ax) / (by - ay))
	width := z.W
	n := len(z.buf)
	buf := z.buf

	x := ax
	y := int(ay)
	yMax := int(math.Ceil(float64(by)))
	if yMax > z.H {
		yMax = z.H
	}
	for ; y < yMax; y++ {
		dy := float32(min(float32(y+1), by) - max(float32(y), ay))
		xNext := float32(x + float32(dy*dxdy))
		if y < 0 {
			x = xNext
			continue
		}
		row := y * width
		add := func(xi int, v float32) {
			if xi < 0 {
				xi = 0
			} else if xi > width {
				xi = width
			}
			if i := row + xi; i < n {
				buf[i] = float32(buf[i] + v)
			}
		}
		d := float32(dy * dir)
		x0, x1 := x, xNext
		if x > xNext {
			x0, x1 = xNext, x
		}
		x0i := int(x0)
		x0Floor := float32(x0i)
		x1i := int(math.Ceil(float64(x1)))
		x1Ceil := float32(x1i)

		if x1i <= x0i+1 {
			xmf := float32(float32(0.5*float32(x+xNext)) - x0Floor)
			add(x0i, float32(d-float32(d*xmf)))
			add(x0i+1, float32(d*xmf))
		} else {
			s := float32(1 / float32(x1-x0))
			x0f := float32(x0 - x0Floor)
			oneMinusX0f := float32(1 - x0f)
			a0 := float32(float32(float32(0.5*s)*oneMinusX0f) * oneMinusX0f)
			x1f := float32(float32(x1-x1Ceil) + 1)
			am := float32(float32(float32(0.5*s)*x1f) * x1f)
			add(x0i, float32(d*a0))
			if x1i == x0i+2 {
				add(x0i+1, float32(d*float32(float32(1-a0)-am)))
			} else {
				a1 := float32(s * float32(1.5-x0f))
				add(x0i+1, float32(d*float32(a1-a0)))
				dTimesS := float32(d * s)
				for xi := x0i + 2; xi < x1i-1; xi++ {
					add(xi, dTimesS)
				}
				a2 := float32(a1 + float32(s*float32(x1i-x0i-3)))
				add(x1i-1, float32(d*float32(float32(1-a2)-am)))
			}
			add(x1i, float32(d*am))
		}
		x = xNext
	}
}

func (z *Rasterizer) QuadTo(bx, by, cx, cy float64) {
	bx32, by32, cx32, cy32 := f32(bx), f32(by), f32(cx), f32(cy)
	ax, ay := z.penX, z.penY
	devsq := devSquared(ax, ay, bx32, by32, cx32, cy32)
	if float64(devsq) >= 0.333 {
		n := 1 + int(math.Sqrt(math.Sqrt(3*float64(devsq))))
		t := float32(0)
		nInv := f32(1 / float64(n))
		for i := 0; i < n-1; i++ {
			t = float32(t + nInv)
			abx, aby := lerp(t, ax, ay, bx32, by32)
			bcx, bcy := lerp(t, bx32, by32, cx32, cy32)
			px, py := lerp(t, abx, aby, bcx, bcy)
			z.lineTo(px, py)
		}
	}
	z.lineTo(cx32, cy32)
}

func (z *Rasterizer) CubeTo(bx, by, cx, cy, dx, dy float64) {
	bx32, by32, cx32, cy32, dx32, dy32 := f32(bx), f32(by), f32(cx), f32(cy), f32(dx), f32(dy)
	ax, ay := z.penX, z.penY
	devsq := devSquared(ax, ay, bx32, by32, dx32, dy32)
	if alt := devSquared(ax, ay, cx32, cy32, dx32, dy32); devsq < alt {
		devsq = alt
	}
	if float64(devsq) >= 0.333 {
		n := 1 + int(math.Sqrt(math.Sqrt(3*float64(devsq))))
		t := float32(0)
		nInv := f32(1 / float64(n))
		for i := 0; i < n-1; i++ {
			t = float32(t + nInv)
			abx, aby := lerp(t, ax, ay, bx32, by32)
			bcx, bcy := lerp(t, bx32, by32, cx32, cy32)
			cdx, cdy := lerp(t, cx32, cy32, dx32, dy32)
			abcx, abcy := lerp(t, abx, aby, bcx, bcy)
			bcdx, bcdy := lerp(t, bcx, bcy, cdx, cdy)
			px, py := lerp(t, abcx, abcy, bcdx, bcdy)
			z.lineTo(px, py)
		}
	}
	z.lineTo(dx32, dy32)
}

// Mask calls set(x, y) for every pixel whose coverage (|accumulated area|
// clamped to 1) is ≥ 0.5.
func (z *Rasterizer) Mask(set func(x, y int)) {
	acc := float32(0)
	for i, v := range z.buf {
		acc = float32(acc + v)
		a := acc
		if a < 0 {
			a = -a
		}
		if a > 1 {
			a = 1
		}
		if a >= 0.5 {
			set(i%z.W, i/z.W)
		}
	}
}

func devSquared(ax, ay, bx, by, cx, cy float32) float32 {
	devx := float32(float32(ax-float32(2*bx)) + cx)
	devy := float32(float32(ay-float32(2*by)) + cy)
	return float32(float32(devx*devx) + float32(devy*devy))
}

func lerp(t, px, py, qx, qy float32) (float32, float32) {
	return float32(px + float32(t*float32(qx-px))), float32(py + float32(t*float32(qy-py)))
}

// Polygon fills a closed polygon into a fresh w×h rasterizer and reports
// covered pixels via set.
func Polygon(w, h int, pts [][2]float64, set func(x, y int)) {
	if len(pts) < 3 || w <= 0 || h <= 0 {
		return
	}
	z := New(w, h)
	z.MoveTo(pts[0][0], pts[0][1])
	for _, p := range pts[1:] {
		z.LineTo(p[0], p[1])
	}
	z.ClosePath()
	z.Mask(set)
}
