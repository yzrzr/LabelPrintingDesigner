// Package fontreg is the font registry: it loads the shared font manifest
// (spec/schema/font-manifest-1.0.json), verifies SHA-256 fingerprints and
// resolves family/weight/style requests with the CSS weight-matching rules.
//
// DiscoverSystemFonts builds an equivalent manifest from static TTF/OTF files
// already installed on the machine. TTC collections and variable fonts are
// not registered. Callers decide when that fallback is allowed; passing an
// explicit manifest path does not consult system fonts.
package fontreg

import (
	"bytes"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"sort"
	"sync"

	"github.com/santhosh-tekuri/jsonschema/v5"
	"golang.org/x/image/font"
	"golang.org/x/image/font/sfnt"
	"golang.org/x/image/math/fixed"

	"github.com/yzrzr/LabelPrintingDesigner/go/internal/assets"
)

// Manifest mirrors fonts/manifest.json.
type Manifest struct {
	ManifestVersion string           `json:"manifestVersion"`
	DefaultFamily   string           `json:"defaultFamily"`
	Fonts           []FontDescriptor `json:"fonts"`
}

type FontDescriptor struct {
	Family      string           `json:"family"`
	DisplayName string           `json:"displayName"`
	Faces       []FaceDescriptor `json:"faces"`
	Fallback    []string         `json:"fallback"`
	License     string           `json:"license"`
	Builtin     bool             `json:"builtin"`
}

type FaceDescriptor struct {
	Weight          int    `json:"weight"`
	Style           string `json:"style"`
	URL             string `json:"url"`
	File            string `json:"file"`
	SHA256          string `json:"sha256"`
	Format          string `json:"format"`
	CollectionIndex int    `json:"collectionIndex"`
}

// Face is one loaded font file (one weight/style of a family).
type Face struct {
	Family     string
	Weight     int
	Italic     bool
	SHA256     string
	UnitsPerEm int
	// Ascent and Descent come from the hhea table, in font units (both positive).
	Ascent, Descent int

	font    *sfnt.Font
	mu      sync.Mutex
	buf     sfnt.Buffer
	glyphs  map[rune]glyphInfo
	outline map[sfnt.GlyphIndex][]sfnt.Segment
}

type glyphInfo struct {
	index   sfnt.GlyphIndex
	advance int
}

// Family groups the faces registered under one family ID.
type Family struct {
	Name        string
	DisplayName string
	Fallback    []string
	Faces       []*Face
}

// Problem codes recorded while loading a manifest.
const (
	// ProblemMissingFile means the face's file could not be read.
	ProblemMissingFile = "missing-file"
	// ProblemParse means the file is not a usable TTF/OTF.
	ProblemParse = "parse"
	// ProblemFingerprint means the file's SHA-256 differs from the manifest.
	// The face is still registered. FontStrict does not look at this list;
	// it refuses when the template's recorded sha256 differs from the file,
	// or when the requested family has to fall back.
	ProblemFingerprint = "fingerprint"
)

// Problem is one non-fatal font load issue. String returns Message.
type Problem struct {
	Family string `json:"family,omitempty"`
	Weight int    `json:"weight,omitempty"`
	// Code is ProblemMissingFile, ProblemParse or ProblemFingerprint.
	// AddProblem also accepts a caller-defined code.
	Code     string `json:"code"`
	Message  string `json:"message"`
	Expected string `json:"expected,omitempty"`
	Actual   string `json:"actual,omitempty"`
}

func (p Problem) String() string {
	if p.Message != "" {
		return p.Message
	}
	return p.Code
}

// Registry holds loaded fonts. It is safe for concurrent use after loading.
type Registry struct {
	mu            sync.RWMutex
	families      map[string]*Family
	defaultFamily string
	// Problems collects non-fatal load issues. A manifest that fails schema
	// validation or loads no face at all is a hard error instead.
	Problems []Problem
}

func New() *Registry {
	return &Registry{families: map[string]*Family{}}
}

// DefaultFamily returns the configured default family.
func (r *Registry) DefaultFamily() string {
	r.mu.RLock()
	defer r.mu.RUnlock()
	return r.defaultFamily
}

