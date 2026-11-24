package tspl

import (
	"bytes"
	"errors"
	"math"
	"strconv"
	"strings"
	"testing"

	"github.com/yzrzr/LabelPrintingDesigner/go/bitmap"
	"github.com/yzrzr/LabelPrintingDesigner/go/printer"
	"github.com/yzrzr/LabelPrintingDesigner/go/profile"
)

func builtin(t *testing.T) *profile.Profile {
	t.Helper()
	p, err := profile.Builtin("4barcode-3b-t362u")
	if err != nil {
		t.Fatal(err)
	}
	return p
}

func job(pages ...printer.Page) *printer.Job {
	return &printer.Job{
		Name: "t", WidthMm: 60, HeightMm: 40,
		Media: printer.Media{Type: "gap", GapMm: 2},
		Pages: pages,
	}
}

func TestEncodeLayout(t *testing.T) {
	m := bitmap.New(480, 320)
	m.FillRect(0, 0, 8, 1, true)
	m.Set(479, 319, true)
	data, warnings, err := Encode(job(printer.Page{Bitmap: m, Copies: 3}), builtin(t))
	if err != nil || len(warnings) != 0 {
		t.Fatal(err, warnings)
	}
	head := "SIZE 60 mm,40 mm\r\nGAP 2 mm,0 mm\r\nDIRECTION 0,0\r\nREFERENCE 0,0\r\nSPEED 4\r\nDENSITY 8\r\nCLS\r\nBITMAP 0,0,60,320,0,"
	if !bytes.HasPrefix(data, []byte(head)) {
		t.Fatalf("unexpected header:\n%q", data[:min(len(data), len(head)+10)])
	}
	bm := data[len(head) : len(head)+60*320]
	if bm[0] != 0x00 {
		t.Errorf("first byte (8 black pixels) = %#x, want 0x00 with bitmapInvert", bm[0])
	}
	if bm[1] != 0xFF {
		t.Errorf("white byte = %#x, want 0xFF", bm[1])
	}
	if bm[len(bm)-1] != 0xFE {
		t.Errorf("last byte = %#x, want 0xFE", bm[len(bm)-1])
	}
	if tail := string(data[len(head)+60*320:]); tail != "\r\nPRINT 1,3\r\n" {
		t.Errorf("tail = %q", tail)
	}
}

func TestEncodeSkipsBusinessLabelCap(t *testing.T) {
	prof := builtin(t)
	above := printer.DefaultMaxLabels + 1
	data, _, err := Encode(job(printer.Page{Bitmap: bitmap.New(8, 8), Copies: above}), prof)
	if err != nil {
		t.Fatal(err)
	}
	want := "PRINT 1," + strconv.Itoa(above) + "\r\n"
	if !bytes.Contains(data, []byte(want)) {
		t.Fatalf("direct Encode rejected or dropped %d copies: %q", above, data)
	}
	// MaxInt32 itself still encodes. MaxInt32+1 is only representable where int is wider.
	data, _, err = Encode(job(printer.Page{Bitmap: bitmap.New(8, 8), Copies: math.MaxInt32}), prof)
	if err != nil {
		t.Fatal(err)
	}
	if !bytes.Contains(data, []byte("PRINT 1,2147483647\r\n")) {
		t.Fatalf("MaxInt32 copies not encoded: %q", data[len(data)-32:])
	}
	if math.MaxInt > math.MaxInt32 {
		over := math.MaxInt32
		over++
		_, _, err = Encode(job(printer.Page{Bitmap: bitmap.New(8, 8), Copies: over}), prof)
		if err == nil || !errors.Is(err, printer.ErrLimitExceeded) {
			t.Fatalf("MaxInt32+1 err = %v", err)
		}
		if !strings.Contains(err.Error(), "32-bit") {
			t.Fatalf("MaxInt32+1 error should name the wire bound, got %v", err)
		}
	}
}

