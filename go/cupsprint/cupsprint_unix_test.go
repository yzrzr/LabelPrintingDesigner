//go:build darwin || linux

package cupsprint

import "testing"

func TestParseOptions(t *testing.T) {
	in := `copies=1 device-uri=smb://PC/4BARCODE%203B-T362U printer-info='4BARCODE 3B-T362U @ PC' printer-location printer-make-and-model='Generic PostScript Printer' printer-state=3 note="a \"q\" b" esc=a\ b`
	o := parseOptions(in)
	want := map[string]string{
		"copies": "1", "device-uri": "smb://PC/4BARCODE%203B-T362U", "printer-info": "4BARCODE 3B-T362U @ PC",
		"printer-location": "", "printer-make-and-model": "Generic PostScript Printer", "printer-state": "3",
		"note": `a "q" b`, "esc": "a b",
	}
	for k, v := range want {
		if got, ok := o[k]; !ok || got != v {
			t.Errorf("%s = %q (present %v), want %q", k, got, ok, v)
		}
	}
}

func TestIsRawDriver(t *testing.T) {
	for in, want := range map[string]bool{
		"Local Raw Printer": true, "": true, "Generic Text-Only Printer": true,
		"Generic PostScript Printer": false, "4BARCODE 3B-T362U": false,
	} {
		if got := IsRawDriver(in); got != want {
			t.Errorf("IsRawDriver(%q) = %v", in, got)
		}
	}
}
