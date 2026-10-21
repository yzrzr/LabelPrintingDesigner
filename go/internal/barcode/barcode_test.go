package barcode

import (
	"reflect"
	"testing"
)

func sum(b []int) int {
	n := 0
	for _, v := range b {
		n += v
	}
	return n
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
