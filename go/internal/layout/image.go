package layout

import (
	"bytes"
	"encoding/base64"
	"fmt"
	"image"
	"image/color"
	"image/draw"
	_ "image/gif"
	_ "image/jpeg"
	_ "image/png"
	"math"
	"net/url"
	"strings"

	"github.com/yzrzr/LabelPrintingDesigner/go/bitmap"
	"github.com/yzrzr/LabelPrintingDesigner/go/internal/expr"
	"github.com/yzrzr/LabelPrintingDesigner/go/internal/ir"
	"github.com/yzrzr/LabelPrintingDesigner/go/internal/template"

	_ "golang.org/x/image/webp"
)

// MaxImagePixels bounds decoded image size.
const MaxImagePixels = 25_000_000

type decodedImage struct {
	gray *image.Gray
}

func (c *ctx) imageElement(e *template.Element, scope *expr.Scope, b ir.Rect) ([]ir.Op, error) {
	p := e.Image
	src, err := expr.Interpolate(p.Src, scope, c.env)
	if err != nil {
		return nil, err
	}
	img, err := c.loadImage(src)
	if err != nil {
		if c.opt.StrictImages {
			return nil, err
		}
		c.warn("image-load-failed", err.Error())
		return nil, nil
	}
	if b.W <= 0 || b.H <= 0 {
		return nil, nil
	}
	gray := img.gray
	iw, ih := gray.Bounds().Dx(), gray.Bounds().Dy()
	var dw, dh int
	switch p.Fit {
	case "fill":
		dw, dh = b.W, b.H
	case "none":
		dw, dh = iw, ih
	case "cover":
		k := math.Max(float64(b.W)/float64(iw), float64(b.H)/float64(ih))
		dw, dh = max(1, roundHalfAway(float64(iw)*k)), max(1, roundHalfAway(float64(ih)*k))
	default:
		k := math.Min(float64(b.W)/float64(iw), float64(b.H)/float64(ih))
		dw, dh = max(1, roundHalfAway(float64(iw)*k)), max(1, roundHalfAway(float64(ih)*k))
	}
	pix := gray.Pix
	if gray.Stride != iw {
		pix = make([]uint8, iw*ih)
		for y := 0; y < ih; y++ {
			copy(pix[y*iw:(y+1)*iw], gray.Pix[y*gray.Stride:])
		}
	}
	if p.Invert {
		inv := make([]uint8, len(pix))
		for i, v := range pix {
			inv[i] = 255 - v
		}
		pix = inv
	}
	scaled := pix
	if dw != iw || dh != ih {
		scaled = ScaleBilinear(pix, iw, ih, dw, dh)
	}
	ox, oy := int(math.Floor(float64(b.W-dw)/2)), int(math.Floor(float64(b.H-dh)/2))
	// Visible region in scaled-image coordinates.
	vx0, vy0 := max(0, -ox), max(0, -oy)
	vx1, vy1 := min(dw, b.W-ox), min(dh, b.H-oy)
	if vx1 <= vx0 || vy1 <= vy0 {
		return nil, nil
	}
	w, h := vx1-vx0, vy1-vy0
	vals := make([]int, w*h)
	for y := 0; y < h; y++ {
		for x := 0; x < w; x++ {
			vals[y*w+x] = int(scaled[(vy0+y)*dw+vx0+x])
		}
	}
	th := 128
	if c.t.PrintProfile.Threshold != nil {
		th = *c.t.PrintProfile.Threshold
	}
	if p.Threshold != nil {
		th = *p.Threshold
	}
	dither := p.Dither
	if dither == "" {
		dither = "floyd-steinberg"
	}
	m := Binarize(vals, w, h, th, dither)
	op := ir.Op{Op: "bitmap", X: b.X + ox + vx0, Y: b.Y + oy + vy0, W: w, H: h, Data: m.Base64()}
	if p.Fit == "cover" {
		op.Clip = &ir.Rect{X: b.X, Y: b.Y, W: b.W, H: b.H}
	}
	return []ir.Op{op}, nil
}

// ScaleBilinear resizes an 8-bit gray image (row-major, iw×ih) to dw×dh
// (layout-rules §9): pixel centres map as sx = (x + 0.5) × iw / dw − 0.5,
// clamped to [0, iw − 1]; neighbours x0 = floor(sx), x1 = min(x0 + 1, iw − 1);
// values are interpolated in float64 and rounded half up.
func ScaleBilinear(src []uint8, iw, ih, dw, dh int) []uint8 {
	out := make([]uint8, dw*dh)
	sxScale := float64(iw) / float64(dw)
	syScale := float64(ih) / float64(dh)
	for y := 0; y < dh; y++ {
		sy := float64((float64(y)+0.5)*syScale) - 0.5
		sy = math.Max(0, math.Min(sy, float64(ih-1)))
		y0 := int(math.Floor(sy))
		y1 := min(ih-1, y0+1)
		fy := sy - float64(y0)
		for x := 0; x < dw; x++ {
			sx := float64((float64(x)+0.5)*sxScale) - 0.5
			sx = math.Max(0, math.Min(sx, float64(iw-1)))
			x0 := int(math.Floor(sx))
			x1 := min(iw-1, x0+1)
			fx := sx - float64(x0)
			top := float64(float64(src[y0*iw+x0])*(1-fx)) + float64(float64(src[y0*iw+x1])*fx)
			bot := float64(float64(src[y1*iw+x0])*(1-fx)) + float64(float64(src[y1*iw+x1])*fx)
			out[y*dw+x] = uint8(math.Round(float64(top*(1-fy)) + float64(bot*fy)))
		}
	}
	return out
}

