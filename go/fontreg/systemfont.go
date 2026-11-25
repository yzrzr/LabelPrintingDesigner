package fontreg

import (
	"bytes"
	"crypto/sha256"
	"encoding/binary"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"os"
	"path"
	"path/filepath"
	"runtime"
	"strings"
	"time"

	"golang.org/x/image/font/sfnt"
)

// maxSystemFontBytes is the largest TTF/OTF DiscoverSystemFonts will read.
// SimHei, DengXian and Arial Unicode MS are all smaller than this. Bigger
// files are skipped so a misnamed collection cannot be pulled into memory.
const maxSystemFontBytes = 32 << 20

// systemFontLicense is stored on every face discovered from the OS.
const systemFontLicense = "本机系统字体（仅 TTF/OTF）。文件留在运行本程序的电脑上，不会随模板复制；商用前请确认该字体的授权。"

// SystemCandidate is one static TTF/OTF face to look for.
// Files are base names matched without regard to case, in preference order.
// The first name that yields a readable static font wins; a later name is
// used only when every earlier name is missing, TTC, WOFF, variable, or not
// a font. An earlier directory wins over any name in a later directory.
type SystemCandidate struct {
	Files       []string
	Family      string
	DisplayName string
	Weight      int
	Italic      bool
	// License overrides systemFontLicense when set.
	License string
}

// SystemFont is one file DiscoverSystemFonts accepted.
type SystemFont struct {
	Family      string
	DisplayName string
	Weight      int
	Style       string // "normal" or "italic"
	License     string
	FileName    string
	Path        string
	SHA256      string
	Format      string // "truetype" or "opentype"
}

// DefaultSystemCandidates is the built-in search list, in preference order.
// The first family that is actually found becomes the default family.
// TTC names (simsun.ttc, msyh.ttc, …) are intentionally absent.
func DefaultSystemCandidates() []SystemCandidate {
	out := make([]SystemCandidate, len(builtinSystemCandidates))
	copy(out, builtinSystemCandidates)
	return out
}