func TestEncodeRejectsOverflowCopies(t *testing.T) {
	overflow := job(
		printer.Page{Bitmap: bitmap.New(8, 8), Copies: 1 << 62},
		printer.Page{Bitmap: bitmap.New(8, 8), Copies: 1 << 62},
	)
	data, _, err := Encode(overflow, builtin(t))
	if err == nil || !errors.Is(err, printer.ErrLimitExceeded) {
		t.Fatalf("err = %v", err)
	}
	if bytes.Contains(data, []byte("PRINT")) {
		t.Fatalf("overflow job emitted %q", data)
	}
	one := job(printer.Page{Bitmap: bitmap.New(8, 8), Copies: 1 << 62})
	data, _, err = Encode(one, builtin(t))
	if err == nil || !errors.Is(err, printer.ErrLimitExceeded) || bytes.Contains(data, []byte("PRINT")) {
		t.Fatalf("single huge page: err=%v data=%q", err, data)
	}
}

func TestPolarityAndPadding(t *testing.T) {
	m := bitmap.New(10, 1)
	m.Set(0, 0, true)
	m.Set(9, 0, true)
	var buf []byte
	buf = AppendBitmap(buf, 0, 0, m, false)
	want := "BITMAP 0,0,2,1,0,\x80\x40\r\n"
	if string(buf) != want {
		t.Errorf("non-inverted = %q, want %q", buf, want)
	}
	buf = AppendBitmap(nil, 0, 0, m, true)
	want = "BITMAP 0,0,2,1,0,\x7f\xbf\r\n"
	if string(buf) != want {
		t.Errorf("inverted = %q, want %q (padding bits must stay 'no print')", buf, want)
	}
}

func TestSettings(t *testing.T) {
	p := builtin(t)
	p.OriginOffsetDots.X = -3
	p.OriginOffsetDots.Y = 2
	p.InitCommands = []string{"SET TEAR ON"}
	d, s := 20, 9.0
	j := job(printer.Page{Bitmap: bitmap.New(480, 320)}, printer.Page{Bitmap: bitmap.New(480, 320), Copies: 2})
	j.Density, j.Speed, j.PrintDirection = &d, &s, 180
	j.Media = printer.Media{Type: "blackmark", GapMm: 3, OffsetMm: 1.5}
	data, warnings, err := Encode(j, p)
	if err != nil {
		t.Fatal(err)
	}
	if len(warnings) != 2 {
		t.Errorf("warnings = %v, want speed and density clamps", warnings)
	}
	text := string(data)
	for _, want := range []string{
		"BLINE 3 mm,1.5 mm\r\n", "DIRECTION 1,0\r\n", "SPEED 5\r\n", "DENSITY 15\r\n",
		"SET TEAR ON\r\nCLS\r\n", "BITMAP 0,2,60,320,0,", "PRINT 1,1\r\n", "PRINT 1,2\r\n",
	} {
		if !strings.Contains(text, want) {
			t.Errorf("missing %q", want)
		}
	}
	if n := strings.Count(text, "CLS\r\n"); n != 2 {
		t.Errorf("CLS count = %d", n)
	}
	// A 3-dot left crop leaves 477 dots = 60 bytes per row.
	if !strings.Contains(text, "BITMAP 0,2,60,320,0,") {
		t.Error("cropped bitmap header wrong")
	}
}

func TestContinuousAndErrors(t *testing.T) {
	j := job(printer.Page{Bitmap: bitmap.New(8, 8)})
	j.Media.Type = "continuous"
	data, _, err := Encode(j, builtin(t))
	if err != nil || !strings.Contains(string(data), "GAP 0,0\r\n") {
		t.Fatal(err, string(data[:40]))
	}
	if _, _, err := Encode(job(), builtin(t)); err == nil {
		t.Error("empty job should fail")
	}
	if _, _, err := Encode(nil, builtin(t)); err == nil {
		t.Error("nil job")
	}
	if _, _, err := Encode(job(printer.Page{Bitmap: bitmap.New(8, 8)}), nil); err == nil {
		t.Error("nil profile")
	}
	bad := builtin(t)
	bad.InitCommands = []string{"SET TEAR ON\r\nSIZE"}
	if _, _, err := Encode(job(printer.Page{Bitmap: bitmap.New(8, 8)}), bad); err == nil || !strings.Contains(err.Error(), "control") {
		t.Fatalf("init command err = %v", err)
	}
}

func TestRegistered(t *testing.T) {
	if _, err := printer.DefaultRegistry.Encoder("tspl"); err != nil {
		t.Fatal(err)
	}
}
