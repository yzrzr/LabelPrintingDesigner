package layout

import (
	"bytes"
	"encoding/base64"
	"errors"
	"fmt"
	"image"
	"image/color"
	_ "image/gif"
	_ "image/jpeg"
	_ "image/png"
	"math"
	"strings"

	"github.com/yzrzr/LabelPrintingDesigner/go/bitmap"
	"github.com/yzrzr/LabelPrintingDesigner/go/internal/expr"
	"github.com/yzrzr/LabelPrintingDesigner/go/internal/ir"
	"github.com/yzrzr/LabelPrintingDesigner/go/internal/template"

	_ "golang.org/x/image/webp"
)

// MaxImagePixels is the default decoded-image pixel cap (layout-rules §11).
const MaxImagePixels = DefaultMaxImagePixels

const maxImageEdge = 16384

// MaxDataURLChars bounds a data URL before decoding (about 4 MiB of base64).
const MaxDataURLChars = 6_000_000

var errImageTooLarge = errors.New("image-too-large")

type decodedImage struct {
	gray *image.Gray
}

type imageCache struct {
	max  int
	used int
	keys []string
	m    map[string]*decodedImage
}

func newImageCache(maxBytes int) *imageCache {
	if maxBytes <= 0 {
		maxBytes = DefaultImageCacheBytes
	}
	return &imageCache{max: maxBytes, m: map[string]*decodedImage{}}
}

func (c *imageCache) get(src string) (*decodedImage, bool) {
	img, ok := c.m[src]
	return img, ok
}

func (c *imageCache) put(src string, img *decodedImage) {
	n := img.gray.Bounds().Dx() * img.gray.Bounds().Dy()
	if n > c.max {
		return
	}
	for c.used+n > c.max && len(c.keys) > 0 {
		old := c.keys[0]
		c.keys = c.keys[1:]
		if prev, ok := c.m[old]; ok {
			c.used -= prev.gray.Bounds().Dx() * prev.gray.Bounds().Dy()
			delete(c.m, old)
		}
	}
	c.m[src] = img
	c.keys = append(c.keys, src)
	c.used += n
}

