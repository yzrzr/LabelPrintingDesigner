// Package testutil locates repository fixtures and fonts for tests.
package testutil

import (
	"os"
	"path/filepath"
	"sync"
	"testing"
	"time"

	"corp.internal/labelkit/fontreg"
)

// RepoRoot walks up from the working directory to the directory holding spec/.
func RepoRoot(t testing.TB) string {
	t.Helper()
	dir, _ := os.Getwd()
	for {
		if _, err := os.Stat(filepath.Join(dir, "spec", "schema")); err == nil {
			return dir
		}
		parent := filepath.Dir(dir)
		if parent == dir {
			t.Skip("repository root (spec/) not found")
		}
		dir = parent
	}
}

var (
	fontsOnce sync.Once
	fonts     *fontreg.Registry
	fontsErr  error
)

// Fonts loads fonts/manifest.json once.
func Fonts(t testing.TB) *fontreg.Registry {
	t.Helper()
	root := RepoRoot(t)
	fontsOnce.Do(func() {
		fonts = fontreg.New()
		fontsErr = fonts.LoadManifestFile(filepath.Join(root, "fonts", "manifest.json"))
	})
	if fontsErr != nil {
		t.Fatalf("load fonts: %v", fontsErr)
	}
	return fonts
}

// FixedNow is the $now used by fixtures.
var FixedNow = time.Date(2026, 10, 21, 10, 0, 0, 0, time.FixedZone("CST", 8*3600))

// Location is the time zone used by fixtures for dates without a zone.
var Location = time.FixedZone("CST", 8*3600)