// builtinSystemCandidates is copied by DefaultSystemCandidates. File name
// slices are shared; callers must not mutate them.
var builtinSystemCandidates = []SystemCandidate{
	{Files: []string{"simhei.ttf"}, Family: "SimHei", DisplayName: "黑体", Weight: 400},
	{Files: []string{"Deng.ttf"}, Family: "DengXian", DisplayName: "等线", Weight: 400},
	{Files: []string{"Dengb.ttf"}, Family: "DengXian", DisplayName: "等线", Weight: 700},
	{Files: []string{"Dengl.ttf"}, Family: "DengXian", DisplayName: "等线", Weight: 300},
	{Files: []string{"msyh.ttf"}, Family: "MicrosoftYaHei", DisplayName: "微软雅黑", Weight: 400},
	{Files: []string{"msyhbd.ttf"}, Family: "MicrosoftYaHei", DisplayName: "微软雅黑", Weight: 700},
	{Files: []string{"msyhl.ttf"}, Family: "MicrosoftYaHei", DisplayName: "微软雅黑", Weight: 300},
	{Files: []string{"simkai.ttf"}, Family: "KaiTi", DisplayName: "楷体", Weight: 400},
	{Files: []string{"simfang.ttf"}, Family: "FangSong", DisplayName: "仿宋", Weight: 400},
	{Files: []string{"NotoSansSC-Regular.otf", "NotoSansSC-Regular.ttf"}, Family: "NotoSansSC", DisplayName: "Noto Sans SC", Weight: 400},
	{Files: []string{"NotoSansSC-Bold.otf", "NotoSansSC-Bold.ttf"}, Family: "NotoSansSC", DisplayName: "Noto Sans SC", Weight: 700},
	// Upstream Source Han Sans filenames come first. LabelKitHeiGB2312 is the renamed
	// GB2312 subset shipped in this repo; an unmodified system install still wins.
	{Files: []string{"SourceHanSansCN-Regular.otf", "SourceHanSansSC-Regular.otf", "LabelKitHeiGB2312-Regular.otf"}, Family: "SourceHanSansSC", DisplayName: "思源黑体", Weight: 400},
	{Files: []string{"SourceHanSansCN-Bold.otf", "SourceHanSansSC-Bold.otf", "LabelKitHeiGB2312-Bold.otf"}, Family: "SourceHanSansSC", DisplayName: "思源黑体", Weight: 700},
	{Files: []string{"DroidSansFallbackFull.ttf", "DroidSansFallback.ttf"}, Family: "DroidSansFallback", DisplayName: "Droid Sans Fallback", Weight: 400},
	{Files: []string{"Arial Unicode.ttf", "Arial Unicode MS.ttf"}, Family: "ArialUnicode", DisplayName: "Arial Unicode MS", Weight: 400},
	{Files: []string{"arial.ttf"}, Family: "Arial", DisplayName: "Arial", Weight: 400},
	{Files: []string{"arialbd.ttf", "Arial Bold.ttf"}, Family: "Arial", DisplayName: "Arial", Weight: 700},
	{Files: []string{"ariali.ttf", "Arial Italic.ttf"}, Family: "Arial", DisplayName: "Arial", Weight: 400, Italic: true},
	{Files: []string{"arialbi.ttf", "Arial Bold Italic.ttf"}, Family: "Arial", DisplayName: "Arial", Weight: 700, Italic: true},
	{Files: []string{"LiberationSans-Regular.ttf"}, Family: "LiberationSans", DisplayName: "Liberation Sans", Weight: 400},
	{Files: []string{"LiberationSans-Bold.ttf"}, Family: "LiberationSans", DisplayName: "Liberation Sans", Weight: 700},
	{Files: []string{"LiberationSans-Italic.ttf"}, Family: "LiberationSans", DisplayName: "Liberation Sans", Weight: 400, Italic: true},
	{Files: []string{"LiberationSans-BoldItalic.ttf"}, Family: "LiberationSans", DisplayName: "Liberation Sans", Weight: 700, Italic: true},
	{Files: []string{"NotoSans-Regular.ttf"}, Family: "NotoSans", DisplayName: "Noto Sans", Weight: 400},
	{Files: []string{"NotoSans-Bold.ttf"}, Family: "NotoSans", DisplayName: "Noto Sans", Weight: 700},
	{Files: []string{"NotoSans-Italic.ttf"}, Family: "NotoSans", DisplayName: "Noto Sans", Weight: 400, Italic: true},
	{Files: []string{"NotoSans-BoldItalic.ttf"}, Family: "NotoSans", DisplayName: "Noto Sans", Weight: 700, Italic: true},
	{Files: []string{"DejaVuSans.ttf"}, Family: "DejaVuSans", DisplayName: "DejaVu Sans", Weight: 400},
	{Files: []string{"DejaVuSans-Bold.ttf"}, Family: "DejaVuSans", DisplayName: "DejaVu Sans", Weight: 700},
	{Files: []string{"DejaVuSans-Oblique.ttf"}, Family: "DejaVuSans", DisplayName: "DejaVu Sans", Weight: 400, Italic: true},
	{Files: []string{"DejaVuSans-BoldOblique.ttf"}, Family: "DejaVuSans", DisplayName: "DejaVu Sans", Weight: 700, Italic: true},
}

// SystemFontDirs is the font directories for this operating system.
// Windows looks in %WINDIR%\Fonts (falling back to %SystemRoot%\Fonts, then
// C:\Windows\Fonts) and, when LOCALAPPDATA is set, the per-user font folder.
// macOS and Linux also list the usual directories so a development machine
// can run without a fonts/ directory. Missing directories are ignored.
func SystemFontDirs() []string {
	home, _ := os.UserHomeDir()
	return fontDirs(runtime.GOOS, os.Getenv("WINDIR"), os.Getenv("SystemRoot"), home, os.Getenv("XDG_DATA_HOME"), os.Getenv("LOCALAPPDATA"))
}

func fontDirs(goos, windir, systemRoot, home, xdg, localAppData string) []string {
	if goos == "windows" {
		root := windir
		if root == "" {
			root = systemRoot
		}
		if root == "" {
			root = `C:\Windows`
		}
		dirs := []string{filepath.Join(root, "Fonts")}
		if localAppData != "" {
			dirs = append(dirs, filepath.Join(localAppData, "Microsoft", "Windows", "Fonts"))
		}
		return dirs
	}
	var dirs []string
	if goos == "darwin" {
		dirs = append(dirs,
			"/System/Library/Fonts",
			"/System/Library/Fonts/Supplemental",
			"/Library/Fonts",
			"/Network/Library/Fonts",
		)
		if home != "" {
			dirs = append(dirs, path.Join(home, "Library/Fonts"))
		}
		return dirs
	}
	if home != "" {
		if xdg != "" {
			dirs = append(dirs, path.Join(xdg, "fonts"))
		} else {
			dirs = append(dirs, path.Join(home, ".local/share/fonts"))
		}
		dirs = append(dirs, path.Join(home, ".fonts"))
	}
	return append(dirs, "/usr/local/share/fonts", "/usr/share/fonts")
}

