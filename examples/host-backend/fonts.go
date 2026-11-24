package main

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
	"net/http"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"time"

	"github.com/yzrzr/LabelPrintingDesigner/go/fontreg"
)

// maxServedFontBytes is the same ceiling DiscoverSystemFonts uses (32 MiB).
// A request refuses anything larger, or a path that is no longer a regular file.
const maxServedFontBytes = 32 << 20

// FontSet is one font directory and the faces actually registered from it.
type FontSet struct {
	Dir   string
	Files map[string]FontFile
	Extra map[string]familyExtra
}

// FontFile is a font file the registry loaded (keyed by the file's sha256).
// Path, when set, is the absolute file to serve (system fonts). Otherwise
// the file is Dir/Name.
type FontFile struct {
	Name   string
	Format string
	Path   string
}

type familyExtra struct {
	License string
	Builtin bool
}

// Font manifest JSON (spec/schema/font-manifest-1.0.json). The served document is
// rebuilt from the Go registry; these types are also used while filtering input.
type fontManifest struct {
	Schema          string           `json:"$schema,omitempty"`
	ManifestVersion string           `json:"manifestVersion"`
	DefaultFamily   string           `json:"defaultFamily,omitempty"`
	Fonts           []fontDescriptor `json:"fonts"`
}

type fontDescriptor struct {
	Family      string     `json:"family"`
	DisplayName string     `json:"displayName,omitempty"`
	Faces       []fontFace `json:"faces"`
	Fallback    []string   `json:"fallback,omitempty"`
	License     string     `json:"license,omitempty"`
	Builtin     bool       `json:"builtin,omitempty"`
}

type fontFace struct {
	Weight          int    `json:"weight"`
	Style           string `json:"style,omitempty"`
	URL             string `json:"url,omitempty"`
	File            string `json:"file,omitempty"`
	SHA256          string `json:"sha256"`
	Format          string `json:"format"`
	CollectionIndex *int   `json:"collectionIndex,omitempty"`
}

// LoadFonts registers every manifest into one Go font registry. A later manifest
// replaces the same family/weight and the default family, matching fontreg.
// Variable fonts (fvar) are refused here and never registered. A manifest whose
// files are all missing is a problem, not fatal, unless it is the first one.
func LoadFonts(paths []string) (*fontreg.Registry, []FontSet, error) {
	reg := fontreg.New()
	var sets []FontSet
	for i, p := range paths {
		if st, err := os.Stat(p); err == nil && st.IsDir() {
			p = filepath.Join(p, "manifest.json")
		}
		b, err := os.ReadFile(p)
		if err != nil {
			return nil, nil, err
		}
		var m fontManifest
		if err := json.Unmarshal(b, &m); err != nil {
			return nil, nil, fmt.Errorf("%s: %w", p, err)
		}
		dir := filepath.Dir(p)
		filtered, files, extra := filterFaces(reg, dir, &m)
		set := FontSet{Dir: dir, Files: files, Extra: extra}
		raw, err := json.Marshal(filtered)
		if err != nil {
			return nil, nil, err
		}
		if len(filtered.Fonts) == 0 {
			if filtered.DefaultFamily != "" {
				reg.SetDefaultFamily(filtered.DefaultFamily)
			}
			err = errors.New("fontreg: manifest did not load any font face")
		} else {
			err = reg.LoadManifestFS(manifestFS{dir: dir, manifest: raw}, "manifest.json")
		}
		if err != nil {
			if i == 0 {
				return nil, nil, err
			}
			reg.AddProblem(fontreg.Problem{Code: "manifest", Message: err.Error()})
		}
		sets = append(sets, set)
	}
	return reg, sets, nil
}

// loadSystemFonts registers static TTF/OTF files discovered in dirs and
// returns one FontSet that serves those absolute paths. dirs is passed
// through to fontreg.DiscoverSystemFonts (nil uses the OS directories).
func loadSystemFonts(dirs []string) (*fontreg.Registry, []FontSet, string, error) {
	found, err := fontreg.DiscoverSystemFonts(dirs, nil)
	if err != nil {
		return nil, nil, "", err
	}
	if len(found) == 0 {
		return nil, nil, "", errors.New("找不到字体目录，系统字体目录里也没有可用的 TTF/OTF；请用 -fonts 指定 fonts/manifest.json")
	}
	reg := fontreg.New()
	if err := reg.RegisterSystemFonts(found); err != nil {
		return nil, nil, "", err
	}
	set := FontSet{Files: map[string]FontFile{}, Extra: map[string]familyExtra{}}
	for _, f := range found {
		fam := reg.Family(f.Family)
		if fam == nil {
			continue
		}
		italic := f.Style == "italic"
		for _, face := range fam.Faces {
			if face.Weight == f.Weight && face.Italic == italic {
				set.Files[face.SHA256] = FontFile{Name: f.FileName, Format: f.Format, Path: f.Path}
			}
		}
		set.Extra[f.Family] = familyExtra{License: f.License}
	}
	return reg, []FontSet{set}, fontreg.SystemFontNotice(found), nil
}

