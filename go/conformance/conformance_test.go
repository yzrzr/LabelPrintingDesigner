// Package conformance runs spec/fixtures through the Go SDK and compares the
// result with the committed expected.ir.json / expected.png snapshots. Run
// with -update to regenerate them after a reviewed rendering change.
package conformance

import (
	"bytes"
	"encoding/json"
	"flag"
	"fmt"
	"image/png"
	"os"
	"path/filepath"
	"strings"
	"testing"

	labelkit "corp.internal/labelkit"
	"corp.internal/labelkit/bitmap"
	"corp.internal/labelkit/internal/testutil"
	"corp.internal/labelkit/template"
)

var update = flag.Bool("update", false, "rewrite expected snapshots")

type fixtureCase struct {
	dir, data, suffix string
}

func cases(t *testing.T) []fixtureCase {
	root := testutil.RepoRoot(t)
	dirs, _ := filepath.Glob(filepath.Join(root, "spec", "fixtures", "*", "template.json"))
	var out []fixtureCase
	for _, tp := range dirs {
		dir := filepath.Dir(tp)
		datas, _ := filepath.Glob(filepath.Join(dir, "data*.json"))
		for _, d := range datas {
			suffix := strings.TrimSuffix(strings.TrimPrefix(filepath.Base(d), "data"), ".json")
			out = append(out, fixtureCase{dir: dir, data: d, suffix: suffix})
		}
	}
	if len(out) == 0 {
		t.Fatal("no fixtures found")
	}
	return out
}

func render(t *testing.T, c fixtureCase) *labelkit.Result {
	tpl, err := template.LoadFile(filepath.Join(c.dir, "template.json"))
	if err != nil {
		t.Fatalf("load: %v", err)
	}
	b, err := os.ReadFile(c.data)
	if err != nil {
		t.Fatal(err)
	}
	data, err := labelkit.DecodeData(b)
	if err != nil {
		t.Fatal(err)
	}
	res, err := labelkit.Render(tpl, data, labelkit.RenderOptions{
		Fonts: testutil.Fonts(t), Now: testutil.FixedNow, Location: testutil.Location,
	})
	if err != nil {
		t.Fatalf("render: %v", err)
	}
	return res
}

func TestFixtures(t *testing.T) {
	for _, c := range cases(t) {
		name := filepath.Base(c.dir) + c.suffix
		t.Run(name, func(t *testing.T) {
			res := render(t, c)
			irJSON, err := json.MarshalIndent(res.IR, "", "  ")
			if err != nil {
				t.Fatal(err)
			}
			irJSON = append(irJSON, '\n')
			irPath := filepath.Join(c.dir, "expected"+c.suffix+".ir.json")
			if *update {
				if err := os.WriteFile(irPath, irJSON, 0o644); err != nil {
					t.Fatal(err)
				}
				for i, p := range res.Pages {
					var buf bytes.Buffer
					if err := p.Bitmap.WritePNG(&buf); err != nil {
						t.Fatal(err)
					}
					if err := os.WriteFile(pngPath(c, i, len(res.Pages)), buf.Bytes(), 0o644); err != nil {
						t.Fatal(err)
					}
				}
				return
			}
			want, err := os.ReadFile(irPath)
			if err != nil {
				t.Fatalf("missing snapshot (run go test ./conformance -update): %v", err)
			}
			if !bytes.Equal(want, irJSON) {
				t.Errorf("IR differs from %s (run with -update after review)", irPath)
			}
			for i, p := range res.Pages {
				f, err := os.Open(pngPath(c, i, len(res.Pages)))
				if err != nil {
					t.Fatalf("missing PNG snapshot: %v", err)
				}
				img, err := png.Decode(f)
				f.Close()
				if err != nil {
					t.Fatal(err)
				}
				if d := bitmap.Diff(bitmap.FromImage(img), p.Bitmap); d != 0 {
					t.Errorf("page %d: %d pixels differ from snapshot", i+1, d)
				}
			}
		})
	}
}

func pngPath(c fixtureCase, i, n int) string {
	if n == 1 {
		return filepath.Join(c.dir, "expected"+c.suffix+".png")
	}
	return filepath.Join(c.dir, "expected"+c.suffix+fmt.Sprintf("-p%d.png", i+1))
}