// SetDefaultFamily sets the final fallback family.
func (r *Registry) SetDefaultFamily(family string) {
	r.mu.Lock()
	r.defaultFamily = family
	r.mu.Unlock()
}

// Families lists the registered family IDs.
func (r *Registry) Families() []string {
	r.mu.RLock()
	defer r.mu.RUnlock()
	var out []string
	for k := range r.families {
		out = append(out, k)
	}
	sort.Strings(out)
	return out
}

// Family returns a registered family.
func (r *Registry) Family(name string) *Family {
	r.mu.RLock()
	defer r.mu.RUnlock()
	return r.families[name]
}

// LoadManifestFile loads a manifest; face files are resolved relative to the
// manifest directory.
func (r *Registry) LoadManifestFile(path string) error {
	dir := filepath.Dir(path)
	return r.LoadManifestFS(os.DirFS(dir), filepath.Base(path))
}

// ManifestSchema returns the embedded font-manifest JSON Schema.
func ManifestSchema() []byte { return assets.FontManifestSchema() }

var (
	manifestSchemaOnce sync.Once
	manifestSchema     *jsonschema.Schema
	manifestSchemaErr  error
)

func compiledManifestSchema() (*jsonschema.Schema, error) {
	manifestSchemaOnce.Do(func() {
		c := jsonschema.NewCompiler()
		c.Draft = jsonschema.Draft2020
		if err := c.AddResource(assets.FontManifestSchemaURL, bytes.NewReader(ManifestSchema())); err != nil {
			manifestSchemaErr = err
			return
		}
		manifestSchema, manifestSchemaErr = c.Compile(assets.FontManifestSchemaURL)
	})
	return manifestSchema, manifestSchemaErr
}

// LoadManifestFS loads a manifest from fsys; face files are resolved relative
// to the manifest's directory within fsys. The document is checked against
// font-manifest-1.0.json before any face is loaded.
func (r *Registry) LoadManifestFS(fsys fs.FS, name string) error {
	b, err := fs.ReadFile(fsys, name)
	if err != nil {
		return fmt.Errorf("fontreg: %w", err)
	}
	var doc any
	dec := json.NewDecoder(bytes.NewReader(b))
	dec.UseNumber()
	if err := dec.Decode(&doc); err != nil {
		return fmt.Errorf("fontreg: manifest %s: %w", name, err)
	}
	s, err := compiledManifestSchema()
	if err != nil {
		return fmt.Errorf("fontreg: schema: %w", err)
	}
	if err := s.Validate(doc); err != nil {
		return fmt.Errorf("fontreg: manifest %s: schema validation failed: %w", name, err)
	}
	raw, err := json.Marshal(doc)
	if err != nil {
		return err
	}
	var m Manifest
	if err := json.Unmarshal(raw, &m); err != nil {
		return fmt.Errorf("fontreg: manifest %s: %w", name, err)
	}
	base := filepathDir(name)
	loaded := 0
	for _, fd := range m.Fonts {
		for _, face := range fd.Faces {
			if face.CollectionIndex != 0 {
				r.AddProblem(Problem{Family: fd.Family, Weight: face.Weight, Code: ProblemParse, Message: fmt.Sprintf("font %s %d: TTC collectionIndex is not supported", fd.Family, face.Weight)})
				continue
			}
			if face.File == "" {
				continue
			}
			p := face.File
			if base != "." {
				p = base + "/" + face.File
			}
			data, err := fs.ReadFile(fsys, p)
			if err != nil {
				r.AddProblem(Problem{Family: fd.Family, Weight: face.Weight, Code: ProblemMissingFile, Message: fmt.Sprintf("font %s %d: %v", fd.Family, face.Weight, err)})
				continue
			}
			f, err := r.AddFont(fd.Family, face.Weight, face.Style == "italic", data)
			if err != nil {
				r.AddProblem(Problem{Family: fd.Family, Weight: face.Weight, Code: ProblemParse, Message: fmt.Sprintf("font %s %d: %v", fd.Family, face.Weight, err)})
				continue
			}
			if face.SHA256 != "" && face.SHA256 != f.SHA256 {
				r.AddProblem(Problem{
					Family: fd.Family, Weight: face.Weight, Code: ProblemFingerprint,
					Message:  fmt.Sprintf("font %s %d: sha256 mismatch (manifest %s, file %s)", fd.Family, face.Weight, face.SHA256, f.SHA256),
					Expected: face.SHA256, Actual: f.SHA256,
				})
			}
			loaded++
		}
		r.mu.Lock()
		if fam := r.families[fd.Family]; fam != nil {
			fam.DisplayName = fd.DisplayName
			fam.Fallback = fd.Fallback
		}
		r.mu.Unlock()
	}
	if m.DefaultFamily != "" {
		r.SetDefaultFamily(m.DefaultFamily)
	}
	if loaded == 0 {
		return errors.New("fontreg: manifest " + name + " did not load any font face")
	}
	return nil
}

