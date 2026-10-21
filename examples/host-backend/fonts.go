package main

import (
	"encoding/json"
	"fmt"
	"net/http"
	"os"
	"path/filepath"
	"strconv"
	"strings"

	"github.com/yzrzr/LabelPrintingDesigner/go/fontreg"
)

// FontSet is one font manifest (spec/schema/font-manifest-1.0.json) and its directory.
type FontSet struct {
	Dir      string
	Manifest fontManifest
}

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

// LoadFonts registers every manifest (the first one supplies the default family) into one
// Go font registry. A manifest whose files are all missing is reported as a problem, not
// fatal: templates using its families then fall back to the default font with a warning.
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
		if err := reg.LoadManifestFile(p); err != nil {
			if i == 0 {
				return nil, nil, err
			}
			reg.AddProblem(fontreg.Problem{Code: "manifest", Message: err.Error()})
		}
		sets = append(sets, FontSet{Dir: filepath.Dir(p), Manifest: m})
	}
	return reg, sets, nil
}

// fontManifestHandler serves the merged manifest the designer loads (FT-01): the same families
// and fingerprints the Go registry uses, with face URLs pointing at fontFileHandler.
func (s *Server) fontManifestHandler(w http.ResponseWriter, _ *http.Request) {
	out := fontManifest{ManifestVersion: "1.0", Fonts: []fontDescriptor{}}
	seen := map[string]bool{}
	for i, set := range s.cfg.FontSets {
		if out.DefaultFamily == "" {
			out.DefaultFamily = set.Manifest.DefaultFamily
		}
		for _, d := range set.Manifest.Fonts {
			if seen[d.Family] {
				continue
			}
			seen[d.Family] = true
			faces := make([]fontFace, 0, len(d.Faces))
			for _, f := range d.Faces {
				if f.File != "" {
					f.URL = "/api/fonts/" + strconv.Itoa(i) + "/" + f.File
				}
				faces = append(faces, f)
			}
			d.Faces = faces
			out.Fonts = append(out.Fonts, d)
		}
	}
	writeJSON(w, http.StatusOK, out)
}

func (s *Server) fontFileHandler(w http.ResponseWriter, r *http.Request) {
	i, err := strconv.Atoi(r.PathValue("set"))
	name := r.PathValue("file")
	if err != nil || i < 0 || i >= len(s.cfg.FontSets) {
		http.NotFound(w, r)
		return
	}
	set := s.cfg.FontSets[i]
	listed := false
	for _, d := range set.Manifest.Fonts {
		for _, f := range d.Faces {
			listed = listed || (f.File == name && !strings.ContainsAny(name, `/\`))
		}
	}
	if !listed {
		http.NotFound(w, r)
		return
	}
	f, err := os.Open(filepath.Join(set.Dir, name))
	if err != nil {
		http.NotFound(w, r)
		return
	}
	defer f.Close()
	st, err := f.Stat()
	if err != nil {
		http.NotFound(w, r)
		return
	}
	ct := "font/otf"
	if strings.HasSuffix(strings.ToLower(name), ".ttf") {
		ct = "font/ttf"
	}
	w.Header().Set("Content-Type", ct)
	w.Header().Set("Cache-Control", "public, max-age=86400")
	http.ServeContent(w, r, name, st.ModTime(), f)
}
