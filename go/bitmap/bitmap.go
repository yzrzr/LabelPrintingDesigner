// Package bitmap provides the 1-bit label bitmap shared by layout, render and
// the printer encoders. Bits are packed row by row, MSB first; 1 = black.
package bitmap

import (
	"encoding/base64"
	"fmt"
	"image"
	"image/color"
	"image/png"
	"io"
)

type Mono struct {
	W, H   int
	Stride int
	Pix    []byte
}

func New(w, h int) *Mono {
	if w < 0 {
		w = 0
	}
	if h < 0 {
		h = 0
	}
	stride := (w + 7) / 8
	return &Mono{W: w, H: h, Stride: stride, Pix: make([]byte, stride*h)}
}

func (m *Mono) In(x, y int) bool { return x >= 0 && y >= 0 && x < m.W && y < m.H }

func (m *Mono) Get(x, y int) bool {
	if !m.In(x, y) {
		return false
	}
	return m.Pix[y*m.Stride+x>>3]&(0x80>>(x&7)) != 0
}

func (m *Mono) Set(x, y int, black bool) {
	if !m.In(x, y) {
		return
	}
	i := y*m.Stride + x>>3
	bit := byte(0x80 >> (x & 7))
	if black {
		m.Pix[i] |= bit
	} else {
		m.Pix[i] &^= bit
	}
}

// FillRect sets all pixels of [x0,x1)×[y0,y1) (clipped).
func (m *Mono) FillRect(x0, y0, x1, y1 int, black bool) {
	if x0 < 0 {
		x0 = 0
	}
	if y0 < 0 {
		y0 = 0
	}
	if x1 > m.W {
		x1 = m.W
	}
	if y1 > m.H {
		y1 = m.H
	}
	for y := y0; y < y1; y++ {
		for x := x0; x < x1; x++ {
			m.Set(x, y, black)
		}
	}
}

// Count returns the number of black pixels.
func (m *Mono) Count() int {
	n := 0
	for y := 0; y < m.H; y++ {
		for x := 0; x < m.W; x++ {
			if m.Get(x, y) {
				n++
			}
		}
	}
	return n
}

// Base64 encodes the packed bits.
func (m *Mono) Base64() string { return base64.StdEncoding.EncodeToString(m.Pix) }

// FromBase64 decodes packed bits of a w×h bitmap.
func FromBase64(w, h int, data string) (*Mono, error) {
	b, err := base64.StdEncoding.DecodeString(data)
	if err != nil {
		return nil, err
	}
	m := New(w, h)
	if len(b) != len(m.Pix) {
		return nil, fmt.Errorf("bitmap: %d×%d needs %d bytes, got %d", w, h, len(m.Pix), len(b))
	}
	copy(m.Pix, b)
	return m, nil
}

// Row returns the packed bytes of row y (shares memory).
func (m *Mono) Row(y int) []byte { return m.Pix[y*m.Stride : (y+1)*m.Stride] }

var palette = color.Palette{color.Gray{Y: 255}, color.Gray{Y: 0}}

// Image returns a paletted image (white/black) for PNG output.
func (m *Mono) Image() *image.Paletted {
	img := image.NewPaletted(image.Rect(0, 0, m.W, m.H), palette)
	for y := 0; y < m.H; y++ {
		for x := 0; x < m.W; x++ {
			if m.Get(x, y) {
				img.Pix[y*img.Stride+x] = 1
			}
		}
	}
	return img
}

// WritePNG writes a 1-bit black/white PNG.
func (m *Mono) WritePNG(w io.Writer) error {
	enc := png.Encoder{CompressionLevel: png.BestCompression}
	return enc.Encode(w, m.Image())
}

// FromImage thresholds an image (luma < 128 → black); used by tests.
func FromImage(img image.Image) *Mono {
	b := img.Bounds()
	m := New(b.Dx(), b.Dy())
	for y := 0; y < b.Dy(); y++ {
		for x := 0; x < b.Dx(); x++ {
			g := color.GrayModel.Convert(img.At(b.Min.X+x, b.Min.Y+y)).(color.Gray)
			if g.Y < 128 {
				m.Set(x, y, true)
			}
		}
	}
	return m
}

// Rotate returns m rotated clockwise by deg (0/90/180/270), per layout-rules §3.
func (m *Mono) Rotate(deg int) *Mono {
	switch deg {
	case 90:
		r := New(m.H, m.W)
		for v := 0; v < m.H; v++ {
			for u := 0; u < m.W; u++ {
				if m.Get(u, v) {
					r.Set(m.H-1-v, u, true)
				}
			}
		}
		return r
	case 180:
		r := New(m.W, m.H)
		for v := 0; v < m.H; v++ {
			for u := 0; u < m.W; u++ {
				if m.Get(u, v) {
					r.Set(m.W-1-u, m.H-1-v, true)
				}
			}
		}
		return r
	case 270:
		r := New(m.H, m.W)
		for v := 0; v < m.H; v++ {
			for u := 0; u < m.W; u++ {
				if m.Get(u, v) {
					r.Set(v, m.W-1-u, true)
				}
			}
		}
		return r
	}
	return m
}

// Diff returns the number of differing pixels between equally sized bitmaps.
func Diff(a, b *Mono) int {
	if a.W != b.W || a.H != b.H {
		return a.W*a.H + b.W*b.H
	}
	n := 0
	for i := range a.Pix {
		x := a.Pix[i] ^ b.Pix[i]
		for ; x != 0; x &= x - 1 {
			n++
		}
	}
	return n
}
