package layout

import (
	"bytes"
	"encoding/hex"
	"encoding/json"
	"flag"
	"image"
	"os"
	"path/filepath"
	"testing"

	"github.com/yzrzr/LabelPrintingDesigner/go/internal/testutil"
)

// updateGray rewrites image-decode/gray.json from Go's toGray. The PNG samples
// live in spec/fixtures/image-decode/gray and are copied into testdata by
// scripts/sync-go-assets. Shared with the conformance -update flag name; each
// package is its own test binary.
var updateGray = flag.Bool("update", false, "rewrite image-decode/gray.json from toGray")

func TestImageDecodeGrayBaseline(t *testing.T) {
	dir := filepath.Join(testutil.ModuleRoot(t), "testdata", "conformance", "image-decode", "gray")
	entries, err := os.ReadDir(dir)
	if err != nil {
		t.Fatalf("gray samples missing (run scripts/sync-go-assets): %v", err)
	}
	got := map[string]string{}
	for _, e := range entries {
		if e.IsDir() || filepath.Ext(e.Name()) != ".png" {
			continue
		}
		b, err := os.ReadFile(filepath.Join(dir, e.Name()))
		if err != nil {
			t.Fatal(err)
		}
		img, _, err := image.Decode(bytes.NewReader(b))
		if err != nil {
			t.Fatalf("%s: %v", e.Name(), err)
		}
		got[e.Name()] = grayHex(toGray(img))
	}
	if len(got) == 0 {
		t.Fatal("no gray baseline PNGs")
	}
	out, err := json.MarshalIndent(got, "", "  ")
	if err != nil {
		t.Fatal(err)
	}
	out = append(out, '\n')
	dests := []string{filepath.Join(filepath.Dir(dir), "gray.json")}
	if r := testutil.RepoRoot(t); r != "" {
		dests = append(dests, filepath.Join(r, "spec", "fixtures", "image-decode", "gray.json"))
	}
	if *updateGray {
		for _, d := range dests {
			if err := os.WriteFile(d, out, 0o644); err != nil {
				t.Fatal(err)
			}
		}
		return
	}
	want, err := os.ReadFile(dests[0])
	if err != nil {
		t.Fatalf("missing gray.json (run go test ./internal/layout -update): %v", err)
	}
	if !bytes.Equal(want, out) {
		t.Errorf("gray.json differs from toGray (run go test ./internal/layout -update)")
	}
}

func grayHex(g *image.Gray) string {
	b := g.Bounds()
	w, h := b.Dx(), b.Dy()
	buf := make([]byte, 0, w*h)
	for y := 0; y < h; y++ {
		row := g.Pix[g.PixOffset(b.Min.X, b.Min.Y+y) : g.PixOffset(b.Min.X, b.Min.Y+y)+w]
		buf = append(buf, row...)
	}
	return hex.EncodeToString(buf)
}
