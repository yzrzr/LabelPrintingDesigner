package barcode

import (
	"reflect"
	"strings"
	"testing"
)

func sum(b []int) int {
	n := 0
	for _, v := range b {
		n += v
	}
	return n
}

func TestCode128PatternWidths(t *testing.T) {
	if len(code128Patterns) != 107 {
		t.Fatalf("%d patterns", len(code128Patterns))
	}
	for i, p := range code128Patterns {
		n := 0
		for _, c := range p {
			n += int(c - '0')
		}
		want := 11
		if i == 106 {
			want = 13
		}
		if n != want {
			t.Errorf("pattern %d %q sums to %d, want %d", i, p, n, want)
		}
	}
	if code128Patterns[102] != "411131" {
		t.Fatalf("value 102 = %s", code128Patterns[102])
	}
	mod, err := Code128Modules("AB")
	if err != nil {
		t.Fatal(err)
	}
	if len(mod) != 57 {
		t.Fatalf("Code128Modules(AB) length %d, want 57 (%s)", len(mod), mod)
	}
	vals, err := Code128Values("AB")
	if err != nil {
		t.Fatal(err)
	}
	if !reflect.DeepEqual(vals, []int{104, 33, 34, 102}) {
		t.Fatalf("AB values %v", vals)
	}
}

func TestCode128Values(t *testing.T) {
	cases := []struct {
		in   string
		want []int
	}{
		// Start C, 12, 34, check (105+12+68)%103=82 (stop is added by Code128Modules).
		{"1234", []int{105, 12, 34, 82}},
		// Start B, A=33 B=34 C=35, check (104+33+68+105)%103=1.
		{"ABC", []int{104, 33, 34, 35, 1}},
	}
	for _, c := range cases {
		got, err := Code128Values(c.in)
		if err != nil {
			t.Fatal(err)
		}
		if !reflect.DeepEqual(got, c.want) {
			t.Errorf("Code128Values(%q) = %v, want %v", c.in, got, c.want)
		}
	}
	// Long digit runs must switch to code set C (fewer symbols than set B).
	got, _ := Code128Values("ABC-1234567890")
	if len(got) > 4+1+5+3 {
		t.Errorf("ABC-1234567890 uses %d symbols, expected set C for the digits: %v", len(got), got)
	}
	if _, err := Code128Values("中文"); err == nil {
		t.Error("non-ASCII content must fail")
	}
}

func TestLinearWidths(t *testing.T) {
	cases := []struct {
		sym, in, data string
		modules       int
	}{
		{"ean13", "690123456789", "6901234567892", 95},
		{"ean13", "6901234567892", "6901234567892", 95},
		{"ean8", "9638507", "96385074", 67},
		{"upca", "03600029145", "036000291452", 95},
		{"code128", "1234", "1234", 11*4 + 13},
	}
	for _, c := range cases {
		l, err := EncodeLinear(c.sym, c.in, 2, 2.5, false)
		if err != nil {
			t.Fatalf("%s %s: %v", c.sym, c.in, err)
		}
		if l.Data != c.data {
			t.Errorf("%s %s: data %q, want %q", c.sym, c.in, l.Data, c.data)
		}
		if w := sum(l.Bars); w != 2*c.modules {
			t.Errorf("%s %s: width %d dots, want %d", c.sym, c.in, w, 2*c.modules)
		}
		if len(l.Bars)%2 != 1 {
			t.Errorf("%s: bars must start and end with a bar", c.sym)
		}
	}
	if _, err := EncodeLinear("ean13", "6901234567890", 2, 2.5, false); err == nil {
		t.Error("wrong EAN-13 check digit must fail")
	}
}

func TestCode39(t *testing.T) {
	l, err := EncodeLinear("code39", "LK-2026", 2, 2.5, false)
	if err != nil {
		t.Fatal(err)
	}
	// 9 symbols (with * start/stop), each 6 narrow + 3 wide (2.5) + 1 narrow gap.
	narrow, wide := 2, 5
	want := 9*(6*narrow+3*wide) + 8*narrow
	if w := sum(l.Bars); w != want {
		t.Errorf("width %d, want %d", w, want)
	}
	if l, err := EncodeLinear("code39", "lk-2026", 2, 2.5, false); err != nil || l.Data != "LK-2026" {
		t.Errorf("lowercase must be upper-cased: %v %v", l, err)
	}
	if _, err := EncodeLinear("code39", "条码", 2, 2.5, false); err == nil {
		t.Error("non code39 characters must fail")
	}
}

func TestQR(t *testing.T) {
	q, err := EncodeQR("SO202610210001", "M")
	if err != nil {
		t.Fatal(err)
	}
	if q.Version != 1 || q.Size != 21 || len(q.Modules) != 21 {
		t.Errorf("version %d size %d", q.Version, q.Size)
	}
	// Finder pattern corners are dark.
	if !q.Modules[0][0] || !q.Modules[0][20] || !q.Modules[20][0] {
		t.Error("finder patterns missing")
	}
}

func TestQRMask(t *testing.T) {
	// Fixture contents plus a spread of versions (incl. ≥ 7 with version info)
	// and EC levels.
	contents := []string{
		"https://example.com/o/SO202610210001", "https://example.com/o/SO202610210002",
		"标签打印测试 LabelKit 60×40", "SO202610210001", "0123456789", "HELLO WORLD $%*+-./:",
		strings.Repeat("LabelKit 标签 ", 12), strings.Repeat("9", 400),
	}
	for _, c := range contents {
		for _, ec := range []string{"L", "M", "Q", "H"} {
			q, err := EncodeQR(c, ec)
			if err != nil {
				t.Fatal(err)
			}
			if got := readMask(q.Modules, ec); got != q.Mask {
				t.Errorf("%q/%s: format info says mask %d, Mask = %d", c, ec, got, q.Mask)
			}
			f := functionModules(q.Version)
			best := -1
			for k := 0; k < 8; k++ {
				m := make([][]bool, q.Size)
				for i := range m {
					m[i] = make([]bool, q.Size)
					for j := range m[i] {
						m[i][j] = q.Modules[i][j] != (!f[i][j] && (maskBit(k, i, j) != maskBit(q.Mask, i, j)))
					}
				}
				putFormat(m, ec, k)
				if k == q.Mask {
					for i := range m {
						for j := range m[i] {
							if m[i][j] != q.Modules[i][j] {
								t.Fatalf("%q/%s: re-masking with mask %d changes module (%d,%d)", c, ec, k, i, j)
							}
						}
					}
				}
				if p := QRPenalty(m); best < 0 || p < best {
					best = p
				}
			}
			if p := QRPenalty(q.Modules); p != best {
				t.Errorf("%q/%s v%d: mask %d penalty %d, best %d", c, ec, q.Version, q.Mask, p, best)
			}
		}
	}
	// layout-rules §6 example: N4 uses floor(|p − 50| / 5); with node-qrcode's
	// ceil-based N4 this symbol would get mask 3.
	q, _ := EncodeQR("https://example.com/o/SO202610210001", "M")
	if q.Version != 3 || q.Mask != 2 {
		t.Errorf("order QR: version %d mask %d, want 3 / 2", q.Version, q.Mask)
	}
}