func filepathDir(name string) string {
	for i := len(name) - 1; i >= 0; i-- {
		if name[i] == '/' {
			return name[:i]
		}
	}
	return "."
}

// AddProblem records a load issue. Safe to call while the registry is in use.
func (r *Registry) AddProblem(p Problem) {
	if p.Message == "" {
		p.Message = p.Code
	}
	r.mu.Lock()
	r.Problems = append(r.Problems, p)
	r.mu.Unlock()
}

// AddFont parses and registers a TTF/OTF font file.
func (r *Registry) AddFont(family string, weight int, italic bool, data []byte) (*Face, error) {
	if len(data) >= 4 && string(data[:4]) == "ttcf" {
		return nil, fmt.Errorf("fontreg: font collections (TTC) are not supported")
	}
	f, err := sfnt.Parse(data)
	if err != nil {
		return nil, fmt.Errorf("fontreg: parse: %w", err)
	}
	sum := sha256.Sum256(data)
	face := &Face{
		Family:     family,
		Weight:     weight,
		Italic:     italic,
		SHA256:     hex.EncodeToString(sum[:]),
		UnitsPerEm: int(f.UnitsPerEm()),
		font:       f,
		glyphs:     map[rune]glyphInfo{},
		outline:    map[sfnt.GlyphIndex][]sfnt.Segment{},
	}
	m, err := f.Metrics(&face.buf, fixed.I(face.UnitsPerEm), font.HintingNone)
	if err != nil {
		return nil, fmt.Errorf("fontreg: metrics: %w", err)
	}
	face.Ascent = m.Ascent.Round()
	face.Descent = m.Descent.Round()
	r.mu.Lock()
	defer r.mu.Unlock()
	fam := r.families[family]
	if fam == nil {
		fam = &Family{Name: family}
		r.families[family] = fam
	}
	for i, existing := range fam.Faces {
		if existing.Weight == weight && existing.Italic == italic {
			fam.Faces[i] = face
			return face, nil
		}
	}
	fam.Faces = append(fam.Faces, face)
	if r.defaultFamily == "" {
		r.defaultFamily = family
	}
	return face, nil
}

// Glyph returns the glyph index and advance (font units) for ch. ok is false
// when the font has no glyph for ch.
func (f *Face) Glyph(ch rune) (index sfnt.GlyphIndex, advance int, ok bool) {
	f.mu.Lock()
	defer f.mu.Unlock()
	if g, hit := f.glyphs[ch]; hit {
		return g.index, g.advance, g.index != 0
	}
	gi, err := f.font.GlyphIndex(&f.buf, ch)
	if err != nil {
		gi = 0
	}
	adv, err := f.font.GlyphAdvance(&f.buf, gi, fixed.I(f.UnitsPerEm), font.HintingNone)
	a := 0
	if err == nil {
		a = adv.Round()
	}
	f.glyphs[ch] = glyphInfo{index: gi, advance: a}
	return gi, a, gi != 0
}