var bayer8 = [8][8]int{
	{0, 32, 8, 40, 2, 34, 10, 42},
	{48, 16, 56, 24, 50, 18, 58, 26},
	{12, 44, 4, 36, 14, 46, 6, 38},
	{60, 28, 52, 20, 62, 30, 54, 22},
	{3, 35, 11, 43, 1, 33, 9, 41},
	{51, 19, 59, 27, 49, 17, 57, 25},
	{15, 47, 7, 39, 13, 45, 5, 37},
	{63, 31, 55, 23, 61, 29, 53, 21},
}

// Binarize converts 8-bit gray values to 1-bit per layout-rules §9.
func Binarize(vals []int, w, h, threshold int, dither string) *bitmap.Mono {
	m := bitmap.New(w, h)
	switch dither {
	case "floyd-steinberg":
		buf := append([]int(nil), vals...)
		for y := 0; y < h; y++ {
			for x := 0; x < w; x++ {
				old := buf[y*w+x]
				nv := 255
				if old < threshold {
					nv = 0
					m.Set(x, y, true)
				}
				err := old - nv
				if x+1 < w {
					buf[y*w+x+1] += err * 7 / 16
				}
				if y+1 < h {
					if x > 0 {
						buf[(y+1)*w+x-1] += err * 3 / 16
					}
					buf[(y+1)*w+x] += err * 5 / 16
					if x+1 < w {
						buf[(y+1)*w+x+1] += err * 1 / 16
					}
				}
			}
		}
	case "ordered":
		for y := 0; y < h; y++ {
			for x := 0; x < w; x++ {
				if vals[y*w+x] < bayer8[y&7][x&7]*4+2+(threshold-128) {
					m.Set(x, y, true)
				}
			}
		}
	default:
		for y := 0; y < h; y++ {
			for x := 0; x < w; x++ {
				if vals[y*w+x] < threshold {
					m.Set(x, y, true)
				}
			}
		}
	}
	return m
}

func (c *ctx) loadImage(src string) (*decodedImage, error) {
	if img, ok := c.images[src]; ok {
		return img, nil
	}
	data, err := c.imageBytes(src)
	if err != nil {
		return nil, err
	}
	cfg, _, err := image.DecodeConfig(bytes.NewReader(data))
	if err != nil {
		return nil, fmt.Errorf("image %s: %w", shortSrc(src), err)
	}
	if cfg.Width*cfg.Height > MaxImagePixels {
		return nil, fmt.Errorf("image %s is too large (%d×%d)", shortSrc(src), cfg.Width, cfg.Height)
	}
	img, _, err := image.Decode(bytes.NewReader(data))
	if err != nil {
		return nil, fmt.Errorf("image %s: %w", shortSrc(src), err)
	}
	d := &decodedImage{gray: toGray(img)}
	c.images[src] = d
	return d, nil
}

func shortSrc(s string) string {
	if len(s) > 60 {
		return s[:60] + "…"
	}
	return s
}

func (c *ctx) imageBytes(src string) ([]byte, error) {
	if id, ok := strings.CutPrefix(src, "asset:"); ok {
		a, ok := c.t.Assets[id]
		if !ok {
			return nil, fmt.Errorf("asset %q not found", id)
		}
		if a.Data != "" {
			return decodeDataURL(a.Data)
		}
		src = a.URL
	}
	if strings.HasPrefix(src, "data:") {
		return decodeDataURL(src)
	}
	if src == "" {
		return nil, fmt.Errorf("image src is empty")
	}
	if c.opt.Images == nil {
		return nil, fmt.Errorf("image %s: no image loader configured", shortSrc(src))
	}
	return c.opt.Images(c.opt.Context, src)
}

func decodeDataURL(s string) ([]byte, error) {
	meta, payload, ok := strings.Cut(s, ",")
	if !ok || !strings.HasPrefix(meta, "data:") {
		return nil, fmt.Errorf("invalid data URL")
	}
	if strings.HasSuffix(meta, ";base64") {
		b, err := base64.StdEncoding.DecodeString(payload)
		if err != nil {
			b, err = base64.RawStdEncoding.DecodeString(strings.TrimRight(payload, "="))
		}
		return b, err
	}
	u, err := url.PathUnescape(payload)
	return []byte(u), err
}

// toGray composites onto white and converts with Y = (299R+587G+114B+500)/1000.
func toGray(img image.Image) *image.Gray {
	b := img.Bounds()
	rgba := image.NewNRGBA(image.Rect(0, 0, b.Dx(), b.Dy()))
	draw.Draw(rgba, rgba.Bounds(), img, b.Min, draw.Src)
	g := image.NewGray(rgba.Bounds())
	for y := 0; y < b.Dy(); y++ {
		for x := 0; x < b.Dx(); x++ {
			p := rgba.NRGBAAt(x, y)
			a := int(p.A)
			r := (int(p.R)*a + 255*(255-a) + 127) / 255
			gg := (int(p.G)*a + 255*(255-a) + 127) / 255
			bb := (int(p.B)*a + 255*(255-a) + 127) / 255
			g.SetGray(x, y, color.Gray{Y: uint8((299*r + 587*gg + 114*bb + 500) / 1000)})
		}
	}
	return g
}
