package fontreg_test

import (
	"bytes"
	"crypto/sha256"
	"encoding/binary"
	"encoding/json"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"

	"github.com/yzrzr/LabelPrintingDesigner/go/fontreg"
	"github.com/yzrzr/LabelPrintingDesigner/go/internal/testutil"
)

func TestDefaultSystemCandidates(t *testing.T) {
	list := fontreg.DefaultSystemCandidates()
	if len(list) == 0 || list[0].Family != "SimHei" || list[0].Files[0] != "simhei.ttf" {
		t.Fatalf("first candidate: %+v", list[0])
	}
	seen := map[string]string{}
	for _, c := range list {
		if c.Family == "" || len(c.Family) > 128 || len(c.Files) == 0 {
			t.Fatalf("%+v", c)
		}
		if c.Weight < 100 || c.Weight > 900 || c.Weight%100 != 0 {
			t.Fatalf("%s weight %d", c.Family, c.Weight)
		}
		for _, name := range c.Files {
			key := strings.ToLower(name)
			if prev, ok := seen[key]; ok {
				t.Fatalf("%s listed for %s and %s", name, prev, c.Family)
			}
			seen[key] = c.Family
			if strings.ContainsAny(name, `/\`) || strings.HasSuffix(key, ".ttc") || strings.HasSuffix(key, ".otc") {
				t.Fatalf("not a single font file: %s", name)
			}
		}
	}
}

func TestSystemFontDirs(t *testing.T) {
	dirs := fontreg.SystemFontDirs()
	if len(dirs) == 0 {
		t.Fatal("empty")
	}
	switch runtime.GOOS {
	case "linux":
		if !containsStr(dirs, "/usr/share/fonts") || !containsStr(dirs, "/usr/local/share/fonts") {
			t.Fatalf("%q", dirs)
		}
	case "darwin":
		if !containsStr(dirs, "/System/Library/Fonts") || !containsStr(dirs, "/Library/Fonts") {
			t.Fatalf("%q", dirs)
		}
	case "windows":
		if !strings.EqualFold(filepath.Base(dirs[0]), "Fonts") {
			t.Fatalf("%q", dirs)
		}
	}
}

func TestSystemFontManifestFallback(t *testing.T) {
	sha := strings.Repeat("ab", 32)
	other := strings.Repeat("cd", 32)
	m := fontreg.SystemFontManifest([]fontreg.SystemFont{
		{Family: "SimHei", DisplayName: "黑体", Weight: 400, Style: "normal", FileName: "simhei.ttf", SHA256: sha, Format: "truetype", License: "L"},
		{Family: "DengXian", DisplayName: "等线", Weight: 400, Style: "normal", FileName: "Deng.ttf", SHA256: sha, Format: "truetype"},
		{Family: "DengXian", DisplayName: "等线", Weight: 700, Style: "normal", FileName: "Dengb.ttf", SHA256: other, Format: "truetype"},
		{Family: "DejaVuSans", DisplayName: "DejaVu Sans", Weight: 400, Style: "normal", FileName: "DejaVuSans.ttf", SHA256: sha, Format: "truetype"},
		{Family: "Arial", DisplayName: "Arial", Weight: 400, Style: "italic", FileName: "ariali.ttf", SHA256: sha, Format: "truetype"},
	})
	if m.ManifestVersion != "1.0" || m.DefaultFamily != "SimHei" {
		t.Fatalf("%+v", m)
	}
	by := map[string]fontreg.FontDescriptor{}
	for _, f := range m.Fonts {
		by[f.Family] = f
	}
	if got := by["SimHei"].Fallback; len(got) != 1 || got[0] != "Arial" || by["SimHei"].License != "L" {
		t.Fatalf("simhei: %+v", by["SimHei"])
	}
	if got := by["DengXian"].Fallback; len(got) != 1 || got[0] != "SimHei" || len(by["DengXian"].Faces) != 2 || by["DengXian"].Faces[1].Weight != 700 {
		t.Fatalf("deng: %+v", by["DengXian"])
	}
	if by["Arial"].Faces[0].Style != "italic" || len(by["DejaVuSans"].Fallback) != 1 || by["DejaVuSans"].Fallback[0] != "SimHei" {
		t.Fatalf("latin: arial %+v dejavu %+v", by["Arial"], by["DejaVuSans"])
	}
	raw, err := json.Marshal(m)
	if err != nil {
		t.Fatal(err)
	}
	if bytes.Contains(raw, []byte(`"fallback":null`)) {
		t.Fatalf("null fallback: %s", raw)
	}

	only := fontreg.SystemFontManifest([]fontreg.SystemFont{{
		Family: "DejaVuSans", DisplayName: "DejaVu Sans", Weight: 400, Style: "normal",
		FileName: "DejaVuSans.ttf", SHA256: sha, Format: "truetype",
	}})
	if only.DefaultFamily != "DejaVuSans" || len(only.Fonts) != 1 || len(only.Fonts[0].Fallback) != 0 {
		t.Fatalf("%+v", only)
	}
}

func TestDiscoverFollowsFontDirSymlink(t *testing.T) {
	data := sampleFont(t)
	real := t.TempDir()
	if err := os.WriteFile(filepath.Join(real, "simhei.ttf"), data, 0o644); err != nil {
		t.Fatal(err)
	}
	link := filepath.Join(t.TempDir(), "fonts-link")
	if err := os.Symlink(real, link); err != nil {
		t.Skip(err)
	}
	found, err := fontreg.DiscoverSystemFonts([]string{link}, []fontreg.SystemCandidate{{
		Files: []string{"simhei.ttf"}, Family: "SimHei", DisplayName: "黑体", Weight: 400,
	}})
	if err != nil {
		t.Fatal(err)
	}
	if len(found) != 1 || found[0].Family != "SimHei" || found[0].FileName != "simhei.ttf" {
		t.Fatalf("%+v", found)
	}
}

func TestDiscoverPrefersListedFileName(t *testing.T) {
	data := sampleFont(t)
	dir := t.TempDir()
	// Walk order would prefer the shorter Droid name ('.' < 'F') and
	// "Arial Bold.ttf" ('A' < 'a'). The candidate list is the other way.
	for _, name := range []string{
		"DroidSansFallback.ttf",
		"DroidSansFallbackFull.ttf",
		"Arial Bold.ttf",
		"arialbd.ttf",
	} {
		if err := os.WriteFile(filepath.Join(dir, name), data, 0o644); err != nil {
			t.Fatal(err)
		}
	}
	found, err := fontreg.DiscoverSystemFonts([]string{dir}, nil)
	if err != nil {
		t.Fatal(err)
	}
	got := map[string]string{}
	for _, f := range found {
		got[f.Family] = f.FileName
	}
	if got["DroidSansFallback"] != "DroidSansFallbackFull.ttf" {
		t.Fatalf("droid: %q (all %+v)", got["DroidSansFallback"], found)
	}
	if got["Arial"] != "arialbd.ttf" {
		t.Fatalf("arial bold: %q", got["Arial"])
	}

	early := t.TempDir()
	later := t.TempDir()
	if err := os.WriteFile(filepath.Join(early, "DroidSansFallback.ttf"), data, 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(later, "DroidSansFallbackFull.ttf"), data, 0o644); err != nil {
		t.Fatal(err)
	}
	cands := []fontreg.SystemCandidate{{
		Files:  []string{"DroidSansFallbackFull.ttf", "DroidSansFallback.ttf"},
		Family: "DroidSansFallback", DisplayName: "Droid Sans Fallback", Weight: 400,
	}}
	found, err = fontreg.DiscoverSystemFonts([]string{early, later}, cands)
	if err != nil {
		t.Fatal(err)
	}
	if len(found) != 1 || found[0].FileName != "DroidSansFallback.ttf" || !pathInDir(found[0].Path, early) {
		t.Fatalf("earlier dir %s should win: %+v", early, found)
	}
	link := filepath.Join(t.TempDir(), "fonts-link")
	if err := os.Symlink(early, link); err != nil {
		t.Fatal(err)
	}
	if !pathInDir(found[0].Path, link) {
		t.Fatalf("resolved dir %s should still contain %s", link, found[0].Path)
	}

	bad := t.TempDir()
	if err := os.WriteFile(filepath.Join(bad, "DroidSansFallbackFull.ttf"), []byte("ttcf\x00\x00"), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(bad, "DroidSansFallback.ttf"), data, 0o644); err != nil {
		t.Fatal(err)
	}
	found, err = fontreg.DiscoverSystemFonts([]string{bad, later}, cands)
	if err != nil {
		t.Fatal(err)
	}
	if len(found) != 1 || found[0].FileName != "DroidSansFallback.ttf" {
		t.Fatalf("rejected preferred name should fall through: %+v", found)
	}

	onlyBad := t.TempDir()
	if err := os.WriteFile(filepath.Join(onlyBad, "DroidSansFallbackFull.ttf"), []byte("ttcf\x00\x00"), 0o644); err != nil {
		t.Fatal(err)
	}
	found, err = fontreg.DiscoverSystemFonts([]string{onlyBad, later}, cands)
	if err != nil {
		t.Fatal(err)
	}
	if len(found) != 1 || found[0].FileName != "DroidSansFallbackFull.ttf" || !pathInDir(found[0].Path, later) {
		t.Fatalf("later dir %s should supply the preferred name: %+v", later, found)
	}
}

// pathInDir reports whether file is inside dir after symlink and 8.3-name
// resolution. DiscoverSystemFonts records filepath.Abs of the walked path,
// which on Windows need not be a string prefix of t.TempDir().
func pathInDir(file, dir string) bool {
	resolvedDir, err := filepath.EvalSymlinks(dir)
	if err != nil {
		return false
	}
	resolvedFile, err := filepath.EvalSymlinks(file)
	if err != nil {
		return false
	}
	rel, err := filepath.Rel(resolvedDir, resolvedFile)
	if err != nil || rel == ".." || strings.HasPrefix(rel, ".."+string(os.PathSeparator)) {
		return false
	}
	return true
}

func TestSystemFontNotice(t *testing.T) {
	got := fontreg.SystemFontNotice([]fontreg.SystemFont{
		{Family: "SimHei", Path: "/fonts/simhei.ttf"},
		{Family: "DengXian", Path: "/fonts/Deng.ttf"},
		{Family: "DengXian", Path: "/fonts/Dengb.ttf"},
	})
	want := "使用系统字体 SimHei（/fonts/simhei.ttf）、DengXian（/fonts/Deng.ttf、/fonts/Dengb.ttf）"
	if got != want {
		t.Fatalf("%q", got)
	}
	if fontreg.SystemFontNotice(nil) != "" {
		t.Fatal("empty notice")
	}
}

func TestDiscoverSystemFonts(t *testing.T) {
	data := sampleFont(t)
	dir1 := t.TempDir()
	if err := os.WriteFile(filepath.Join(dir1, "simhei.ttf"), []byte("ttcf\x00\x00\x00\x00"), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir1, "simkai.ttf"), []byte("not a font"), 0o644); err != nil {
		t.Fatal(err)
	}
	variable := append([]byte(nil), data...)
	binary.BigEndian.PutUint32(variable[12:16], 0x66766172)
	if err := os.WriteFile(filepath.Join(dir1, "Dengb.ttf"), variable, 0o644); err != nil {
		t.Fatal(err)
	}
	nested := filepath.Join(t.TempDir(), "a", "b")
	if err := os.MkdirAll(nested, 0o755); err != nil {
		t.Fatal(err)
	}
	simhei := filepath.Join(nested, "SIMHEI.TTF")
	if err := os.WriteFile(simhei, data, 0o644); err != nil {
		t.Fatal(err)
	}
	bold := filepath.Join(filepath.Dir(nested), "Arial Bold.ttf")
	if err := os.WriteFile(bold, data, 0o644); err != nil {
		t.Fatal(err)
	}

	if got, err := fontreg.DiscoverSystemFonts([]string{}, nil); err != nil || got != nil {
		t.Fatalf("empty dirs: %v %v", got, err)
	}
	if _, err := fontreg.DiscoverSystemFonts([]string{dir1}, []fontreg.SystemCandidate{{Family: "X", Weight: 450, Files: []string{"a.ttf"}}}); err == nil || !strings.Contains(err.Error(), "weight") {
		t.Fatalf("weight err = %v", err)
	}
	if _, err := fontreg.DiscoverSystemFonts([]string{dir1}, []fontreg.SystemCandidate{
		{Family: "A", Weight: 400, Files: []string{"a.ttf"}},
		{Family: "B", Weight: 400, Files: []string{"A.TTF"}},
	}); err == nil || !strings.Contains(err.Error(), "listed for both") {
		t.Fatalf("dup err = %v", err)
	}

	found, err := fontreg.DiscoverSystemFonts([]string{dir1, filepath.Dir(nested)}, nil)
	if err != nil {
		t.Fatal(err)
	}
	if len(found) != 2 || found[0].Family != "SimHei" || found[0].FileName != "SIMHEI.TTF" || found[1].Family != "Arial" || found[1].Weight != 700 || found[1].Style != "normal" {
		t.Fatalf("%+v", found)
	}
	if found[0].Format != "opentype" || found[1].Format != "opentype" {
		t.Fatalf("format from magic: %+v", found)
	}
	sum := sha256.Sum256(data)
	if found[0].SHA256 != string(hexBytes(sum[:])) || !strings.HasSuffix(found[0].Path, "SIMHEI.TTF") {
		t.Fatalf("%+v", found[0])
	}
	for _, f := range found {
		if f.Family == "KaiTi" || strings.Contains(f.FileName, "Deng") {
			t.Fatalf("rejected file was registered: %+v", f)
		}
	}

	r := fontreg.New()
	if err := r.RegisterSystemFonts(found); err != nil {
		t.Fatal(err)
	}
	if r.DefaultFamily() != "SimHei" {
		t.Fatal(r.DefaultFamily())
	}
	res, err := r.Resolve("SimHei", 400, false)
	if err != nil {
		t.Fatal(err)
	}
	if res.Family != "SimHei" || res.Face.SHA256 != found[0].SHA256 {
		t.Fatalf("%+v", res)
	}
	if _, _, ok := res.Face.Glyph('A'); !ok {
		t.Fatal("sample font has no A")
	}
	italic, err := r.Resolve("Arial", 700, true)
	if err != nil {
		t.Fatal(err)
	}
	if italic.Face.Italic || italic.Face.Weight != 700 {
		t.Fatalf("arial face: %+v", italic.Face)
	}
	synthetic := false
	for _, code := range italic.Codes {
		if code == "font-style-synthetic" {
			synthetic = true
		}
	}
	if !synthetic {
		t.Fatalf("expected synthetic oblique, warnings %v", italic.Warnings)
	}
	if len(r.Problems) != 0 {
		t.Fatalf("problems: %+v", r.Problems)
	}

	ttc := filepath.Join(t.TempDir(), "bad.ttf")
	if err := os.WriteFile(ttc, []byte("ttcf\x00\x00"), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := fontreg.New().RegisterSystemFonts([]fontreg.SystemFont{{
		Family: "X", Weight: 400, Style: "normal", FileName: "bad.ttf", Path: ttc,
	}}); err == nil || !strings.Contains(err.Error(), "not a static") {
		t.Fatalf("ttc register: %v", err)
	}
	if err := fontreg.New().RegisterSystemFonts(nil); err == nil {
		t.Fatal("empty register")
	}
}

func hexBytes(b []byte) string {
	const hexdigits = "0123456789abcdef"
	out := make([]byte, len(b)*2)
	for i, c := range b {
		out[i*2] = hexdigits[c>>4]
		out[i*2+1] = hexdigits[c&0x0f]
	}
	return string(out)
}

func containsStr(list []string, want string) bool {
	for _, s := range list {
		if s == want || strings.Contains(s, want) {
			return true
		}
	}
	return false
}

var sampleOnceData []byte

func sampleFont(t *testing.T) []byte {
	t.Helper()
	if sampleOnceData != nil {
		return sampleOnceData
	}
	manifest := testutil.FontManifest(t)
	if manifest == "" {
		t.Skip("no fonts")
	}
	b, err := os.ReadFile(filepath.Join(filepath.Dir(manifest), "LabelKitHeiGB2312-Regular.otf"))
	if err != nil {
		t.Skip(err.Error())
	}
	sampleOnceData = b
	return b
}
