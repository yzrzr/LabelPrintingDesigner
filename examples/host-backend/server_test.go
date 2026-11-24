package main

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/base64"
	"encoding/binary"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/yzrzr/LabelPrintingDesigner/go/label"
	"github.com/yzrzr/LabelPrintingDesigner/go/printer"
	"github.com/yzrzr/LabelPrintingDesigner/go/profile"
)

type fakeTransport struct{ sent [][]byte }

func (f *fakeTransport) Name() string                                        { return "fake" }
func (f *fakeTransport) Available() error                                    { return nil }
func (f *fakeTransport) NeedsEncoder() bool                                  { return true }
func (f *fakeTransport) List(context.Context) ([]printer.PrinterInfo, error) { return nil, nil }
func (f *fakeTransport) Send(_ context.Context, _, _ string, p printer.Payload) (string, error) {
	f.sent = append(f.sent, p.Data)
	return "job-1", nil
}

func newTestServer(t *testing.T, fontPaths ...string) (*httptest.Server, *fakeTransport) {
	t.Helper()
	return newTestServerCfg(t, Config{}, fontPaths...)
}

func newTestServerCfg(t *testing.T, cfg Config, fontPaths ...string) (*httptest.Server, *fakeTransport) {
	t.Helper()
	if cfg.Fonts == nil {
		if len(fontPaths) == 0 {
			fontPaths = []string{"../../fonts", "fonts"}
		}
		fonts, sets, err := LoadFonts(fontPaths)
		if err != nil {
			t.Fatal(err)
		}
		cfg.Fonts = fonts
		cfg.FontSets = sets
	}
	prof, err := profile.Builtin("4barcode-3b-t362u")
	if err != nil {
		t.Fatal(err)
	}
	enc, err := printer.DefaultRegistry.Encoder(prof.Language)
	if err != nil {
		t.Fatal(err)
	}
	reg := printer.NewRegistry()
	reg.RegisterEncoder(prof.Language, enc)
	ft := &fakeTransport{}
	reg.RegisterTransport(ft)
	cfg.DataDir = t.TempDir()
	cfg.Profile = prof
	cfg.ProfileRef = prof.ID
	cfg.Transport = "fake"
	cfg.Registry = reg
	if cfg.Token == "" {
		cfg.Token = testToken
	}
	s, err := NewServer(cfg)
	if err != nil {
		t.Fatal(err)
	}
	ts := httptest.NewServer(s)
	t.Cleanup(ts.Close)
	if u, err := url.Parse(ts.URL); err == nil {
		s.cfg.AllowedHosts = []string{u.Host}
	}
	return ts, ft
}

const testToken = "test-token"

func do(t *testing.T, method, rawURL string, body []byte, out any) int {
	t.Helper()
	req, _ := http.NewRequest(method, rawURL, bytes.NewReader(body))
	req.Header.Set("Authorization", "Bearer "+testToken)
	if body != nil && (method == http.MethodPost || method == http.MethodPut) {
		req.Header.Set("Content-Type", "application/json")
	}
	res, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer res.Body.Close()
	b, _ := io.ReadAll(res.Body)
	if out != nil && len(b) > 0 {
		if err := json.Unmarshal(b, out); err != nil {
			t.Fatalf("%s %s: %v: %s", method, rawURL, err, b)
		}
	}
	return res.StatusCode
}

func authGet(t *testing.T, rawURL string) (*http.Response, error) {
	t.Helper()
	req, err := http.NewRequest(http.MethodGet, rawURL, nil)
	if err != nil {
		return nil, err
	}
	req.Header.Set("Authorization", "Bearer "+testToken)
	return http.DefaultClient.Do(req)
}

