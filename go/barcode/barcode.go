// Package barcode encodes the P0 symbologies into bar/space widths and QR
// module matrices. Encoding follows spec/docs/layout-rules.md §5–§6 so that
// the Go and TypeScript implementations produce identical symbols.
package barcode

import (
	"fmt"
	"strings"
)

// Linear is an encoded one-dimensional barcode.
type Linear struct {
	Symbology string
	// Data is the encoded content including any computed check digit.
	Data string
	// HRI is the human readable text.
	HRI string
	// Bars alternates bar/space widths in dots, starting with a bar.
	Bars []int
}

// Width returns the total width of the bars in dots.
func (l *Linear) Width() int {
	w := 0
	for _, b := range l.Bars {
		w += b
	}
	return w
}

// EncodeLinear encodes content with the given symbology. moduleDots is the
// narrow bar width; ratio is only used by Code39.
func EncodeLinear(symbology, content string, moduleDots int, ratio float64, code39Checksum bool) (*Linear, error) {
	if moduleDots < 1 {
		moduleDots = 1
	}
	switch symbology {
	case "code128":
		modules, err := Code128Modules(content)
		if err != nil {
			return nil, err
		}
		return &Linear{Symbology: symbology, Data: content, HRI: content, Bars: modulesToBars(modules, moduleDots)}, nil
	case "code39":
		return encodeCode39(content, moduleDots, ratio, code39Checksum)
	case "ean13":
		data, err := normalizeEAN(content, 13)
		if err != nil {
			return nil, err
		}
		return &Linear{Symbology: symbology, Data: data, HRI: data, Bars: modulesToBars(ean13Modules(data), moduleDots)}, nil
	case "ean8":
		data, err := normalizeEAN(content, 8)
		if err != nil {
			return nil, err
		}
		return &Linear{Symbology: symbology, Data: data, HRI: data, Bars: modulesToBars(ean8Modules(data), moduleDots)}, nil
	case "upca":
		data, err := normalizeEAN(content, 12)
		if err != nil {
			return nil, err
		}
		return &Linear{Symbology: symbology, Data: data, HRI: data, Bars: modulesToBars(ean13Modules("0"+data), moduleDots)}, nil
	}
	return nil, fmt.Errorf("barcode: unsupported symbology %q", symbology)
}

// modulesToBars converts a '1'/'0' module string (starting with '1') into
// run widths scaled by moduleDots.
func modulesToBars(modules string, moduleDots int) []int {
	var bars []int
	run := 0
	for i := 0; i < len(modules); i++ {
		run++
		if i == len(modules)-1 || modules[i+1] != modules[i] {
			bars = append(bars, run*moduleDots)
			run = 0
		}
	}
	return bars
}

// ---- EAN / UPC ----

var eanL = [10]string{"0001101", "0011001", "0010011", "0111101", "0100011", "0110001", "0101111", "0111011", "0110111", "0001011"}

var eanParity = [10]string{"LLLLLL", "LLGLGG", "LLGGLG", "LLGGGL", "LGLLGG", "LGGLLG", "LGGGLL", "LGLGLG", "LGLGGL", "LGGLGL"}

func eanR(d byte) string {
	l := eanL[d-'0']
	b := make([]byte, len(l))
	for i := range l {
		if l[i] == '0' {
			b[i] = '1'
		} else {
			b[i] = '0'
		}
	}
	return string(b)
}

func eanG(d byte) string {
	r := eanR(d)
	b := make([]byte, len(r))
	for i := range r {
		b[i] = r[len(r)-1-i]
	}
	return string(b)
}

// EANCheckDigit computes the GS1 mod-10 check digit for digits (without check digit).
func EANCheckDigit(digits string) byte {
	sum := 0
	for i := 0; i < len(digits); i++ {
		d := int(digits[len(digits)-1-i] - '0')
		if i%2 == 0 {
			sum += 3 * d
		} else {
			sum += d
		}
	}
	return byte('0' + (10-sum%10)%10)
}

func normalizeEAN(content string, length int) (string, error) {
	for i := 0; i < len(content); i++ {
		if content[i] < '0' || content[i] > '9' {
			return "", fmt.Errorf("barcode: %q must contain digits only", content)
		}
	}
	switch len(content) {
	case length - 1:
		return content + string(EANCheckDigit(content)), nil
	case length:
		want := EANCheckDigit(content[:length-1])
		if content[length-1] != want {
			return "", fmt.Errorf("barcode: %q has wrong check digit (want %c)", content, want)
		}
		return content, nil
	}
	return "", fmt.Errorf("barcode: %q must have %d or %d digits", content, length-1, length)
}

