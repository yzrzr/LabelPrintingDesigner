// Package conformance runs the shared fixtures (testdata/conformance, a copy
// of spec/fixtures) through the SDK and compares the result with the
// committed expected*.ir.json / expected*.png snapshots. Run with -update to
// regenerate them after a reviewed rendering change; inside the repository
// the snapshots are written to spec/fixtures as well.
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

	"github.com/santhosh-tekuri/jsonschema/v5"

	"github.com/yzrzr/LabelPrintingDesigner/go/bitmap"
	"github.com/yzrzr/LabelPrintingDesigner/go/internal/assets"
	"github.com/yzrzr/LabelPrintingDesigner/go/internal/testutil"
	"github.com/yzrzr/LabelPrintingDesigner/go/label"
)

var update = flag.Bool("update", false, "rewrite expected snapshots")

type fixtureCase struct {
	name, dir, data, suffix string
}

func fixturesDir(t *testing.T) string {
	return filepath.Join(testutil.ModuleRoot(t), "testdata", "conformance")
}

func cases(t *testing.T) []fixtureCase {
	dirs, _ := filepath.Glob(filepath.Join(fixturesDir(t), "*", "template.json"))
	var out []fixtureCase
	for _, tp := range dirs {
		dir := filepath.Dir(tp)
		datas, _ := filepath.Glob(filepath.Join(dir, "data*.json"))
		for _, d := range datas {
			suffix := strings.TrimSuffix(strings.TrimPrefix(filepath.Base(d), "data"), ".json")
			out = append(out, fixtureCase{name: filepath.Base(dir), dir: dir, data: d, suffix: suffix})
		}
	}
	if len(out) == 0 {
		t.Fatal("no fixtures found in testdata/conformance (run scripts/sync-go-assets)")
	}
	return out
}

func renderCase(t *testing.T, c fixtureCase) *label.Result {
	tpl, err := label.LoadTemplateFile(filepath.Join(c.dir, "template.json"))
	if err != nil {
		t.Fatalf("load: %v", err)
	}
	b, err := os.ReadFile(c.data)
	if err != nil {
		t.Fatal(err)
	}
	data, err := label.DecodeData(b)
	if err != nil {
		t.Fatal(err)
	}
	res, err := label.Render(tpl, data, label.Options{
		Fonts: testutil.Fonts(t), Now: testutil.FixedNow, Location: testutil.Location,
	})
	if err != nil {
		t.Fatalf("render: %v", err)
	}
	return res
}

func irSchema(t *testing.T) *jsonschema.Schema {
	c := jsonschema.NewCompiler()
	c.Draft = jsonschema.Draft2020
	if err := c.AddResource(assets.IRSchemaURL, bytes.NewReader(assets.IRSchema())); err != nil {
		t.Fatal(err)
	}
	s, err := c.Compile(assets.IRSchemaURL)
	if err != nil {
		t.Fatal(err)
	}
	return s
}

// writeSnapshot writes into testdata and, inside the repository, spec/fixtures.
func writeSnapshot(t *testing.T, c fixtureCase, name string, b []byte) {
	dirs := []string{c.dir}
	if r := testutil.RepoRoot(t); r != "" {
		dirs = append(dirs, filepath.Join(r, "spec", "fixtures", c.name))
	}
	for _, d := range dirs {
		if err := os.WriteFile(filepath.Join(d, name), b, 0o644); err != nil {
			t.Fatal(err)
		}
	}
}

func TestFixtures(t *testing.T) {
	schema := irSchema(t)
	for _, c := range cases(t) {
		t.Run(c.name+c.suffix, func(t *testing.T) {
			res := renderCase(t, c)
			irJSON, err := json.MarshalIndent(res.IR, "", "  ")
			if err != nil {
				t.Fatal(err)
			}
			irJSON = append(irJSON, '\n')
			var doc any
			if err := json.Unmarshal(irJSON, &doc); err != nil {
				t.Fatal(err)
			}
			if err := schema.Validate(doc); err != nil {
				t.Errorf("IR does not match ir-1.0.json: %v", err)
			}
			irName := "expected" + c.suffix + ".ir.json"
			if *update {
				writeSnapshot(t, c, irName, irJSON)
				for i, p := range res.Pages {
					var buf bytes.Buffer
					if err := p.Bitmap.WritePNG(&buf); err != nil {
						t.Fatal(err)
					}
					writeSnapshot(t, c, pngName(c, i, len(res.Pages)), buf.Bytes())
				}
				return
			}
			want, err := os.ReadFile(filepath.Join(c.dir, irName))
			if err != nil {
				t.Fatalf("missing snapshot (run go test ./internal/conformance -update): %v", err)
			}
			if !bytes.Equal(want, irJSON) {
				t.Errorf("IR differs from %s (run with -update after review)", irName)
			}
			for i, p := range res.Pages {
				f, err := os.Open(filepath.Join(c.dir, pngName(c, i, len(res.Pages))))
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

func pngName(c fixtureCase, i, n int) string {
	if n == 1 {
		return "expected" + c.suffix + ".png"
	}
	return "expected" + c.suffix + fmt.Sprintf("-p%d.png", i+1)
}