// filterFaces drops url-only faces and variable fonts. Missing files stay in the
// manifest so fontreg can record missing-file. files is keyed by the bytes' sha256.
func filterFaces(reg *fontreg.Registry, dir string, m *fontManifest) (fontManifest, map[string]FontFile, map[string]familyExtra) {
	out := fontManifest{Schema: m.Schema, ManifestVersion: m.ManifestVersion, DefaultFamily: m.DefaultFamily}
	files := map[string]FontFile{}
	extra := map[string]familyExtra{}
	for _, d := range m.Fonts {
		var faces []fontFace
		for _, f := range d.Faces {
			if f.File == "" || strings.ContainsAny(f.File, `/\`) || !fs.ValidPath(f.File) {
				continue
			}
			data, err := os.ReadFile(filepath.Join(dir, f.File))
			if err != nil {
				faces = append(faces, f)
				continue
			}
			if hasFvar(data) {
				reg.AddProblem(fontreg.Problem{
					Family: d.Family, Weight: f.Weight, Code: "variable-font",
					Message: fmt.Sprintf("字体 %s %d：不支持可变字体，请导出静态字重", d.Family, f.Weight),
				})
				continue
			}
			sum := sha256.Sum256(data)
			files[hex.EncodeToString(sum[:])] = FontFile{Name: f.File, Format: f.Format}
			faces = append(faces, f)
		}
		if len(faces) == 0 {
			continue
		}
		d.Faces = faces
		extra[d.Family] = familyExtra{License: d.License, Builtin: d.Builtin}
		out.Fonts = append(out.Fonts, d)
	}
	if out.Fonts == nil {
		out.Fonts = []fontDescriptor{}
	}
	return out, files, extra
}

// hasFvar reports an sfnt `fvar` table. TTC (ttcf) is left to fontreg.
func hasFvar(data []byte) bool {
	if len(data) < 12 {
		return false
	}
	tag := binary.BigEndian.Uint32(data[:4])
	if tag != 0x00010000 && tag != 0x4F54544F && tag != 0x74727565 {
		return false
	}
	n := int(binary.BigEndian.Uint16(data[4:6]))
	for i := 0; i < n; i++ {
		off := 12 + i*16
		if off+4 > len(data) {
			return false
		}
		if binary.BigEndian.Uint32(data[off:off+4]) == 0x66766172 {
			return true
		}
	}
	return false
}

// manifestFS serves a rewritten manifest and the original font files.
type manifestFS struct {
	dir      string
	manifest []byte
}

func (m manifestFS) Open(name string) (fs.File, error) {
	if name == "manifest.json" {
		return &memFile{r: bytes.NewReader(m.manifest), name: name, size: int64(len(m.manifest))}, nil
	}
	if !fs.ValidPath(name) {
		return nil, fs.ErrNotExist
	}
	f, err := os.Open(filepath.Join(m.dir, filepath.FromSlash(name)))
	if err != nil {
		return nil, err
	}
	return f, nil
}

type memFile struct {
	r    *bytes.Reader
	name string
	size int64
}

func (f *memFile) Read(p []byte) (int, error) { return f.r.Read(p) }
func (f *memFile) Close() error               { return nil }
func (f *memFile) Stat() (fs.FileInfo, error) {
	return memInfo{name: f.name, size: f.size}, nil
}

type memInfo struct {
	name string
	size int64
}

func (m memInfo) Name() string       { return m.name }
func (m memInfo) Size() int64        { return m.size }
func (m memInfo) Mode() fs.FileMode  { return 0o444 }
func (m memInfo) ModTime() time.Time { return time.Time{} }
func (m memInfo) IsDir() bool        { return false }
func (m memInfo) Sys() any           { return nil }

// fontManifestHandler serves the families the Go registry actually loaded.
// Default family and same-weight faces follow fontreg (later manifest wins).
// Face URLs include the file sha256.
func (s *Server) fontManifestHandler(w http.ResponseWriter, _ *http.Request) {
	reg := s.cfg.Fonts
	out := fontManifest{ManifestVersion: "1.0", DefaultFamily: reg.DefaultFamily(), Fonts: []fontDescriptor{}}
	for _, name := range reg.Families() {
		fam := reg.Family(name)
		if fam == nil {
			continue
		}
		var faces []fontFace
		for _, face := range fam.Faces {
			set, file, ok := s.faceFile(face.SHA256)
			if !ok {
				continue
			}
			style := "normal"
			if face.Italic {
				style = "italic"
			}
			faces = append(faces, fontFace{
				Weight: face.Weight,
				Style:  style,
				URL:    "/api/fonts/" + strconv.Itoa(set) + "/" + face.SHA256 + "/" + urlPathEscape(file.Name),
				File:   file.Name,
				SHA256: face.SHA256,
				Format: file.Format,
			})
		}
		if len(faces) == 0 {
			continue
		}
		d := fontDescriptor{Family: fam.Name, DisplayName: fam.DisplayName, Faces: faces, Fallback: fam.Fallback}
		for _, set := range s.cfg.FontSets {
			if ex, ok := set.Extra[name]; ok {
				d.License = ex.License
				d.Builtin = ex.Builtin
			}
		}
		out.Fonts = append(out.Fonts, d)
	}
	writeJSON(w, http.StatusOK, out)
}

func (s *Server) faceFile(sha string) (int, FontFile, bool) {
	for i := len(s.cfg.FontSets) - 1; i >= 0; i-- {
		if f, ok := s.cfg.FontSets[i].Files[sha]; ok {
			return i, f, true
		}
	}
	return 0, FontFile{}, false
}

func (s *Server) fontFileHandler(w http.ResponseWriter, r *http.Request) {
	i, err := strconv.Atoi(r.PathValue("set"))
	sha := strings.ToLower(r.PathValue("sha"))
	name := r.PathValue("file")
	if err != nil || i < 0 || i >= len(s.cfg.FontSets) || len(sha) != 64 {
		http.NotFound(w, r)
		return
	}
	file, ok := s.cfg.FontSets[i].Files[sha]
	if !ok || file.Name != name || strings.ContainsAny(name, `/\`) {
		http.NotFound(w, r)
		return
	}
	path := file.Path
	if path == "" {
		path = filepath.Join(s.cfg.FontSets[i].Dir, file.Name)
	}
	data, err := readServedFont(path)
	if err != nil {
		http.NotFound(w, r)
		return
	}
	sum := sha256.Sum256(data)
	if hex.EncodeToString(sum[:]) != sha {
		http.NotFound(w, r)
		return
	}
	w.Header().Set("Content-Type", fontContentType(file))
	w.Header().Set("Cache-Control", "public, max-age=31536000, immutable")
	http.ServeContent(w, r, name, time.Time{}, bytes.NewReader(data))
}

// readServedFont reads a registered font again at request time.
// Non-regular files and files over maxServedFontBytes are refused, including
// a path replaced with a device or a larger file after startup.
func readServedFont(path string) ([]byte, error) {
	f, err := os.Open(path)
	if err != nil {
		return nil, err
	}
	defer f.Close()
	st, err := f.Stat()
	if err != nil {
		return nil, err
	}
	if !st.Mode().IsRegular() || st.Size() <= 0 || st.Size() > maxServedFontBytes {
		return nil, errors.New("font file rejected")
	}
	data, err := io.ReadAll(io.LimitReader(f, maxServedFontBytes+1))
	if err != nil {
		return nil, err
	}
	if int64(len(data)) > maxServedFontBytes {
		return nil, errors.New("font file rejected")
	}
	return data, nil
}

func fontContentType(f FontFile) string {
	switch f.Format {
	case "truetype":
		return "font/ttf"
	case "opentype":
		return "font/otf"
	}
	if strings.HasSuffix(strings.ToLower(f.Name), ".ttf") {
		return "font/ttf"
	}
	return "font/otf"
}

func urlPathEscape(name string) string {
	// PathEscape keeps the segment a single path element.
	var b strings.Builder
	for i := 0; i < len(name); i++ {
		c := name[i]
		if (c >= 'A' && c <= 'Z') || (c >= 'a' && c <= 'z') || (c >= '0' && c <= '9') || c == '-' || c == '_' || c == '.' || c == '~' {
			b.WriteByte(c)
			continue
		}
		fmt.Fprintf(&b, "%%%02X", c)
	}
	return b.String()
}