func TestCatalogTemplatesLoadAndRender(t *testing.T) {
	ts, _ := newTestServer(t)
	var cats []struct {
		LibraryID string `json:"libraryId"`
		Templates []struct {
			ID          string `json:"id"`
			TemplateURL string `json:"templateUrl"`
		} `json:"templates"`
	}
	if code := do(t, "GET", ts.URL+"/api/catalog", nil, &cats); code != 200 || len(cats) != 1 || len(cats[0].Templates) != 3 {
		t.Fatalf("catalog: %d %+v", code, cats)
	}
	for _, e := range cats[0].Templates {
		res, err := authGet(t, ts.URL+e.TemplateURL)
		if err != nil || res.StatusCode != 200 {
			t.Fatalf("%s: %v %v", e.TemplateURL, err, res.Status)
		}
		b, _ := io.ReadAll(res.Body)
		res.Body.Close()
		tpl, err := label.LoadTemplate(b)
		if err != nil {
			t.Fatalf("%s: %v", e.ID, err)
		}
		var raw map[string]any
		json.Unmarshal(b, &raw)
		origin := raw["meta"].(map[string]any)["origin"].(map[string]any)
		if origin["libraryId"] != cats[0].LibraryID || origin["templateId"] != e.ID {
			t.Errorf("%s: origin %v", e.ID, origin)
		}
		var out printResponse
		body, _ := json.Marshal(map[string]any{"template": json.RawMessage(b)})
		if code := do(t, "POST", ts.URL+"/api/print", body, &out); code != 200 {
			t.Fatalf("%s: print %d", e.ID, code)
		}
		for _, w := range out.Warnings {
			if w.Code != "printer" {
				t.Errorf("%s (%s): unexpected warning %+v", e.ID, tpl.Meta.Name, w)
			}
		}
	}
	tsBad, _ := newTestServerCfg(t, Config{Catalog: []byte(`{"name":"broken"}`)})
	var e map[string]string
	if code := do(t, "GET", tsBad.URL+"/api/catalog", nil, &e); code != 422 || e["error"] == "" {
		t.Errorf("invalid catalog: %d %v", code, e)
	}
	if code := do(t, "GET", ts.URL+"/api/library/records.json", nil, nil); code != 404 {
		t.Errorf("records.json via library: %d", code)
	}
	if code := do(t, "GET", ts.URL+"/api/library/..%2Fmain.go", nil, nil); code != 404 {
		t.Errorf("path traversal: %d", code)
	}
}

func fixture(t *testing.T, id string) []byte {
	t.Helper()
	b, err := os.ReadFile("../../spec/fixtures/product-60x40/template.json")
	if err != nil {
		t.Fatal(err)
	}
	var m map[string]any
	json.Unmarshal(b, &m)
	m["meta"].(map[string]any)["id"] = id
	m["meta"].(map[string]any)["updatedAt"] = "2026-10-21T08:00:00Z"
	out, _ := json.Marshal(m)
	return out
}

func TestTemplateCRUD(t *testing.T) {
	ts, _ := newTestServer(t)
	var list []templateInfo
	if do(t, "GET", ts.URL+"/api/templates", nil, &list); len(list) != 0 {
		t.Fatalf("empty list: %+v", list)
	}
	var info templateInfo
	if code := do(t, "PUT", ts.URL+"/api/templates/tpl_a", fixture(t, "tpl_a"), &info); code != 200 {
		t.Fatalf("put: %d", code)
	}
	if info.ID != "tpl_a" || info.Name != "商品价签 60×40" || info.Size == nil || info.Size.Width != 60 || !strings.Contains(string(info.Origin), `"builtin"`) {
		t.Errorf("info: %+v", info)
	}
	do(t, "GET", ts.URL+"/api/templates", nil, &list)
	if len(list) != 1 || list[0].ID != "tpl_a" || list[0].UpdatedAt != "2026-10-21T08:00:00Z" {
		t.Fatalf("list: %+v", list)
	}
	var got map[string]any
	if code := do(t, "GET", ts.URL+"/api/templates/tpl_a", nil, &got); code != 200 || got["meta"].(map[string]any)["id"] != "tpl_a" {
		t.Fatalf("get: %d", code)
	}
	var e map[string]string
	if code := do(t, "PUT", ts.URL+"/api/templates/tpl_b", fixture(t, "tpl_a"), &e); code != 400 {
		t.Errorf("id mismatch: %d %v", code, e)
	}
	if code := do(t, "PUT", ts.URL+"/api/templates/tpl_c", []byte(`{"schemaVersion":"1.0","meta":{"id":"tpl_c"}}`), &e); code != 422 || e["error"] == "" {
		t.Errorf("invalid template: %d %v", code, e)
	}
	if code := do(t, "PUT", ts.URL+"/api/templates/..", fixture(t, ".."), nil); code != 400 && code != 404 && code != 301 {
		t.Errorf("bad id: %d", code)
	}
	if code := do(t, "GET", ts.URL+"/api/templates/missing", nil, nil); code != 404 {
		t.Errorf("missing: %d", code)
	}
	if code := do(t, "DELETE", ts.URL+"/api/templates/tpl_a", nil, nil); code != 204 {
		t.Errorf("delete: %d", code)
	}
	if do(t, "GET", ts.URL+"/api/templates", nil, &list); len(list) != 0 {
		t.Errorf("after delete: %+v", list)
	}
}

