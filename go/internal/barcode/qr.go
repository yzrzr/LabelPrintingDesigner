package barcode

import (
	"fmt"

	"github.com/boombuler/barcode/qr"
)

// QR is an encoded QR Code symbol without quiet zone.
type QR struct {
	Version int
	Size    int
	Mask    int
	// Modules[y][x] is true for dark modules.
	Modules [][]bool
}

// EncodeQR encodes content (UTF-8 byte mode unless numeric/alphanumeric
// suffices) at the given error correction level using the smallest version.
func EncodeQR(content, ecLevel string) (*QR, error) {
	if content == "" {
		return nil, fmt.Errorf("barcode: qrcode content is empty")
	}
	var level qr.ErrorCorrectionLevel
	switch ecLevel {
	case "L":
		level = qr.L
	case "", "M":
		level = qr.M
	case "Q":
		level = qr.Q
	case "H":
		level = qr.H
	default:
		return nil, fmt.Errorf("barcode: unknown QR ecLevel %q", ecLevel)
	}
	code, err := qr.Encode(content, level, qr.Auto)
	if err != nil {
		return nil, fmt.Errorf("barcode: qrcode: %w", err)
	}
	b := code.Bounds()
	size := b.Dx()
	m := make([][]bool, size)
	for y := 0; y < size; y++ {
		m[y] = make([]bool, size)
		for x := 0; x < size; x++ {
			r, _, _, _ := code.At(b.Min.X+x, b.Min.Y+y).RGBA()
			m[y][x] = r == 0
		}
	}
	ver := (size - 17) / 4
	ec := ecLevel
	if ec == "" {
		ec = "M"
	}
	cur := readMask(m, ec)
	if cur < 0 {
		return nil, fmt.Errorf("barcode: qrcode: cannot read format information")
	}
	return &QR{Version: ver, Size: size, Mask: remask(m, ver, ec, cur), Modules: m}, nil
}
