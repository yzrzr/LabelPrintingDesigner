package main

import (
	"context"
	"os"
	"path/filepath"
	"testing"
)

func TestImageLoaderStaysInTemplateDir(t *testing.T) {
	dir := t.TempDir()
	if err := os.WriteFile(filepath.Join(dir, "a.png"), []byte("png"), 0o644); err != nil {
		t.Fatal(err)
	}
	load := imageLoader(dir, nil, nil)
	if b, err := load(context.Background(), "a.png"); err != nil || string(b) != "png" {
		t.Fatalf("local file: %v %q", err, b)
	}
	for _, src := range []string{"/etc/passwd", "../secret", "file:///etc/passwd", "http://127.0.0.1/a.png", "https://example.com/a.png"} {
		if _, err := load(context.Background(), src); err == nil {
			t.Errorf("%s was allowed", src)
		}
	}
}
