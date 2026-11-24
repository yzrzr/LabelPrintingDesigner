package main

import (
	"bytes"
	"crypto/sha256"
	"encoding/json"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestDefaultFontPaths(t *testing.T) {
	root := t.TempDir()
	app := filepath.Join(root, "app")
	if err := os.MkdirAll(filepath.Join(root, "fonts"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll(filepath.Join(app, "fonts"), 0o755); err != nil {
		t.Fatal(err)
	}
	repo := filepath.Join(root, "fonts", "manifest.json")
	local := filepath.Join(app, "fonts", "manifest.json")
	if err := os.WriteFile(repo, []byte("{}"), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(local, []byte("{}"), 0o644); err != nil {
		t.Fatal(err)
	}
	envDir := t.TempDir()
	if err := os.WriteFile(filepath.Join(envDir, "manifest.json"), []byte("{}"), 0o644); err != nil {
		t.Fatal(err)
	}
	got, err := defaultFontPaths(app, t.TempDir(), envDir)
	if err != nil {
		t.Fatal(err)
	}
	if len(got) != 2 || got[0] != repo || got[1] != local {
		t.Fatalf("repo+local, env ignored: %q", got)
	}

	wd := t.TempDir()
	got, err = defaultFontPaths(wd, "", envDir)
	if err != nil || len(got) != 1 || got[0] != filepath.Join(envDir, "manifest.json") {
		t.Fatalf("env dir: %v %q", err, got)
	}
	exe := t.TempDir()
	exeManifest := filepath.Join(exe, "fonts", "manifest.json")
	if err := os.MkdirAll(filepath.Dir(exeManifest), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(exeManifest, []byte("{}"), 0o644); err != nil {
		t.Fatal(err)
	}
	got, err = defaultFontPaths(wd, exe, filepath.Join(t.TempDir(), "missing"))
	if err != nil || len(got) != 1 || got[0] != exeManifest {
		t.Fatalf("exe: %v %q", err, got)
	}
	got, err = defaultFontPaths(wd, t.TempDir(), "")
	if err != nil || got != nil {
		t.Fatalf("nothing: %v %q", err, got)
	}
}

func TestRepositoryFontsWinOverSystemFonts(t *testing.T) {
	wd, err := os.Getwd()
	if err != nil {
		t.Fatal(err)
	}
	repo, err := filepath.Abs(filepath.Join(wd, "..", "..", "fonts", "manifest.json"))
	if err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(repo); err != nil {
		t.Skip("repository fonts/ not present")
	}
	sys := t.TempDir()
	if err := os.WriteFile(filepath.Join(sys, "simhei.ttf"), readJetBrains(t, "JetBrainsMono-Regular.ttf"), 0o644); err != nil {
		t.Fatal(err)
	}
	reg, _, desc, notice, err := openDefaultFonts(wd, "", "ignored-because-repo-fonts-exist", []string{sys})
	if err != nil {
		t.Fatal(err)
	}
	if notice != "" || reg.DefaultFamily() != "SourceHanSansSC" || reg.Family("SimHei") != nil || !strings.Contains(desc, repo) {
		t.Fatalf("desc %s notice %q family %s simhei %v", desc, notice, reg.DefaultFamily(), reg.Family("SimHei") != nil)
	}
}

func TestConfiguredFontsDoNotFallBackWhenSpecified(t *testing.T) {
	data := readJetBrains(t, "JetBrainsMono-Regular.ttf")
	sys := t.TempDir()
	if err := os.WriteFile(filepath.Join(sys, "simhei.ttf"), data, 0o644); err != nil {
		t.Fatal(err)
	}
	_, _, _, notice, err := loadConfiguredFonts([]string{filepath.Join(t.TempDir(), "missing.json")}, t.TempDir(), "", "", []string{sys})
	if err == nil || notice != "" {
		t.Fatalf("missing -fonts must fail without a system notice: %v %q", err, notice)
	}

	dir := t.TempDir()
	writeFamilyFont(t, dir, "HostFace", "Host.ttf", data)
	reg, _, _, notice, err := loadConfiguredFonts([]string{dir}, t.TempDir(), "", "", []string{sys})
	if err != nil {
		t.Fatal(err)
	}
	if notice != "" || reg.DefaultFamily() != "HostFace" || reg.Family("SimHei") != nil {
		t.Fatalf("specified fonts changed: notice %q family %s simhei %v", notice, reg.DefaultFamily(), reg.Family("SimHei"))
	}
}

func TestBrokenManifestDoesNotUseSystemFonts(t *testing.T) {
	wd := t.TempDir()
	if err := os.MkdirAll(filepath.Join(wd, "fonts"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(wd, "fonts", "manifest.json"), []byte("{"), 0o644); err != nil {
		t.Fatal(err)
	}
	sys := t.TempDir()
	if err := os.WriteFile(filepath.Join(sys, "simhei.ttf"), readJetBrains(t, "JetBrainsMono-Regular.ttf"), 0o644); err != nil {
		t.Fatal(err)
	}
	_, _, _, notice, err := openDefaultFonts(wd, "", "", []string{sys})
	if err == nil || notice != "" {
		t.Fatalf("broken manifest fell through: %v %q", err, notice)
	}
}

func TestSystemFontsAreServedAndPrintedFromTheSameFile(t *testing.T) {
	regular := readJetBrains(t, "JetBrainsMono-Regular.ttf")
	bold := readJetBrains(t, "JetBrainsMono-Bold.ttf")
	root := t.TempDir()
	nested := filepath.Join(root, "nested")
	if err := os.MkdirAll(nested, 0o755); err != nil {
		t.Fatal(err)
	}
	simhei := filepath.Join(nested, "simhei.ttf")
	arial := filepath.Join(root, "Arial Bold.ttf")
	if err := os.WriteFile(simhei, regular, 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(arial, bold, 0o644); err != nil {
		t.Fatal(err)
	}

	reg, sets, notice, err := loadSystemFonts([]string{root})
	if err != nil {
		t.Fatal(err)
	}
	if reg.DefaultFamily() != "SimHei" || !strings.Contains(notice, "使用系统字体 ") || !strings.Contains(notice, simhei) || !strings.Contains(notice, arial) {
		t.Fatalf("notice %q family %s", notice, reg.DefaultFamily())
	}
	ts, ft := newTestServerCfg(t, Config{Fonts: reg, FontSets: sets})

	var m fontManifest
	if code := do(t, "GET", ts.URL+"/api/fonts/manifest.json", nil, &m); code != 200 {
		t.Fatalf("manifest status %d", code)
	}
	if m.DefaultFamily != "SimHei" || m.ManifestVersion != "1.0" {
		t.Fatalf("%+v", m)
	}
	var simFace, arialFace *fontFace
	for i := range m.Fonts {
		d := &m.Fonts[i]
		if !strings.Contains(d.License, "系统字体") {
			t.Errorf("%s license %q", d.Family, d.License)
		}
		for j := range d.Faces {
			f := &d.Faces[j]
			switch d.Family {
			case "SimHei":
				simFace = f
			case "Arial":
				arialFace = f
			}
		}
	}
	if simFace == nil || simFace.Format != "truetype" || simFace.File != "simhei.ttf" {
		t.Fatalf("simhei face: %+v", simFace)
	}
	if arialFace == nil || arialFace.Weight != 700 || !strings.Contains(arialFace.URL, "Arial%20Bold.ttf") {
		t.Fatalf("arial face: %+v", arialFace)
	}
	res, err := authGet(t, ts.URL+simFace.URL)
	if err != nil {
		t.Fatal(err)
	}
	body := readBody(t, res)
	if res.StatusCode != 200 || sha256Hex(body) != simFace.SHA256 || sha256Hex(regular) != simFace.SHA256 || !bytes.Equal(body, regular) {
		t.Fatalf("served %d sha %s", res.StatusCode, sha256Hex(body))
	}
	if ct := res.Header.Get("Content-Type"); ct != "font/ttf" {
		t.Fatalf("content-type %s", ct)
	}
	if code := do(t, "GET", ts.URL+"/api/fonts/0/"+simFace.SHA256+"/other.ttf", nil, nil); code != 404 {
		t.Fatalf("wrong name: %d", code)
	}
	ares, err := authGet(t, ts.URL+arialFace.URL)
	if err != nil {
		t.Fatal(err)
	}
	abody := readBody(t, ares)
	if ares.StatusCode != 200 || !bytes.Equal(abody, bold) {
		t.Fatalf("arial bold %d len %d", ares.StatusCode, len(abody))
	}

	tpl := []byte(`{
	  "schemaVersion": "1.0",
	  "unit": "mm",
	  "page": {"width": 40, "height": 20},
	  "printProfile": {"dpi": 203, "copies": 1},
	  "elements": [
	    {"id": "t", "type": "text", "x": 1, "y": 1, "width": 38, "height": 10,
	     "props": {"content": "AB", "font": {"family": "SimHei", "size": 12}}}
	  ]
	}`)
	raw, _ := json.Marshal(map[string]any{"template": json.RawMessage(tpl), "data": map[string]any{}, "send": false})
	var out printResponse
	if code := do(t, "POST", ts.URL+"/api/print", raw, &out); code != 200 {
		t.Fatalf("print %d", code)
	}
	if out.Sent != nil || len(ft.sent) != 0 {
		t.Fatalf("send=false still sent: %+v %d", out.Sent, len(ft.sent))
	}
	if out.Labels != 1 || len(out.Pages) != 1 {
		t.Fatalf("labels %d pages %d", out.Labels, len(out.Pages))
	}
	for _, w := range out.Warnings {
		if strings.HasPrefix(w.Code, "font-") {
			t.Errorf("unexpected font warning: %+v", w)
		}
	}
}

func TestServedFontRejectsNonRegularAndOversize(t *testing.T) {
	data := readJetBrains(t, "JetBrainsMono-Regular.ttf")
	dir := t.TempDir()
	path := filepath.Join(dir, "simhei.ttf")
	if err := os.WriteFile(path, data, 0o644); err != nil {
		t.Fatal(err)
	}
	reg, sets, _, err := loadSystemFonts([]string{dir})
	if err != nil {
		t.Fatal(err)
	}
	ts, _ := newTestServerCfg(t, Config{Fonts: reg, FontSets: sets})
	var m fontManifest
	if code := do(t, "GET", ts.URL+"/api/fonts/manifest.json", nil, &m); code != 200 || len(m.Fonts) != 1 || len(m.Fonts[0].Faces) != 1 {
		t.Fatalf("manifest %d %+v", code, m)
	}
	fontURL := ts.URL + m.Fonts[0].Faces[0].URL
	res, err := authGet(t, fontURL)
	if err != nil {
		t.Fatal(err)
	}
	body := readBody(t, res)
	if res.StatusCode != 200 || !bytes.Equal(body, data) {
		t.Fatalf("before replace: %d len %d", res.StatusCode, len(body))
	}

	if err := os.Remove(path); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink("/dev/null", path); err != nil {
		t.Fatal(err)
	}
	res, err = authGet(t, fontURL)
	if err != nil {
		t.Fatal(err)
	}
	body = readBody(t, res)
	if res.StatusCode != 404 || len(body) > 1024 || bytes.Contains(body, data[:8]) {
		t.Fatalf("device symlink: %d %q", res.StatusCode, body)
	}

	if err := os.Remove(path); err != nil {
		t.Fatal(err)
	}
	f, err := os.Create(path)
	if err != nil {
		t.Fatal(err)
	}
	if err := f.Truncate(maxServedFontBytes + 1); err != nil {
		f.Close()
		t.Fatal(err)
	}
	if err := f.Close(); err != nil {
		t.Fatal(err)
	}
	res, err = authGet(t, fontURL)
	if err != nil {
		t.Fatal(err)
	}
	body = readBody(t, res)
	if res.StatusCode != 404 || len(body) > 1024 {
		t.Fatalf("oversize: %d len %d", res.StatusCode, len(body))
	}
}

func readJetBrains(t *testing.T, name string) []byte {
	t.Helper()
	b, err := os.ReadFile(filepath.Join("fonts", name))
	if err != nil {
		t.Fatal(err)
	}
	return b
}

func writeFamilyFont(t *testing.T, dir, family, file string, data []byte) {
	t.Helper()
	if err := os.WriteFile(filepath.Join(dir, file), data, 0o644); err != nil {
		t.Fatal(err)
	}
	body := `{"manifestVersion":"1.0","defaultFamily":"` + family + `","fonts":[{"family":"` + family + `","faces":[{"weight":400,"style":"normal","file":"` + file + `","sha256":"` + sha256Hex(data) + `","format":"truetype"}]}]}`
	if err := os.WriteFile(filepath.Join(dir, "manifest.json"), []byte(body), 0o644); err != nil {
		t.Fatal(err)
	}
}

func sha256Hex(b []byte) string {
	sum := sha256.Sum256(b)
	const hexdigits = "0123456789abcdef"
	out := make([]byte, len(sum)*2)
	for i, c := range sum {
		out[i*2] = hexdigits[c>>4]
		out[i*2+1] = hexdigits[c&0x0f]
	}
	return string(out)
}

func readBody(t *testing.T, res *http.Response) []byte {
	t.Helper()
	defer res.Body.Close()
	b, err := io.ReadAll(res.Body)
	if err != nil {
		t.Fatal(err)
	}
	return b
}
