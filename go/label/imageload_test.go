package label

import (
	"context"
	"strings"
	"testing"
)

func TestRejectNonPublic(t *testing.T) {
	blocked := []string{
		"127.0.0.1:80",
		"10.1.2.3:443",
		"192.168.1.1:80",
		"172.16.0.1:80",
		"169.254.1.1:80",
		"0.0.0.0:80",
		"[::1]:80",
		"224.0.0.1:80",
		"[fe80::1]:80",
	}
	for _, addr := range blocked {
		if err := rejectNonPublic("tcp", addr, nil); err == nil {
			t.Errorf("%s was allowed", addr)
		}
	}
	if err := rejectNonPublic("tcp", "8.8.8.8:443", nil); err != nil {
		t.Fatal(err)
	}
	if err := rejectNonPublic("tcp", "1.1.1.1:443", nil); err != nil {
		t.Fatal(err)
	}
}

func TestHTTPImageLoaderRequiresHost(t *testing.T) {
	load := HTTPImageLoader(ImageFetchOptions{})
	_, err := load(context.Background(), "http://example.com/a.png")
	if err == nil || !strings.Contains(err.Error(), "not allowed") {
		t.Fatalf("err = %v", err)
	}
	load = HTTPImageLoader(ImageFetchOptions{AllowedHosts: []string{"cdn.example"}})
	_, err = load(context.Background(), "https://other.example/a.png")
	if err == nil {
		t.Fatal("unexpected host was allowed")
	}
}
