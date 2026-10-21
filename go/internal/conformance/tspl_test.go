package conformance

import (
	"bytes"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"testing"

	"github.com/yzrzr/LabelPrintingDesigner/go/bitmap"
	"github.com/yzrzr/LabelPrintingDesigner/go/internal/testutil"
	"github.com/yzrzr/LabelPrintingDesigner/go/profile"
	"github.com/yzrzr/LabelPrintingDesigner/go/tspl"
)

// TestTSPL encodes every fixture with the built-in 3B-T362U profile, compares
// the bytes with testdata/tspl/<fixture>.tspl and decodes the BITMAP data
// back to check it reproduces the rendered labels (polarity, row padding).
func TestTSPL(t *testing.T) {
	prof, err := profile.Builtin("4barcode-3b-t362u")
	if err != nil {
		t.Fatal(err)
	}
	dir := filepath.Join(testutil.ModuleRoot(t), "testdata", "tspl")
	for _, c := range cases(t) {
		t.Run(c.name+c.suffix, func(t *testing.T) {
			res := renderCase(t, c)
			job := res.Job(c.name)
			data, warnings, err := tspl.Encode(job, prof)
			if err != nil {
				t.Fatal(err)
			}
			if len(warnings) != 0 {
				t.Errorf("warnings: %v", warnings)
			}
			path := filepath.Join(dir, c.name+c.suffix+".tspl")
			if *update {
				if err := os.MkdirAll(dir, 0o755); err != nil {
					t.Fatal(err)
				}
				if err := os.WriteFile(path, data, 0o644); err != nil {
					t.Fatal(err)
				}
			} else if want, err := os.ReadFile(path); err != nil {
				t.Fatalf("missing TSPL snapshot (run with -update): %v", err)
			} else if !bytes.Equal(want, data) {
				t.Errorf("TSPL differs from %s", filepath.Base(path))
			}

			labels := decodeTSPL(t, data, prof.Invert())
			if len(labels) != len(job.Pages) {
				t.Fatalf("decoded %d labels, job has %d", len(labels), len(job.Pages))
			}
			for i, l := range labels {
				p := job.Pages[i]
				for y := 0; y < l.bitmap.H; y++ {
					for x := p.Bitmap.W; x < l.bitmap.W; x++ {
						if l.bitmap.Get(x, y) {
							t.Fatalf("label %d: row padding bit (%d,%d) would print", i+1, x, y)
						}
					}
				}
				got := bitmap.New(p.Bitmap.W, l.bitmap.H)
				for y := 0; y < got.H; y++ {
					copy(got.Row(y), l.bitmap.Row(y)[:got.Stride])
				}
				if d := bitmap.Diff(got, p.Bitmap); d != 0 {
					t.Errorf("label %d: decoded BITMAP differs in %d pixels", i+1, d)
				}
				if want := max(1, p.Copies); l.copies != want {
					t.Errorf("label %d: PRINT 1,%d, want %d", i+1, l.copies, want)
				}
			}
		})
	}
}

type decodedLabel struct {
	bitmap *bitmap.Mono
	copies int
}

// decodeTSPL parses the commands written by tspl.Encode.
func decodeTSPL(t *testing.T, data []byte, invert bool) []decodedLabel {
	t.Helper()
	var out []decodedLabel
	var cur *bitmap.Mono
	for len(data) > 0 {
		if bytes.HasPrefix(data, []byte("BITMAP ")) {
			parts := bytes.SplitN(data[len("BITMAP "):], []byte(","), 6)
			if len(parts) != 6 {
				t.Fatal("malformed BITMAP")
			}
			n := make([]int, 5)
			for i := range n {
				v, err := strconv.Atoi(string(parts[i]))
				if err != nil {
					t.Fatalf("BITMAP field %d: %v", i, err)
				}
				n[i] = v
			}
			x, y, wb, h, mode := n[0], n[1], n[2], n[3], n[4]
			if x != 0 || y != 0 || mode != 0 {
				t.Fatalf("BITMAP %d,%d mode %d", x, y, mode)
			}
			raw := parts[5][:wb*h]
			cur = bitmap.New(wb*8, h)
			for i, b := range raw {
				if invert {
					b = ^b
				}
				cur.Pix[i] = b
			}
			data = parts[5][wb*h:]
			if !bytes.HasPrefix(data, []byte("\r\n")) {
				t.Fatal("BITMAP data not followed by CRLF")
			}
			data = data[2:]
			continue
		}
		i := bytes.Index(data, []byte("\r\n"))
		if i < 0 {
			t.Fatalf("unterminated command %q", data)
		}
		cmd := string(data[:i])
		data = data[i+2:]
		if strings.HasPrefix(cmd, "PRINT 1,") {
			copies, _ := strconv.Atoi(strings.TrimPrefix(cmd, "PRINT 1,"))
			if cur == nil {
				t.Fatal("PRINT before BITMAP")
			}
			out = append(out, decodedLabel{bitmap: cur, copies: copies})
			cur = nil
		} else if !knownCommand(cmd) {
			t.Errorf("unexpected command %q", cmd)
		}
	}
	return out
}

func knownCommand(cmd string) bool {
	for _, p := range []string{"SIZE ", "GAP ", "BLINE ", "DIRECTION ", "REFERENCE ", "SPEED ", "DENSITY ", "CLS"} {
		if strings.HasPrefix(cmd, p) {
			return true
		}
	}
	return false
}