// DiscoverSystemFonts walks dirs for candidates and returns the static
// TTF/OTF files it could read. dirs == nil uses SystemFontDirs; an empty
// slice searches nowhere. candidates == nil uses DefaultSystemCandidates;
// an empty slice returns no fonts. A directory that does not exist is
// skipped. Within one directory, each candidate tries Files from left to
// right and keeps the first name that is a static TTF/OTF; directory walk
// order does not choose among those names. An earlier directory still wins
// over a later one. TTC (ttcf), WOFF and variable fonts (fvar) are skipped.
// The result is safe to pass to SystemFontManifest and RegisterSystemFonts.
func DiscoverSystemFonts(dirs []string, candidates []SystemCandidate) ([]SystemFont, error) {
	if dirs == nil {
		dirs = SystemFontDirs()
	}
	if candidates == nil {
		candidates = DefaultSystemCandidates()
	}
	if len(dirs) == 0 || len(candidates) == 0 {
		return nil, nil
	}
	index, err := indexCandidates(candidates)
	if err != nil {
		return nil, err
	}
	found := make([]SystemFont, len(candidates))
	ok := make([]bool, len(candidates))
	filled := 0
	for _, dir := range dirs {
		if dir == "" || filled == len(candidates) {
			continue
		}
		hits := map[string][]string{}
		walkErr := walkFontDir(dir, func(p string, d fs.DirEntry, walkErr error) error {
			if walkErr != nil || d == nil || d.IsDir() {
				return nil
			}
			key := strings.ToLower(d.Name())
			if _, want := index[key]; !want {
				return nil
			}
			hits[key] = append(hits[key], p)
			return nil
		})
		if walkErr != nil {
			return nil, fmt.Errorf("fontreg: %s: %w", dir, walkErr)
		}
		for i, c := range candidates {
			if ok[i] {
				continue
			}
			font, accept := firstListedFont(hits, c)
			if !accept {
				continue
			}
			found[i] = font
			ok[i] = true
			filled++
		}
	}
	out := make([]SystemFont, 0, filled)
	for i := range found {
		if ok[i] {
			out = append(out, found[i])
		}
	}
	return out, nil
}

// firstListedFont returns the first Files entry that has an acceptable file
// in hits. Paths for one name stay in walk order; a rejected file does not
// hide a later acceptable file of the same name, and does not outrank the
// next listed name.
func firstListedFont(hits map[string][]string, c SystemCandidate) (SystemFont, bool) {
	for _, name := range c.Files {
		for _, p := range hits[strings.ToLower(name)] {
			if font, ok := acceptSystemFont(p, c); ok {
				return font, true
			}
		}
	}
	return SystemFont{}, false
}

// walkFontDir walks dir, following a symlink at the root. Nested directory
// symlinks are not followed. A missing directory is not an error.
func walkFontDir(dir string, fn fs.WalkDirFunc) error {
	resolved, err := filepath.EvalSymlinks(dir)
	if err != nil {
		return nil
	}
	info, err := os.Stat(resolved)
	if err != nil || !info.IsDir() {
		return nil
	}
	err = filepath.WalkDir(resolved, fn)
	if errors.Is(err, fs.SkipAll) {
		return nil
	}
	return err
}

func indexCandidates(candidates []SystemCandidate) (map[string]int, error) {
	index := make(map[string]int, len(candidates))
	for i, c := range candidates {
		if c.Family == "" || len(c.Family) > 128 {
			return nil, fmt.Errorf("fontreg: system font candidate %d: invalid family %q", i, c.Family)
		}
		if c.Weight < 100 || c.Weight > 900 || c.Weight%100 != 0 {
			return nil, fmt.Errorf("fontreg: system font %s: weight %d is not a CSS hundred", c.Family, c.Weight)
		}
		if len(c.Files) == 0 {
			return nil, fmt.Errorf("fontreg: system font %s: no file names", c.Family)
		}
		for _, name := range c.Files {
			if !validFontBase(name) {
				return nil, fmt.Errorf("fontreg: system font %s: invalid file name %q", c.Family, name)
			}
			key := strings.ToLower(name)
			if prev, exists := index[key]; exists && prev != i {
				return nil, fmt.Errorf("fontreg: system font file %s is listed for both %s and %s", name, candidates[prev].Family, c.Family)
			}
			index[key] = i
		}
	}
	return index, nil
}