func ean13Modules(data string) string {
	var sb strings.Builder
	sb.WriteString("101")
	parity := eanParity[data[0]-'0']
	for i := 1; i <= 6; i++ {
		if parity[i-1] == 'L' {
			sb.WriteString(eanL[data[i]-'0'])
		} else {
			sb.WriteString(eanG(data[i]))
		}
	}
	sb.WriteString("01010")
	for i := 7; i <= 12; i++ {
		sb.WriteString(eanR(data[i]))
	}
	sb.WriteString("101")
	return sb.String()
}

func ean8Modules(data string) string {
	var sb strings.Builder
	sb.WriteString("101")
	for i := 0; i < 4; i++ {
		sb.WriteString(eanL[data[i]-'0'])
	}
	sb.WriteString("01010")
	for i := 4; i < 8; i++ {
		sb.WriteString(eanR(data[i]))
	}
	sb.WriteString("101")
	return sb.String()
}

// ---- Code39 ----

const code39Chars = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ-. $/+%"

var code39Patterns = map[byte]string{
	'0': "nnnwwnwnn", '1': "wnnwnnnnw", '2': "nnwwnnnnw", '3': "wnwwnnnnn", '4': "nnnwwnnnw",
	'5': "wnnwwnnnn", '6': "nnwwwnnnn", '7': "nnnwnnwnw", '8': "wnnwnnwnn", '9': "nnwwnnwnn",
	'A': "wnnnnwnnw", 'B': "nnwnnwnnw", 'C': "wnwnnwnnn", 'D': "nnnnwwnnw", 'E': "wnnnwwnnn",
	'F': "nnwnwwnnn", 'G': "nnnnnwwnw", 'H': "wnnnnwwnn", 'I': "nnwnnwwnn", 'J': "nnnnwwwnn",
	'K': "wnnnnnnww", 'L': "nnwnnnnww", 'M': "wnwnnnnwn", 'N': "nnnnwnnww", 'O': "wnnnwnnwn",
	'P': "nnwnwnnwn", 'Q': "nnnnnnwww", 'R': "wnnnnnwwn", 'S': "nnwnnnwwn", 'T': "nnnnwnwwn",
	'U': "wwnnnnnnw", 'V': "nwwnnnnnw", 'W': "wwwnnnnnn", 'X': "nwnnwnnnw", 'Y': "wwnnwnnnn",
	'Z': "nwwnwnnnn", '-': "nwnnnnwnw", '.': "wwnnnnwnn", ' ': "nwwnnnwnn", '$': "nwnwnwnnn",
	'/': "nwnwnnnwn", '+': "nwnnnwnwn", '%': "nnnwnwnwn", '*': "nwnnwnwnn",
}

func encodeCode39(content string, moduleDots int, ratio float64, checksum bool) (*Linear, error) {
	if ratio == 0 {
		ratio = 2.5
	}
	data := strings.ToUpper(content)
	sum := 0
	for i := 0; i < len(data); i++ {
		idx := strings.IndexByte(code39Chars, data[i])
		if idx < 0 {
			return nil, fmt.Errorf("barcode: code39 cannot encode %q", content[i:i+1])
		}
		sum += idx
	}
	if data == "" {
		return nil, fmt.Errorf("barcode: code39 content is empty")
	}
	if checksum {
		data += string(code39Chars[sum%43])
	}
	wide := roundHalfAway(ratio * float64(moduleDots))
	if wide < moduleDots+1 {
		wide = moduleDots + 1
	}
	full := "*" + data + "*"
	var bars []int
	for i := 0; i < len(full); i++ {
		if i > 0 {
			bars = append(bars, moduleDots)
		}
		for _, c := range code39Patterns[full[i]] {
			if c == 'w' {
				bars = append(bars, wide)
			} else {
				bars = append(bars, moduleDots)
			}
		}
	}
	return &Linear{Symbology: "code39", Data: data, HRI: data, Bars: bars}, nil
}

func roundHalfAway(v float64) int {
	if v < 0 {
		return -int(-v + 0.5)
	}
	return int(v + 0.5)
}
