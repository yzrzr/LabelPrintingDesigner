package main

import (
	"bytes"
	"crypto/sha256"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"testing/fstest"

	"github.com/yzrzr/LabelPrintingDesigner/go/fontreg"
	"github.com/yzrzr/LabelPrintingDesigner/go/internal/testutil"
)

func TestLoadFontsOrder(t *testing.T) {
	data := labelprintSampleFont(t)
	sys := t.TempDir()
	if err := os.WriteFile(filepath.Join(sys, "simhei.ttf"), data, 0o644); err != nil {
		t.Fatal(err)
	}
	specified := writeFontDir(t, t.TempDir(), "Specified", fontFileName(data), data)
	empty := []string{t.TempDir()}

	reg, src, notice, err := loadFontsAt(fontLocate{Flag: specified, SystemDirs: []string{sys}})
	if err != nil {
		t.Fatal(err)
	}
	if src != specified || notice != "" || reg.DefaultFamily() != "Specified" || reg.Family("SimHei") != nil {
		t.Fatalf("flag: src %s notice %q family %s", src, notice, reg.DefaultFamily())
	}

	_, _, _, err = loadFontsAt(fontLocate{Flag: filepath.Join(t.TempDir(), "missing.json"), SystemDirs: []string{sys}})
	if err == nil || !strings.Contains(err.Error(), "找不到字体清单") {
		t.Fatalf("missing flag: %v", err)
	}

	dir := t.TempDir()
	writeFontDir(t, dir, "FromDir", fontFileName(data), data)
	reg, src, notice, err = loadFontsAt(fontLocate{Flag: dir, SystemDirs: empty})
	if err != nil || notice != "" || reg.DefaultFamily() != "FromDir" || src != filepath.Join(dir, "manifest.json") {
		t.Fatalf("dir flag: %v %s %q %s", err, src, notice, familyOf(reg))
	}

	envDir := t.TempDir()
	envManifest := writeFontDir(t, envDir, "FromEnv", fontFileName(data), data)
	wd := t.TempDir()
	writeFontDir(t, filepath.Join(wd, "fonts"), "FromWD", fontFileName(data), data)
	reg, src, notice, err = loadFontsAt(fontLocate{Env: envDir, WD: wd, SystemDirs: []string{sys}})
	if err != nil || notice != "" || src != envManifest || reg.DefaultFamily() != "FromEnv" {
		t.Fatalf("env: %v src %s notice %q family %s", err, src, notice, familyOf(reg))
	}

	parent := t.TempDir()
	child := filepath.Join(parent, "app")
	writeFontDir(t, filepath.Join(parent, "fonts"), "Parent", fontFileName(data), data)
	childManifest := writeFontDir(t, filepath.Join(child, "fonts"), "Child", fontFileName(data), data)
	reg, src, _, err = loadFontsAt(fontLocate{WD: child, SystemDirs: empty})
	if err != nil || src != childManifest || reg.DefaultFamily() != "Child" {
		t.Fatalf("wd before parent: %v %s %s", err, src, familyOf(reg))
	}

	exe := t.TempDir()
	exeManifest := writeFontDir(t, filepath.Join(exe, "fonts"), "Exe", fontFileName(data), data)
	reg, src, notice, err = loadFontsAt(fontLocate{ExeDir: exe, WD: t.TempDir(), Env: filepath.Join(t.TempDir(), "nope"), SystemDirs: []string{sys}})
	if err != nil || notice != "" || src != exeManifest || reg.DefaultFamily() != "Exe" || reg.Family("SimHei") != nil {
		t.Fatalf("exe: %v %s %q %s", err, src, notice, familyOf(reg))
	}

	sum := sha256.Sum256(data)
	format := fontFormatName(data)
	manifest := []byte(`{"manifestVersion":"1.0","defaultFamily":"Embed","fonts":[{"family":"Embed","faces":[{"weight":400,"style":"normal","file":"face.otf","sha256":"` + hexEncode(sum[:]) + `","format":"` + format + `"}]}]}`)
	embedded := fstest.MapFS{
		"fonts/manifest.json": &fstest.MapFile{Data: manifest},
		"fonts/face.otf":      &fstest.MapFile{Data: data},
	}
	reg, src, notice, err = loadFontsAt(fontLocate{WD: t.TempDir(), Embedded: embedded, SystemDirs: []string{sys}})
	if err != nil || src != "内嵌字体" || notice != "" || reg.DefaultFamily() != "Embed" || reg.Family("SimHei") != nil {
		t.Fatalf("embed: %v %s %q %s", err, src, notice, familyOf(reg))
	}

	broken := t.TempDir()
	if err := os.MkdirAll(filepath.Join(broken, "fonts"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(broken, "fonts", "manifest.json"), []byte("{"), 0o644); err != nil {
		t.Fatal(err)
	}
	if _, _, notice, err = loadFontsAt(fontLocate{WD: broken, SystemDirs: []string{sys}}); err == nil || notice != "" {
		t.Fatalf("broken manifest fell through: %v %q", err, notice)
	}

	reg, src, notice, err = loadFontsAt(fontLocate{WD: t.TempDir(), ExeDir: t.TempDir(), SystemDirs: []string{sys}})
	if err != nil {
		t.Fatal(err)
	}
	if src != "系统字体" || reg.DefaultFamily() != "SimHei" || !strings.Contains(notice, "使用系统字体 ") || !strings.Contains(notice, "SimHei") || !strings.Contains(notice, "simhei.ttf") {
		t.Fatalf("system: src %s notice %q family %s", src, notice, familyOf(reg))
	}

	if _, _, _, err = loadFontsAt(fontLocate{WD: t.TempDir(), SystemDirs: empty}); err == nil || !strings.Contains(err.Error(), "找不到字体") || !strings.Contains(err.Error(), "TTF/OTF") {
		t.Fatalf("nothing: %v", err)
	}
}

func familyOf(reg *fontreg.Registry) string {
	if reg == nil {
		return ""
	}
	return reg.DefaultFamily()
}

func writeFontDir(t *testing.T, dir, family, file string, data []byte) string {
	t.Helper()
	if err := os.MkdirAll(dir, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, file), data, 0o644); err != nil {
		t.Fatal(err)
	}
	sum := sha256.Sum256(data)
	body := `{"manifestVersion":"1.0","defaultFamily":"` + family + `","fonts":[{"family":"` + family + `","faces":[{"weight":400,"style":"normal","file":"` + file + `","sha256":"` + hexEncode(sum[:]) + `","format":"` + fontFormatName(data) + `"}]}]}`
	p := filepath.Join(dir, "manifest.json")
	if err := os.WriteFile(p, []byte(body), 0o644); err != nil {
		t.Fatal(err)
	}
	return p
}

func fontFileName(data []byte) string {
	if bytes.HasPrefix(data, []byte("OTTO")) {
		return "face.otf"
	}
	return "face.ttf"
}

func fontFormatName(data []byte) string {
	if bytes.HasPrefix(data, []byte("OTTO")) {
		return "opentype"
	}
	return "truetype"
}

func hexEncode(b []byte) string {
	const hexdigits = "0123456789abcdef"
	out := make([]byte, len(b)*2)
	for i, c := range b {
		out[i*2] = hexdigits[c>>4]
		out[i*2+1] = hexdigits[c&0x0f]
	}
	return string(out)
}

var labelprintFont []byte

func labelprintSampleFont(t *testing.T) []byte {
	t.Helper()
	if labelprintFont != nil {
		return labelprintFont
	}
	manifest := testutil.FontManifest(t)
	if manifest == "" {
		t.Skip("no fonts")
	}
	b, err := os.ReadFile(filepath.Join(filepath.Dir(manifest), "LabelKitHeiGB2312-Regular.otf"))
	if err != nil {
		t.Skip(err.Error())
	}
	labelprintFont = b
	return b
}