func validFontBase(name string) bool {
	if name == "" || name == "." || name == ".." || strings.ContainsAny(name, `/\`) {
		return false
	}
	return fs.ValidPath(name)
}

func acceptSystemFont(p string, c SystemCandidate) (SystemFont, bool) {
	data, err := readSystemFont(p)
	if err != nil {
		return SystemFont{}, false
	}
	format, good := classifyStaticFont(data)
	if !good {
		return SystemFont{}, false
	}
	sum := sha256.Sum256(data)
	abs, err := filepath.Abs(p)
	if err != nil {
		abs = p
	}
	style := "normal"
	if c.Italic {
		style = "italic"
	}
	display := c.DisplayName
	if display == "" {
		display = c.Family
	}
	license := c.License
	if license == "" {
		license = systemFontLicense
	}
	return SystemFont{
		Family:      c.Family,
		DisplayName: display,
		Weight:      c.Weight,
		Style:       style,
		License:     license,
		FileName:    filepath.Base(p),
		Path:        abs,
		SHA256:      hex.EncodeToString(sum[:]),
		Format:      format,
	}, true
}

func readSystemFont(p string) ([]byte, error) {
	f, err := os.Open(p)
	if err != nil {
		return nil, err
	}
	defer f.Close()
	st, err := f.Stat()
	if err != nil {
		return nil, err
	}
	if !st.Mode().IsRegular() || st.Size() <= 0 || st.Size() > maxSystemFontBytes {
		return nil, errors.New("fontreg: skip")
	}
	return io.ReadAll(io.LimitReader(f, maxSystemFontBytes+1))
}

// classifyStaticFont reports truetype or opentype for a single static font.
// TTC, WOFF and variable fonts (an fvar table) are rejected.
func classifyStaticFont(data []byte) (string, bool) {
	if len(data) < 12 || len(data) > maxSystemFontBytes {
		return "", false
	}
	var format string
	switch binary.BigEndian.Uint32(data[:4]) {
	case 0x00010000, 0x74727565: // version 1.0 or 'true'
		format = "truetype"
	case 0x4F54544F: // 'OTTO'
		format = "opentype"
	default:
		return "", false
	}
	if hasFvarTable(data) {
		return "", false
	}
	if _, err := sfnt.Parse(data); err != nil {
		return "", false
	}
	return format, true
}

func hasFvarTable(data []byte) bool {
	if len(data) < 12 {
		return false
	}
	n := int(binary.BigEndian.Uint16(data[4:6]))
	for i := 0; i < n; i++ {
		off := 12 + i*16
		if off+4 > len(data) {
			return false
		}
		if binary.BigEndian.Uint32(data[off:off+4]) == 0x66766172 { // 'fvar'
			return true
		}
	}
	return false
}

// SystemFontManifest builds a font-manifest 1.0 document for fonts.
// DefaultFamily is the first family in fonts. A non-Latin default family
// falls back to the first of Arial, Liberation Sans, Noto Sans and DejaVu
// Sans that is also present. Every other family falls back to the default.
func SystemFontManifest(fonts []SystemFont) Manifest {
	order := make([]string, 0, len(fonts))
	groups := map[string][]SystemFont{}
	for _, f := range fonts {
		if _, seen := groups[f.Family]; !seen {
			order = append(order, f.Family)
		}
		groups[f.Family] = append(groups[f.Family], f)
	}
	m := Manifest{ManifestVersion: "1.0", Fonts: []FontDescriptor{}}
	if len(order) == 0 {
		return m
	}
	def := order[0]
	m.DefaultFamily = def
	latin := ""
	if !latinSystemFamily(def) {
		present := map[string]bool{}
		for _, name := range order {
			present[name] = true
		}
		for _, name := range []string{"Arial", "LiberationSans", "NotoSans", "DejaVuSans"} {
			if present[name] {
				latin = name
				break
			}
		}
	}
	for _, name := range order {
		group := groups[name]
		faces := make([]FaceDescriptor, 0, len(group))
		for _, f := range group {
			style := f.Style
			if style == "" {
				style = "normal"
			}
			faces = append(faces, FaceDescriptor{
				Weight: f.Weight,
				Style:  style,
				File:   f.FileName,
				SHA256: f.SHA256,
				Format: f.Format,
			})
		}
		fb := []string{}
		switch {
		case name != def:
			fb = []string{def}
		case latin != "":
			fb = []string{latin}
		}
		m.Fonts = append(m.Fonts, FontDescriptor{
			Family:      name,
			DisplayName: group[0].DisplayName,
			Faces:       faces,
			Fallback:    fb,
			License:     group[0].License,
		})
	}
	return m
}

func latinSystemFamily(name string) bool {
	switch name {
	case "Arial", "LiberationSans", "NotoSans", "DejaVuSans":
		return true
	default:
		return false
	}
}

// SystemFontNotice is the operator-facing line for a system-font fallback.
// An empty list returns an empty string.
func SystemFontNotice(fonts []SystemFont) string {
	if len(fonts) == 0 {
		return ""
	}
	order := make([]string, 0, len(fonts))
	paths := map[string][]string{}
	for _, f := range fonts {
		if _, seen := paths[f.Family]; !seen {
			order = append(order, f.Family)
		}
		p := f.Path
		if p == "" {
			p = f.FileName
		}
		paths[f.Family] = append(paths[f.Family], p)
	}
	var b strings.Builder
	b.WriteString("使用系统字体 ")
	for i, name := range order {
		if i > 0 {
			b.WriteString("、")
		}
		b.WriteString(name)
		b.WriteString("（")
		b.WriteString(strings.Join(paths[name], "、"))
		b.WriteString("）")
	}
	return b.String()
}

// RegisterSystemFonts reads fonts from their paths and registers them.
// The manifest passed to the loader is rebuilt from the bytes just read, so
// it validates as font-manifest 1.0 and the recorded sha256 matches the file.
func (r *Registry) RegisterSystemFonts(fonts []SystemFont) error {
	if len(fonts) == 0 {
		return errors.New("fontreg: no system fonts")
	}
	fresh := make([]SystemFont, len(fonts))
	copy(fresh, fonts)
	files := make(map[string]string, len(fresh))
	for i := range fresh {
		data, err := readSystemFont(fresh[i].Path)
		if err != nil {
			return fmt.Errorf("fontreg: %s: %w", fresh[i].Path, err)
		}
		format, good := classifyStaticFont(data)
		if !good {
			return fmt.Errorf("fontreg: %s is not a static TTF/OTF", fresh[i].Path)
		}
		sum := sha256.Sum256(data)
		fresh[i].SHA256 = hex.EncodeToString(sum[:])
		fresh[i].Format = format
		if fresh[i].Style == "" {
			fresh[i].Style = "normal"
		}
		if fresh[i].FileName == "" {
			fresh[i].FileName = filepath.Base(fresh[i].Path)
		}
		if _, exists := files[fresh[i].FileName]; exists {
			return fmt.Errorf("fontreg: duplicate system font file name %s", fresh[i].FileName)
		}
		files[fresh[i].FileName] = fresh[i].Path
	}
	raw, err := json.Marshal(SystemFontManifest(fresh))
	if err != nil {
		return err
	}
	return r.LoadManifestFS(systemFS{manifest: raw, files: files}, "manifest.json")
}

// systemFS serves a generated manifest and the absolute font paths it names.
type systemFS struct {
	manifest []byte
	files    map[string]string
}

func (s systemFS) Open(name string) (fs.File, error) {
	if name == "manifest.json" {
		return &byteFile{Reader: bytes.NewReader(s.manifest), name: name, size: int64(len(s.manifest))}, nil
	}
	p, ok := s.files[name]
	if !ok || !fs.ValidPath(name) {
		return nil, fs.ErrNotExist
	}
	return os.Open(p)
}

type byteFile struct {
	*bytes.Reader
	name string
	size int64
}

func (f *byteFile) Close() error { return nil }
func (f *byteFile) Stat() (fs.FileInfo, error) {
	return byteInfo{name: f.name, size: f.size}, nil
}

type byteInfo struct {
	name string
	size int64
}

func (i byteInfo) Name() string       { return i.name }
func (i byteInfo) Size() int64        { return i.size }
func (i byteInfo) Mode() fs.FileMode  { return 0o444 }
func (i byteInfo) ModTime() time.Time { return time.Time{} }
func (i byteInfo) IsDir() bool        { return false }
func (i byteInfo) Sys() any           { return nil }
