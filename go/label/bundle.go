package label

import (
	"archive/zip"
	"bytes"
	"errors"
	"fmt"
	"io"
	"os"
	"path"
	"sort"
	"strings"
)

// Test bundles (spec/docs/test-bundle.md) are zip files exported by the
// designer: template.json, optional data.json, README.txt and preview/*.png,
// plus any files referenced by relative image paths.

// Bundle limits guard against oversized or malicious archives.
const (
	MaxBundleEntries = 1000
	MaxBundleBytes   = 64 << 20 // total uncompressed size
)

// Bundle is a loaded test bundle.
type Bundle struct {
	Template *Template
	// Data is the decoded data.json, or nil when the bundle has none.
	Data any
	// Previews are the preview/*.png entry names, sorted.
	Previews []string
	files    map[string][]byte
}

// IsBundle reports whether b starts with a zip local file header.
func IsBundle(b []byte) bool { return bytes.HasPrefix(b, []byte("PK\x03\x04")) }

// LoadBundleFile reads a test bundle from disk.
func LoadBundleFile(name string) (*Bundle, error) {
	b, err := os.ReadFile(name)
	if err != nil {
		return nil, err
	}
	return LoadBundle(b)
}

// LoadBundle parses a test bundle held in memory.
func LoadBundle(b []byte) (*Bundle, error) {
	zr, err := zip.NewReader(bytes.NewReader(b), int64(len(b)))
	if err != nil {
		return nil, fmt.Errorf("bundle: %w", err)
	}
	if len(zr.File) > MaxBundleEntries {
		return nil, fmt.Errorf("bundle: %d entries (limit %d)", len(zr.File), MaxBundleEntries)
	}
	bd := &Bundle{files: map[string][]byte{}}
	var total int64
	for _, f := range zr.File {
		if f.FileInfo().IsDir() {
			continue
		}
		name, err := cleanEntry(f.Name)
		if err != nil {
			return nil, err
		}
		rc, err := f.Open()
		if err != nil {
			return nil, fmt.Errorf("bundle: %s: %w", f.Name, err)
		}
		data, err := io.ReadAll(io.LimitReader(rc, MaxBundleBytes-total+1))
		rc.Close()
		if err != nil {
			return nil, fmt.Errorf("bundle: %s: %w", f.Name, err)
		}
		if declared := f.UncompressedSize64; uint64(len(data)) > declared {
			return nil, fmt.Errorf("bundle: %s declares %d uncompressed bytes, read %d", f.Name, declared, len(data))
		}
		if total += int64(len(data)); total > MaxBundleBytes {
			return nil, fmt.Errorf("bundle: uncompressed size exceeds %d bytes", MaxBundleBytes)
		}
		if _, exists := bd.files[name]; exists {
			return nil, fmt.Errorf("bundle: duplicate entry %q", name)
		}
		bd.files[name] = data
		if strings.HasPrefix(name, "preview/") && strings.HasSuffix(strings.ToLower(name), ".png") {
			bd.Previews = append(bd.Previews, name)
		}
	}
	sort.Strings(bd.Previews)
	if len(bd.Previews) > 20 {
		return nil, fmt.Errorf("bundle: %d preview images (limit 20)", len(bd.Previews))
	}
	tb, ok := bd.files["template.json"]
	if !ok {
		return nil, errors.New("bundle: template.json is missing")
	}
	if bd.Template, err = LoadTemplate(trimBOM(tb)); err != nil {
		return nil, fmt.Errorf("bundle: template.json: %w", err)
	}
	if db, ok := bd.files["data.json"]; ok {
		if bd.Data, err = DecodeData(trimBOM(db)); err != nil {
			return nil, fmt.Errorf("bundle: data.json: %w", err)
		}
	}
	return bd, nil
}

// File returns the content of an entry; name is relative to the bundle root
// ("./" and "\" are accepted).
func (b *Bundle) File(name string) ([]byte, bool) {
	n, err := cleanEntry(name)
	if err != nil {
		return nil, false
	}
	d, ok := b.files[n]
	return d, ok
}

// Files lists entry names, sorted.
func (b *Bundle) Files() []string {
	out := make([]string, 0, len(b.files))
	for n := range b.files {
		out = append(out, n)
	}
	sort.Strings(out)
	return out
}

func cleanEntry(name string) (string, error) {
	n := strings.ReplaceAll(name, "\\", "/")
	if n == "" || strings.HasPrefix(n, "/") || strings.Contains(n, ":") {
		return "", fmt.Errorf("bundle: invalid entry name %q", name)
	}
	for _, p := range strings.Split(n, "/") {
		if p == ".." {
			return "", fmt.Errorf("bundle: invalid entry name %q", name)
		}
	}
	n = path.Clean(n)
	if n == "." || n == ".." || strings.HasPrefix(n, "../") || strings.HasPrefix(n, "/") {
		return "", fmt.Errorf("bundle: invalid entry name %q", name)
	}
	return n, nil
}

func trimBOM(b []byte) []byte { return bytes.TrimPrefix(b, []byte("\xef\xbb\xbf")) }