func TestPrintSavedTemplate(t *testing.T) {
	ts, ft := newTestServerCfg(t, Config{Printers: []string{"Label-1"}})
	b, _ := libraryFS.ReadFile("library/location-60x40.json")
	if code := do(t, "PUT", ts.URL+"/api/templates/wms_location_60x40", b, nil); code != 200 {
		t.Fatalf("put: %d", code)
	}
	var out printResponse
	if code := do(t, "POST", ts.URL+"/api/print", []byte(`{"templateId":"wms_location_60x40"}`), &out); code != 200 {
		t.Fatalf("print: %d", code)
	}
	if out.Labels != 3 || len(out.Pages) != 3 || out.WidthDots != 480 || out.Sent != nil {
		t.Fatalf("print result: labels %d pages %d width %d", out.Labels, len(out.Pages), out.WidthDots)
	}
	tspl, _ := base64.StdEncoding.DecodeString(out.TSPL)
	if !bytes.Contains(tspl, []byte("SIZE 60")) || bytes.Count(tspl, []byte("PRINT ")) != 3 {
		t.Errorf("tspl: %q", tspl[:min(len(tspl), 200)])
	}
	if len(ft.sent) != 0 {
		t.Fatal("dry run sent a job")
	}

	if code := do(t, "POST", ts.URL+"/api/print", []byte(`{"templateId":"wms_location_60x40","data":{"location":{"code":"B-01","zone":"x"}},"send":true,"printer":"Label-1"}`), &out); code != 200 {
		t.Fatalf("send: %d", code)
	}
	if out.Labels != 1 || out.Sent == nil || out.Sent.JobID != "job-1" || out.Sent.Via != "sdk" || out.Sent.Printer != "Label-1" || len(ft.sent) != 1 {
		t.Fatalf("send result: %+v %+v", out, out.Sent)
	}
}

func TestPrintTooWideWarns(t *testing.T) {
	ts, _ := newTestServer(t)
	b, _ := libraryFS.ReadFile("library/pallet-100x70.json")
	body, _ := json.Marshal(map[string]any{"template": json.RawMessage(b), "data": map[string]any{"pallet": map[string]any{"no": "P1", "qty": 1}, "sku": map[string]any{"name": "n", "code": "c"}}})
	var out printResponse
	if code := do(t, "POST", ts.URL+"/api/print", body, &out); code != 200 {
		t.Fatalf("print: %d", code)
	}
	found := false
	for _, w := range out.Warnings {
		found = found || (w.Code == "printer" && strings.Contains(w.Message, "dots wide"))
	}
	if !found {
		t.Errorf("no print-width warning: %+v", out.Warnings)
	}
}

func TestMissingVariablesWarns(t *testing.T) {
	ts, _ := newTestServer(t)
	b, _ := libraryFS.ReadFile("library/location-60x40.json")
	body, _ := json.Marshal(map[string]any{
		"template": json.RawMessage(b),
		"data":     map[string]any{"location": map[string]any{"code": "A-1"}},
	})
	var out printResponse
	if code := do(t, "POST", ts.URL+"/api/print", body, &out); code != 200 {
		t.Fatalf("print: %d", code)
	}
	var msg string
	for _, w := range out.Warnings {
		if w.Code == "missing-variables" {
			msg = w.Message
		}
	}
	if !strings.Contains(msg, "location.zone") || strings.Contains(msg, "location.code") {
		t.Errorf("missing-variables: %q warnings %+v", msg, out.Warnings)
	}
	if out.Labels != 1 || len(out.Pages) != 1 {
		t.Errorf("print still has to succeed: labels %d pages %d", out.Labels, len(out.Pages))
	}
}

