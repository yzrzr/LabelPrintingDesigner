// Package testutil locates module test data, the optional enclosing
// repository (spec/, fonts/, printers/) and fonts for tests.
package testutil

import (
	"os"
	"path/filepath"
	"sync"
	"testing"
	"time"

	"github.com/yzrzr/LabelPrintingDesigner/go/fontreg"
)

// ModuleRoot walks up from the working directory to the directory holding go.mod.
func ModuleRoot(t testing.TB) string {
	t.Helper()
	dir, _ := os.Getwd()
	for {
		if _, err := os.Stat(filepath.Join(dir, "go.mod")); err == nil {
			return dir
		}
		parent := filepath.Dir(dir)
		if parent == dir {
			t.Fatal("go.mod not found")
		}
		dir = parent
	}
}

// RepoRoot returns the repository root (parent of the module holding spec/),
// or "" when the module has been copied out of the repository.
func RepoRoot(t testing.TB) string {
	t.Helper()
	root := filepath.Dir(ModuleRoot(t))
	if _, err := os.Stat(filepath.Join(root, "spec", "schema")); err != nil {
		return ""
	}
	return root
}

var (
	fontsOnce sync.Once
	fonts     *fontreg.Registry
	fontsErr  error
	fontsPath string
)

// FontManifest returns the font manifest used by tests: $LABELKIT_FONTS
// (manifest file or directory), testdata/fonts, or the repository fonts/.
func FontManifest(t testing.TB) string {
	t.Helper()
	var candidates []string
	if env := os.Getenv("LABELKIT_FONTS"); env != "" {
		if st, err := os.Stat(env); err == nil && st.IsDir() {
			env = filepath.Join(env, "manifest.json")
		}
		candidates = append(candidates, env)
	}
	candidates = append(candidates, filepath.Join(ModuleRoot(t), "testdata", "fonts", "manifest.json"))
	if r := RepoRoot(t); r != "" {
		candidates = append(candidates, filepath.Join(r, "fonts", "manifest.json"))
	}
	for _, c := range candidates {
		if _, err := os.Stat(c); err == nil {
			return c
		}
	}
	return ""
}

// Fonts loads the test font manifest once, skipping the test when none exists.
func Fonts(t testing.TB) *fontreg.Registry {
	t.Helper()
	fontsOnce.Do(func() {
		fontsPath = FontManifest(t)
		if fontsPath == "" {
			return
		}
		fonts = fontreg.New()
		fontsErr = fonts.LoadManifestFile(fontsPath)
	})
	if fontsPath == "" {
		t.Skip("no fonts: set LABELKIT_FONTS to the repository fonts/ directory")
	}
	if fontsErr != nil {
		t.Fatalf("load fonts %s: %v", fontsPath, fontsErr)
	}
	return fonts
}

// FixedNow is the $now used by fixtures.
var FixedNow = time.Date(2026, 10, 21, 10, 0, 0, 0, time.FixedZone("CST", 8*3600))

// Location is the time zone used by fixtures for dates without a zone.
var Location = time.FixedZone("CST", 8*3600)