func (c *ctx) imageElement(e *template.Element, scope *expr.Scope, b ir.Rect) ([]ir.Op, error) {
	p := e.Image
	src, err := expr.Interpolate(p.Src, scope, c.env)
	if err != nil {
		return nil, err
	}
	img, err := c.loadImage(src)
	if err != nil {
		if c.opt.StrictImages || errors.Is(err, errImageTooLarge) {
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
		dw, dh, err = fitSize(iw, ih, b.W, b.H, true)
	default:
		dw, dh, err = fitSize(iw, ih, b.W, b.H, false)
	}
	if err != nil {
		return nil, err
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
	ox, oy := int(math.Floor(float64(b.W-dw)/2)), int(math.Floor(float64(b.H-dh)/2))
	// Visible region in scaled-image coordinates. Only these pixels are sampled.
	vx0, vy0 := max(0, -ox), max(0, -oy)
	vx1, vy1 := min(dw, b.W-ox), min(dh, b.H-oy)
	if vx1 <= vx0 || vy1 <= vy0 {
		return nil, nil
	}
	w, h := vx1-vx0, vy1-vy0
	vals := make([]int, w*h)
	if dw == iw && dh == ih {
		for y := 0; y < h; y++ {
			for x := 0; x < w; x++ {
				vals[y*w+x] = int(pix[(vy0+y)*iw+vx0+x])
			}
		}
	} else {
		for y := 0; y < h; y++ {
			for x := 0; x < w; x++ {
				vals[y*w+x] = int(sampleBilinear(pix, iw, ih, dw, dh, vx0+x, vy0+y))
			}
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

func fitSize(iw, ih, bw, bh int, cover bool) (int, int, error) {
	var k float64
	if cover {
		k = math.Max(float64(bw)/float64(iw), float64(bh)/float64(ih))
	} else {
		k = math.Min(float64(bw)/float64(iw), float64(bh)/float64(ih))
	}
	dw, err := scaleDim(iw, k)
	if err != nil {
		return 0, 0, err
	}
	dh, err := scaleDim(ih, k)
	if err != nil {
		return 0, 0, err
	}
	return dw, dh, nil
}

func scaleDim(n int, k float64) (int, error) {
	v := float64(n) * k
	if math.IsNaN(v) || math.IsInf(v, 0) || v >= float64(math.MaxInt32) {
		return 0, fmt.Errorf("image scaled dimension is too large: %w", errImageTooLarge)
	}
	d := roundHalfAway(v)
	if d < 1 {
		d = 1
	}
	return d, nil
}

// ScaleBilinear resizes an 8-bit gray image (row-major, iw×ih) to dw×dh.
// Prefer sampling the visible window; this helper exists for tests.
func ScaleBilinear(src []uint8, iw, ih, dw, dh int) []uint8 {
	out := make([]uint8, dw*dh)
	for y := 0; y < dh; y++ {
		for x := 0; x < dw; x++ {
			out[y*dw+x] = sampleBilinear(src, iw, ih, dw, dh, x, y)
		}
	}
	return out
}

func sampleBilinear(src []uint8, iw, ih, dw, dh, x, y int) uint8 {
	sxScale := float64(iw) / float64(dw)
	syScale := float64(ih) / float64(dh)
	sy := float64((float64(y)+0.5)*syScale) - 0.5
	sy = math.Max(0, math.Min(sy, float64(ih-1)))
	y0 := int(math.Floor(sy))
	y1 := min(ih-1, y0+1)
	fy := sy - float64(y0)
	sx := float64((float64(x)+0.5)*sxScale) - 0.5
	sx = math.Max(0, math.Min(sx, float64(iw-1)))
	x0 := int(math.Floor(sx))
	x1 := min(iw-1, x0+1)
	fx := sx - float64(x0)
	top := float64(float64(src[y0*iw+x0])*(1-fx)) + float64(float64(src[y0*iw+x1])*fx)
	bot := float64(float64(src[y1*iw+x0])*(1-fx)) + float64(float64(src[y1*iw+x1])*fx)
	return uint8(math.Round(float64(top*(1-fy)) + float64(bot*fy)))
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
	if img, ok := c.images.get(src); ok {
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
	w, h := int64(cfg.Width), int64(cfg.Height)
	limit := int64(c.opt.Limits.MaxImagePixels)
	if w < 1 || h < 1 || w > maxImageEdge || h > maxImageEdge || w*h > limit {
		return nil, fmt.Errorf("image %s is too large (%d×%d): %w", shortSrc(src), cfg.Width, cfg.Height, errImageTooLarge)
	}
	img, _, err := image.Decode(bytes.NewReader(data))
	if err != nil {
		return nil, fmt.Errorf("image %s: %w", shortSrc(src), err)
	}
	d := &decodedImage{gray: toGray(img)}
	c.images.put(src, d)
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
	if len(s) > MaxDataURLChars {
		return nil, fmt.Errorf("data URL exceeds %d characters: %w", MaxDataURLChars, errImageTooLarge)
	}
	meta, payload, ok := strings.Cut(s, ",")
	if !ok || !strings.HasPrefix(meta, "data:") {
		return nil, fmt.Errorf("invalid data URL")
	}
	mt := strings.ToLower(strings.TrimPrefix(meta, "data:"))
	mt, _, _ = strings.Cut(mt, ";")
	switch mt {
	case "image/png", "image/jpeg", "image/webp", "image/gif":
	default:
		return nil, fmt.Errorf("unsupported image type %s", mt)
	}
	if !strings.Contains(strings.ToLower(meta), ";base64") {
		return nil, fmt.Errorf("image data URL must be base64")
	}
	b, err := base64.StdEncoding.DecodeString(payload)
	if err != nil {
		b, err = base64.RawStdEncoding.DecodeString(strings.TrimRight(payload, "="))
	}
	if err != nil {
		return nil, err
	}
	if looksLikeSVG(b) {
		return nil, fmt.Errorf("svg images are not supported")
	}
	return b, nil
}

func looksLikeSVG(b []byte) bool {
	s := bytes.TrimSpace(b)
	if len(s) > 256 {
		s = s[:256]
	}
	low := bytes.ToLower(s)
	return bytes.Contains(low, []byte("<svg"))
}

// toGray composites onto white and converts with Y = (299R+587G+114B+500)/1000.
// Samples stay non-premultiplied (layout-rules §9). A 16-bit NRGBA64 image
// contributes the high byte of each channel. color.NRGBAModel.Convert goes
// through a premultiply round-trip and can change that byte by 1.
func toGray(img image.Image) *image.Gray {
	b := img.Bounds()
	g := image.NewGray(image.Rect(0, 0, b.Dx(), b.Dy()))
	if src, ok := img.(*image.NRGBA64); ok {
		for y := b.Min.Y; y < b.Max.Y; y++ {
			row := (y - b.Min.Y) * g.Stride
			for x := b.Min.X; x < b.Max.X; x++ {
				i := src.PixOffset(x, y)
				g.Pix[row+(x-b.Min.X)] = compositeGray(int(src.Pix[i]), int(src.Pix[i+2]), int(src.Pix[i+4]), int(src.Pix[i+6]))
			}
		}
		return g
	}
	for y := b.Min.Y; y < b.Max.Y; y++ {
		row := (y - b.Min.Y) * g.Stride
		for x := b.Min.X; x < b.Max.X; x++ {
			p := color.NRGBAModel.Convert(img.At(x, y)).(color.NRGBA)
			g.Pix[row+(x-b.Min.X)] = compositeGray(int(p.R), int(p.G), int(p.B), int(p.A))
		}
	}
	return g
}

func compositeGray(r, g, b, a int) uint8 {
	r = (r*a + 255*(255-a) + 127) / 255
	g = (g*a + 255*(255-a) + 127) / 255
	b = (b*a + 255*(255-a) + 127) / 255
	return uint8((299*r + 587*g + 114*b + 500) / 1000)
}