func TestFontsAndHealth(t *testing.T) {
	ts, _ := newTestServer(t)
	var h map[string]any
	if code := do(t, "GET", ts.URL+"/api/health", nil, &h); code != 200 || h["ok"] != true || len(h["fontProblems"].([]any)) != 0 {
		t.Fatalf("health: %d %v", code, h)
	}
	var m fontManifest
	if code := do(t, "GET", ts.URL+"/api/fonts/manifest.json", nil, &m); code != 200 || m.DefaultFamily != "SourceHanSansSC" || len(m.Fonts) != 2 {
		t.Fatalf("manifest: %d %+v", code, m)
	}
	for _, d := range m.Fonts {
		for _, f := range d.Faces {
			res, err := authGet(t, ts.URL+f.URL)
			if err != nil {
				t.Fatal(err)
			}
			b, _ := io.ReadAll(res.Body)
			res.Body.Close()
			if res.StatusCode != 200 || fmt.Sprintf("%x", sha256.Sum256(b)) != f.SHA256 || !strings.Contains(f.URL, "/"+f.SHA256+"/") {
				t.Errorf("%s: %d, sha mismatch", f.URL, res.StatusCode)
			}
			if cc := res.Header.Get("Cache-Control"); !strings.Contains(cc, "immutable") {
				t.Errorf("%s: Cache-Control %q", f.URL, cc)
			}
		}
	}
	for _, bad := range []string{"/api/fonts/0/manifest.json", "/api/fonts/1/OFL-JetBrainsMono.txt", "/api/fonts/9/x.ttf", "/api/fonts/0/..%2Fmanifest.json", "/api/fonts/0/" + strings.Repeat("ab", 32) + "/nope.ttf"} {
		if code := do(t, "GET", ts.URL+bad, nil, nil); code != 404 {
			t.Errorf("%s: %d", bad, code)
		}
	}
}

// M7 acceptance: with the host font file removed on the Go side, printing falls back to the
// default font and reports it.
func TestMissingHostFontFallsBackWithWarning(t *testing.T) {
	dir := t.TempDir()
	b, _ := os.ReadFile("fonts/manifest.json")
	os.WriteFile(dir+"/manifest.json", b, 0o644)
	ts, _ := newTestServer(t, "../../fonts", dir)
	var h map[string]any
	do(t, "GET", ts.URL+"/api/health", nil, &h)
	if len(h["fontProblems"].([]any)) == 0 {
		t.Fatalf("no font problems reported: %v", h)
	}
	tpl, _ := libraryFS.ReadFile("library/location-60x40.json")
	body, _ := json.Marshal(map[string]any{"template": json.RawMessage(tpl)})
	var out printResponse
	if code := do(t, "POST", ts.URL+"/api/print", body, &out); code != 200 {
		t.Fatalf("print: %d", code)
	}
	var codes []string
	for _, w := range out.Warnings {
		codes = append(codes, w.Code+"@"+w.ElementID)
	}
	t.Logf("warnings: %v", codes)
	joined := strings.Join(codes, " ")
	if !strings.Contains(joined, "missing-file@") || !strings.Contains(joined, "font-fallback@code") {
		t.Errorf("warnings: %v", codes)
	}
	if out.Labels != 3 || len(out.Pages) != 3 {
		t.Errorf("print still has to succeed: %+v", out.Labels)
	}
}

