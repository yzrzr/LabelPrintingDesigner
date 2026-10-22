package label_test

import (
	"archive/zip"
	"bytes"
	"encoding/binary"
	"fmt"
	"image/png"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/yzrzr/LabelPrintingDesigner/go/internal/testutil"
	"github.com/yzrzr/LabelPrintingDesigner/go/label"
)

// The bundles in testdata/conformance/bundle were exported by the designer
// (web/packages/core buildTestBundle) together with its own preview PNGs;
// rendering them in Go must reproduce those previews pixel for pixel.
func TestDesignerBundles(t *testing.T) {
	fonts := testutil.Fonts(t)
	files, _ := filepath.Glob(filepath.Join(testutil.ModuleRoot(t), "testdata", "conformance", "bundle", "*.zip"))
	if len(files) == 0 {
		t.Fatal("no bundles in testdata/conformance/bundle")
	}
	for _, f := range files {
		t.Run(filepath.Base(f), func(t *testing.T) {
			raw, err := os.ReadFile(f)
			if err != nil {
				t.Fatal(err)
			}
			if !label.IsBundle(raw) {
				t.Fatal("IsBundle = false")
			}
			b, err := label.LoadBundle(raw)
			if err != nil {
				t.Fatal(err)
			}
			if b.Data == nil || len(b.Previews) == 0 {
				t.Fatalf("data %v previews %v", b.Data != nil, b.Previews)
			}
			res, err := label.Render(b.Template, b.Data, label.Options{Fonts: fonts, Now: testutil.FixedNow, Location: testutil.Location})
			if err != nil {
				t.Fatal(err)
			}
			if len(res.Pages) != len(b.Previews) {
				t.Fatalf("%d pages, %d previews", len(res.Pages), len(b.Previews))
			}
			for i, name := range b.Previews {
				pb, _ := b.File(name)
				img, err := png.Decode(bytes.NewReader(pb))
				if err != nil {
					t.Fatal(err)
				}
				m := res.Pages[i].Bitmap
				if img.Bounds().Dx() != m.W || img.Bounds().Dy() != m.H {
					t.Fatalf("%s: preview %v, render %d×%d", name, img.Bounds(), m.W, m.H)
				}
				diff := 0
				for y := 0; y < m.H; y++ {
					for x := 0; x < m.W; x++ {
						r, _, _, _ := img.At(x, y).RGBA()
						if (r < 0x8000) != m.Get(x, y) {
							diff++
						}
					}
				}
				if diff != 0 {
					t.Errorf("%s: %d pixels differ from the designer preview", name, diff)
				}
			}
		})
	}
}

func zipOf(t *testing.T, files map[string]string) []byte {
	var buf bytes.Buffer
	zw := zip.NewWriter(&buf)
	for name, body := range files {
		w, err := zw.Create(name)
		if err != nil {
			t.Fatal(err)
		}
		w.Write([]byte(body))
	}
	if err := zw.Close(); err != nil {
		t.Fatal(err)
	}
	return buf.Bytes()
}

func zipStored(t *testing.T, name string, body []byte) []byte {
	t.Helper()
	var buf bytes.Buffer
	zw := zip.NewWriter(&buf)
	w, err := zw.CreateHeader(&zip.FileHeader{Name: name, Method: zip.Store})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := w.Write(body); err != nil {
		t.Fatal(err)
	}
	if err := zw.Close(); err != nil {
		t.Fatal(err)
	}
	return buf.Bytes()
}

func zipBig(t *testing.T, n int) []byte {
	t.Helper()
	var buf bytes.Buffer
	zw := zip.NewWriter(&buf)
	w, err := zw.Create("blob")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := w.Write(bytes.Repeat([]byte{'a'}, n)); err != nil {
		t.Fatal(err)
	}
	if err := zw.Close(); err != nil {
		t.Fatal(err)
	}
	return buf.Bytes()
}

func zipDuplicate(t *testing.T, name, body string) []byte {
	t.Helper()
	var buf bytes.Buffer
	zw := zip.NewWriter(&buf)
	for i := 0; i < 2; i++ {
		w, err := zw.Create(name)
		if err != nil {
			t.Fatal(err)
		}
		w.Write([]byte(body))
	}
	if err := zw.Close(); err != nil {
		t.Fatal(err)
	}
	return buf.Bytes()
}

// zipDeclaredSmaller stores a body but records a smaller uncompressed size.
func zipDeclaredSmaller(t *testing.T) []byte {
	t.Helper()
	body := []byte(`{"schemaVersion":"1.0","page":{"width":20,"height":10},"elements":[]}XXXX`)
	b := zipStored(t, "template.json", body)
	patchU32(b, []byte("PK\x03\x04"), 22, 1)
	patchU32(b, []byte("PK\x01\x02"), 24, 1)
	return b
}

func patchU32(b, sig []byte, off int, v uint32) {
	i := bytes.Index(b, sig)
	if i < 0 || i+off+4 > len(b) {
		panic("zip signature not found")
	}
	binary.LittleEndian.PutUint32(b[i+off:], v)
}

func TestBundleEdgeCases(t *testing.T) {
	tpl := `{"schemaVersion":"1.0","page":{"width":20,"height":10},"elements":[]}`
	b, err := label.LoadBundle(zipOf(t, map[string]string{"template.json": "\ufeff" + tpl, "img/a.png": "x"}))
	if err != nil {
		t.Fatalf("BOM template: %v", err)
	}
	if b.Data != nil {
		t.Error("no data.json must give nil Data")
	}
	if d, ok := b.File("./img\\a.png"); !ok || string(d) != "x" {
		t.Error("relative entry lookup failed")
	}
	if _, err := label.LoadBundle(zipOf(t, map[string]string{"data.json": "{}"})); err == nil || !strings.Contains(err.Error(), "template.json") {
		t.Errorf("missing template: %v", err)
	}
	if _, err := label.LoadBundle(zipOf(t, map[string]string{"template.json": tpl, "../evil": ""})); err == nil {
		t.Error("entry escaping the bundle must fail")
	}
	if _, err := label.LoadBundle([]byte(tpl)); err == nil {
		t.Error("plain JSON is not a bundle")
	}
	if _, err := label.LoadBundle(zipOf(t, map[string]string{"template.json": tpl, "a/../x": "z"})); err == nil || !strings.Contains(err.Error(), "invalid entry") {
		t.Errorf("a/../x: %v", err)
	}
	if _, err := label.LoadBundle(zipDuplicate(t, "template.json", tpl)); err == nil || !strings.Contains(err.Error(), "duplicate") {
		t.Errorf("duplicate: %v", err)
	}
	files := map[string]string{"template.json": tpl}
	for i := 0; i < 21; i++ {
		files[fmt.Sprintf("preview/p%02d.png", i)] = "png"
	}
	if _, err := label.LoadBundle(zipOf(t, files)); err == nil || !strings.Contains(err.Error(), "preview") {
		t.Errorf("previews: %v", err)
	}
	many := map[string]string{}
	for i := 0; i < 1001; i++ {
		many[fmt.Sprintf("f%d", i)] = "x"
	}
	if _, err := label.LoadBundle(zipOf(t, many)); err == nil || !strings.Contains(err.Error(), "entries") {
		t.Errorf("entry count: %v", err)
	}
	if _, err := label.LoadBundle(zipBig(t, label.MaxBundleBytes+1)); err == nil || !strings.Contains(err.Error(), "uncompressed") {
		t.Errorf("size: %v", err)
	}
	if _, err := label.LoadBundle(zipDeclaredSmaller(t)); err == nil {
		t.Error("declared size smaller than the body must fail")
	}
}