// Outline returns the glyph outline in font units (26.6 fixed point, y down).
// sfnt cannot draw a composite glyph that is positioned by attachment points;
// LoadGlyph fails and this returns an empty outline, so the glyph is not drawn.
// The designer matches that.
func (f *Face) Outline(gi sfnt.GlyphIndex) []sfnt.Segment {
	f.mu.Lock()
	defer f.mu.Unlock()
	if s, ok := f.outline[gi]; ok {
		return s
	}
	segs, err := f.font.LoadGlyph(&f.buf, gi, fixed.I(f.UnitsPerEm), nil)
	var out []sfnt.Segment
	if err == nil {
		out = append(out, segs...)
	}
	f.outline[gi] = out
	return out
}

// Resolution is the outcome of resolving a font request.
type Resolution struct {
	Face *Face
	// Family is the family actually used (differs from the request on fallback).
	Family string
	// Fallbacks are the families to try for missing glyphs, in order.
	Fallbacks []*Face
	Warnings  []string
	// Codes parallel Warnings with ir warning codes.
	Codes []string
}

// Resolve picks a face for family/weight/italic, falling back to the
// family's fallback list and then the default family.
func (r *Registry) Resolve(family string, weight int, italic bool) (*Resolution, error) {
	r.mu.RLock()
	defer r.mu.RUnlock()
	if weight == 0 {
		weight = 400
	}
	res := &Resolution{}
	chain := []string{family}
	if fam := r.families[family]; fam != nil {
		chain = append(chain, fam.Fallback...)
	}
	if r.defaultFamily != "" {
		chain = append(chain, r.defaultFamily)
	}
	seen := map[string]bool{}
	for _, name := range chain {
		if seen[name] {
			continue
		}
		seen[name] = true
		fam := r.families[name]
		if fam == nil || len(fam.Faces) == 0 {
			continue
		}
		face := matchFace(fam.Faces, weight, italic)
		if res.Face == nil {
			res.Face = face
			res.Family = name
			if name != family {
				res.add("font-fallback", fmt.Sprintf("font family %q is not registered; using %q", family, name))
			}
			if face.Weight != weight {
				res.add("font-weight-fallback", fmt.Sprintf("font %q has no weight %d; using %d", name, weight, face.Weight))
			}
			if italic && !face.Italic {
				res.add("font-style-synthetic", fmt.Sprintf("font %q has no italic face; using synthetic oblique", name))
			}
		} else {
			res.Fallbacks = append(res.Fallbacks, face)
		}
	}
	if res.Face == nil {
		return nil, fmt.Errorf("fontreg: no font available for family %q (registry is empty)", family)
	}
	return res, nil
}

func (res *Resolution) add(code, msg string) {
	res.Codes = append(res.Codes, code)
	res.Warnings = append(res.Warnings, msg)
}

// matchFace implements CSS font-weight matching for one style.
func matchFace(faces []*Face, weight int, italic bool) *Face {
	var pool []*Face
	for _, f := range faces {
		if f.Italic == italic {
			pool = append(pool, f)
		}
	}
	if len(pool) == 0 {
		pool = faces
	}
	for _, f := range pool {
		if f.Weight == weight {
			return f
		}
	}
	lighter := func(limit int) *Face {
		var best *Face
		for _, f := range pool {
			if f.Weight < limit && (best == nil || f.Weight > best.Weight) {
				best = f
			}
		}
		return best
	}
	heavier := func(limit int) *Face {
		var best *Face
		for _, f := range pool {
			if f.Weight > limit && (best == nil || f.Weight < best.Weight) {
				best = f
			}
		}
		return best
	}
	exact := func(w int) *Face {
		for _, f := range pool {
			if f.Weight == w {
				return f
			}
		}
		return nil
	}
	var order []func() *Face
	switch {
	case weight == 400:
		order = []func() *Face{func() *Face { return exact(500) }, func() *Face { return lighter(400) }, func() *Face { return heavier(500) }}
	case weight == 500:
		order = []func() *Face{func() *Face { return exact(400) }, func() *Face { return lighter(400) }, func() *Face { return heavier(500) }}
	case weight < 400:
		order = []func() *Face{func() *Face { return lighter(weight) }, func() *Face { return heavier(weight) }}
	default:
		order = []func() *Face{func() *Face { return heavier(weight) }, func() *Face { return lighter(weight) }}
	}
	for _, fn := range order {
		if f := fn(); f != nil {
			return f
		}
	}
	return pool[0]
}
