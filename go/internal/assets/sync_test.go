package assets_test

import (
	"bytes"
	"io/fs"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/yzrzr/LabelPrintingDesigner/go/internal/testutil"
)

// TestAssetsInSync fails when the copies in go/ differ from spec/ and
// printers/ (skipped when go/ is used outside the repository).
func TestAssetsInSync(t *testing.T) {
	repo := testutil.RepoRoot(t)
	if repo == "" {
		t.Skip("not inside the LabelPrintingDesigner repository")
	}
	mod := testutil.ModuleRoot(t)
	pairs := map[string]string{
		filepath.Join(repo, "spec/schema/label-template-1.0.json"):   filepath.Join(mod, "internal/assets/schema/label-template-1.0.json"),
		filepath.Join(repo, "spec/schema/ir-1.0.json"):               filepath.Join(mod, "internal/assets/schema/ir-1.0.json"),
		filepath.Join(repo, "printers/profile.schema.json"):          filepath.Join(mod, "internal/assets/schema/printer-profile-1.0.json"),
		filepath.Join(repo, "spec/schema/template-catalog-1.0.json"): filepath.Join(mod, "internal/assets/schema/template-catalog-1.0.json"),
		filepath.Join(repo, "spec/schema/font-manifest-1.0.json"):    filepath.Join(mod, "internal/assets/schema/font-manifest-1.0.json"),
	}
	profiles, _ := filepath.Glob(filepath.Join(repo, "printers", "*.json"))
	for _, p := range profiles {
		if filepath.Base(p) != "profile.schema.json" {
			pairs[p] = filepath.Join(mod, "internal/assets/profiles", filepath.Base(p))
		}
	}
	src := filepath.Join(repo, "spec", "fixtures")
	dst := filepath.Join(mod, "testdata", "conformance")
	seen := map[string]bool{}
	_ = filepath.WalkDir(src, func(p string, d fs.DirEntry, err error) error {
		if err == nil && !d.IsDir() {
			rel, _ := filepath.Rel(src, p)
			pairs[p] = filepath.Join(dst, rel)
			seen[rel] = true
		}
		return nil
	})
	_ = filepath.WalkDir(dst, func(p string, d fs.DirEntry, err error) error {
		if err == nil && !d.IsDir() {
			if rel, _ := filepath.Rel(dst, p); !seen[rel] {
				t.Errorf("go/testdata/conformance/%s has no source in spec/fixtures", rel)
			}
		}
		return nil
	})
	for a, b := range pairs {
		x, errA := os.ReadFile(a)
		y, errB := os.ReadFile(b)
		if errA != nil || errB != nil || !bytes.Equal(x, y) {
			t.Errorf("%s is out of sync with %s (run scripts/sync-go-assets)",
				strings.TrimPrefix(b, mod+"/"), strings.TrimPrefix(a, repo+"/"))
		}
	}
}
