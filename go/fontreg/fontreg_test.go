package fontreg_test

import (
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/yzrzr/LabelPrintingDesigner/go/fontreg"
	"github.com/yzrzr/LabelPrintingDesigner/go/internal/testutil"
)

func writeManifest(t *testing.T, dir, body string) string {
	t.Helper()
	p := filepath.Join(dir, "manifest.json")
	if err := os.WriteFile(p, []byte(body), 0o644); err != nil {
		t.Fatal(err)
	}
	return p
}

func TestManifestSchemaRejectsIncompleteFace(t *testing.T) {
	dir := t.TempDir()
	p := writeManifest(t, dir, `{"manifestVersion":"1.0","fonts":[{"family":"X","faces":[{"weight":450}]}]}`)
	r := fontreg.New()
	err := r.LoadManifestFile(p)
	if err == nil || !strings.Contains(err.Error(), "schema") {
		t.Fatalf("err = %v", err)
	}
	if len(r.Problems) != 0 {
		t.Fatalf("schema failure must not record problems: %+v", r.Problems)
	}
}

func TestRejectTTC(t *testing.T) {
	r := fontreg.New()
	if _, err := r.AddFont("X", 400, false, []byte("ttcf\x00\x00")); err == nil || !strings.Contains(err.Error(), "TTC") {
		t.Fatalf("err = %v", err)
	}
	dir := t.TempDir()
	sha := strings.Repeat("ab", 32)
	p := writeManifest(t, dir, `{"manifestVersion":"1.0","fonts":[{"family":"X","faces":[{"weight":400,"file":"a.ttf","sha256":"`+sha+`","format":"truetype","collectionIndex":1}]}]}`)
	r = fontreg.New()
	if err := r.LoadManifestFile(p); err == nil || !strings.Contains(err.Error(), "schema") {
		t.Fatalf("collectionIndex 1 err = %v", err)
	}
}

func TestProblemCodes(t *testing.T) {
	dir := t.TempDir()
	sha := strings.Repeat("ab", 32)
	p := writeManifest(t, dir, `{"manifestVersion":"1.0","fonts":[{"family":"X","faces":[{"weight":400,"file":"missing.ttf","sha256":"`+sha+`","format":"truetype"}]}]}`)
	r := fontreg.New()
	if err := r.LoadManifestFile(p); err == nil {
		t.Fatal("expected no faces loaded")
	}
	if len(r.Problems) != 1 || r.Problems[0].Code != fontreg.ProblemMissingFile || r.Problems[0].Family != "X" || r.Problems[0].Weight != 400 {
		t.Fatalf("%+v", r.Problems)
	}
	if !strings.Contains(r.Problems[0].String(), "missing.ttf") {
		t.Fatalf("message = %s", r.Problems[0])
	}

	if err := os.WriteFile(filepath.Join(dir, "bad.ttf"), []byte("not a font"), 0o644); err != nil {
		t.Fatal(err)
	}
	p = writeManifest(t, dir, `{"manifestVersion":"1.0","fonts":[{"family":"Y","faces":[{"weight":700,"file":"bad.ttf","sha256":"`+sha+`","format":"truetype"}]}]}`)
	r = fontreg.New()
	if err := r.LoadManifestFile(p); err == nil {
		t.Fatal("expected parse failure")
	}
	if len(r.Problems) != 1 || r.Problems[0].Code != fontreg.ProblemParse || r.Problems[0].Family != "Y" || r.Problems[0].Weight != 700 {
		t.Fatalf("%+v", r.Problems)
	}
}

func TestFingerprintProblemKeepsTheFace(t *testing.T) {
	manifest := testutil.FontManifest(t)
	if manifest == "" {
		t.Skip("no fonts")
	}
	src, err := os.ReadFile(filepath.Join(filepath.Dir(manifest), "LabelKitHeiGB2312-Regular.otf"))
	if err != nil {
		t.Skip(err)
	}
	dir := t.TempDir()
	if err := os.WriteFile(filepath.Join(dir, "face.otf"), src, 0o644); err != nil {
		t.Fatal(err)
	}
	wrong := strings.Repeat("cd", 32)
	p := writeManifest(t, dir, `{"manifestVersion":"1.0","defaultFamily":"X","fonts":[{"family":"X","faces":[{"weight":400,"file":"face.otf","sha256":"`+wrong+`","format":"opentype"}]}]}`)
	r := fontreg.New()
	if err := r.LoadManifestFile(p); err != nil {
		t.Fatal(err)
	}
	if len(r.Problems) != 1 || r.Problems[0].Code != fontreg.ProblemFingerprint || r.Problems[0].Expected != wrong || r.Problems[0].Actual == "" {
		t.Fatalf("%+v", r.Problems)
	}
	if r.Family("X") == nil || len(r.Family("X").Faces) != 1 {
		t.Fatal("fingerprint mismatch must still register the face")
	}
	r.AddProblem(fontreg.Problem{Code: "manifest", Message: "second manifest failed"})
	if r.Problems[1].String() != "second manifest failed" {
		t.Fatalf("%+v", r.Problems[1])
	}
}