func TestAuthHostAndContentType(t *testing.T) {
	ts, ft := newTestServerCfg(t, Config{Printers: []string{"Label-1"}})

	req, _ := http.NewRequest(http.MethodGet, ts.URL+"/api/health", nil)
	res, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	b, _ := io.ReadAll(res.Body)
	res.Body.Close()
	var open map[string]any
	json.Unmarshal(b, &open)
	if res.StatusCode != 200 || open["ok"] != true || open["profile"] != nil || open["fontProblems"] != nil || open["send"] != nil {
		t.Fatalf("open health: %d %s", res.StatusCode, b)
	}

	req, _ = http.NewRequest(http.MethodGet, ts.URL+"/api/templates", nil)
	res, err = http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	res.Body.Close()
	if res.StatusCode != http.StatusUnauthorized {
		t.Fatalf("missing token: %d", res.StatusCode)
	}

	req, _ = http.NewRequest(http.MethodPost, ts.URL+"/api/print", strings.NewReader(`{"send":true,"printer":"Label-1"}`))
	req.Header.Set("Authorization", "Bearer "+testToken)
	req.Header.Set("Content-Type", "text/plain")
	res, err = http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	res.Body.Close()
	if res.StatusCode != http.StatusUnsupportedMediaType {
		t.Fatalf("text/plain: %d", res.StatusCode)
	}
	if len(ft.sent) != 0 {
		t.Fatal("text/plain sent a job")
	}

	req, _ = http.NewRequest(http.MethodGet, ts.URL+"/api/templates", nil)
	req.Header.Set("Authorization", "Bearer "+testToken)
	req.Host = "evil.example"
	res, err = http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	res.Body.Close()
	if res.StatusCode != http.StatusForbidden {
		t.Fatalf("bad host: %d", res.StatusCode)
	}

	req, _ = http.NewRequest(http.MethodGet, ts.URL+"/api/templates", nil)
	req.Header.Set("Authorization", "Bearer "+testToken)
	req.Header.Set("Origin", "http://evil.example")
	res, err = http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	res.Body.Close()
	if res.StatusCode != http.StatusForbidden {
		t.Fatalf("bad origin: %d", res.StatusCode)
	}

	var e map[string]string
	raw, _ := libraryFS.ReadFile("library/location-60x40.json")
	body, _ := json.Marshal(map[string]any{"template": json.RawMessage(raw), "send": true, "printer": "Other"})
	if code := do(t, http.MethodPost, ts.URL+"/api/print", body, &e); code != http.StatusForbidden {
		t.Fatalf("unknown printer: %d %v", code, e)
	}
	if len(ft.sent) != 0 {
		t.Fatal("unknown printer sent a job")
	}
}

func TestReservedAndCaseFoldedTemplateID(t *testing.T) {
	ts, _ := newTestServer(t)
	for _, id := range []string{"CON", "nul", "COM1", "lpt9"} {
		if code := do(t, http.MethodPut, ts.URL+"/api/templates/"+id, fixture(t, id), nil); code != http.StatusBadRequest {
			t.Errorf("%s: %d", id, code)
		}
	}
	var info templateInfo
	if code := do(t, http.MethodPut, ts.URL+"/api/templates/FooBar", fixture(t, "FooBar"), &info); code != 200 || info.ID != "foobar" {
		t.Fatalf("case fold put: %d %+v", code, info)
	}
	var got map[string]any
	if code := do(t, http.MethodGet, ts.URL+"/api/templates/foobar", nil, &got); code != 200 || got["meta"].(map[string]any)["id"] != "foobar" {
		t.Fatalf("stored id: %d %v", code, got["meta"])
	}
}

func TestVariableFontIsNotPublished(t *testing.T) {
	dir := t.TempDir()
	b, err := os.ReadFile("fonts/JetBrainsMono-Regular.ttf")
	if err != nil {
		t.Fatal(err)
	}
	binary.BigEndian.PutUint32(b[12:16], 0x66766172)
	if err := os.WriteFile(filepath.Join(dir, "var.ttf"), b, 0o644); err != nil {
		t.Fatal(err)
	}
	manifest := []byte(`{"manifestVersion":"1.0","defaultFamily":"VarFont","fonts":[{"family":"VarFont","faces":[{"weight":400,"style":"normal","file":"var.ttf","format":"truetype","sha256":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"}]}]}`)
	if err := os.WriteFile(filepath.Join(dir, "manifest.json"), manifest, 0o644); err != nil {
		t.Fatal(err)
	}
	ts, _ := newTestServer(t, "../../fonts", dir)
	var h struct {
		FontProblems []struct{ Message string } `json:"fontProblems"`
	}
	if code := do(t, http.MethodGet, ts.URL+"/api/health", nil, &h); code != 200 {
		t.Fatal(code)
	}
	joined := ""
	for _, p := range h.FontProblems {
		joined += p.Message + "\n"
	}
	if !strings.Contains(joined, "可变字体") {
		t.Fatalf("problems: %s", joined)
	}
	var m fontManifest
	if code := do(t, http.MethodGet, ts.URL+"/api/fonts/manifest.json", nil, &m); code != 200 {
		t.Fatal(code)
	}
	if m.DefaultFamily != "VarFont" {
		t.Fatalf("default family: %s", m.DefaultFamily)
	}
	for _, f := range m.Fonts {
		if f.Family == "VarFont" {
			t.Fatal("variable font was published")
		}
	}
}
