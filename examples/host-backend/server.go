package main

import (
	"bytes"
	"context"
	"embed"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"sort"
	"strings"
	"sync"
	"time"

	_ "github.com/yzrzr/LabelPrintingDesigner/go/cupsprint"
	"github.com/yzrzr/LabelPrintingDesigner/go/fontreg"
	"github.com/yzrzr/LabelPrintingDesigner/go/label"
	"github.com/yzrzr/LabelPrintingDesigner/go/printer"
	"github.com/yzrzr/LabelPrintingDesigner/go/profile"
	_ "github.com/yzrzr/LabelPrintingDesigner/go/tspl"
	_ "github.com/yzrzr/LabelPrintingDesigner/go/winprint"
)

//go:embed library
var libraryFS embed.FS

const (
	maxTemplateBytes = 16 << 20
	maxPreviewPages  = 20
)

var idPattern = regexp.MustCompile(`^[A-Za-z0-9_][A-Za-z0-9_.-]{0,127}$`)

type Config struct {
	DataDir     string
	Fonts       *fontreg.Registry
	FontSets    []FontSet
	Profile     *profile.Profile
	ProfileRef  string
	Transport   string
	PrinterName string
	// LabelprintCLI, when set, sends jobs through `labelprint raw` instead of printer.Open.
	LabelprintCLI string
	// Registry overrides printer.DefaultRegistry (tests).
	Registry *printer.Registry
	// Catalog, when set, replaces the embedded library/catalog.json (tests).
	Catalog []byte
}

type Server struct {
	cfg  Config
	dir  string
	mux  *http.ServeMux
	mu   sync.Mutex
	recs []any
}

func NewServer(cfg Config) (*Server, error) {
	if cfg.Registry == nil {
		cfg.Registry = printer.DefaultRegistry
	}
	dir := filepath.Join(cfg.DataDir, "templates")
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return nil, err
	}
	b, err := libraryFS.ReadFile("library/records.json")
	if err != nil {
		return nil, err
	}
	var recs []any
	if err := json.Unmarshal(b, &recs); err != nil {
		return nil, fmt.Errorf("library/records.json: %w", err)
	}
	s := &Server{cfg: cfg, dir: dir, mux: http.NewServeMux(), recs: recs}
	s.mux.HandleFunc("GET /api/health", s.health)
	s.mux.HandleFunc("GET /api/catalog", s.catalog)
	s.mux.HandleFunc("GET /api/library/{file}", s.libraryTemplate)
	s.mux.HandleFunc("GET /api/templates", s.listTemplates)
	s.mux.HandleFunc("GET /api/templates/{id}", s.getTemplate)
	s.mux.HandleFunc("PUT /api/templates/{id}", s.putTemplate)
	s.mux.HandleFunc("DELETE /api/templates/{id}", s.deleteTemplate)
	s.mux.HandleFunc("GET /api/records", s.records)
	s.mux.HandleFunc("POST /api/print", s.print)
	s.mux.HandleFunc("GET /api/fonts/manifest.json", s.fontManifestHandler)
	s.mux.HandleFunc("GET /api/fonts/{set}/{file}", s.fontFileHandler)
	return s, nil
}

func (s *Server) ServeHTTP(w http.ResponseWriter, r *http.Request) { s.mux.ServeHTTP(w, r) }

func writeJSON(w http.ResponseWriter, code int, v any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(code)
	_ = json.NewEncoder(w).Encode(v)
}

func writeError(w http.ResponseWriter, code int, format string, args ...any) {
	writeJSON(w, code, map[string]string{"error": fmt.Sprintf(format, args...)})
}

func (s *Server) health(w http.ResponseWriter, _ *http.Request) {
	problems := s.cfg.Fonts.Problems
	if problems == nil {
		problems = []fontreg.Problem{}
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"ok":           true,
		"profile":      s.cfg.Profile.ID,
		"fontProblems": problems,
		"send":         s.sendMode(),
	})
}

func (s *Server) sendMode() string {
	if s.cfg.LabelprintCLI != "" {
		return "labelprint"
	}
	return "sdk"
}

// ---------------------------------------------------------------------------
// Shared catalog (TL-01): what the host injects into the designer.

func (s *Server) catalog(w http.ResponseWriter, _ *http.Request) {
	b := s.cfg.Catalog
	if b == nil {
		var err error
		b, err = libraryFS.ReadFile("library/catalog.json")
		if err != nil {
			writeError(w, http.StatusInternalServerError, "%v", err)
			return
		}
	}
	if _, err := label.LoadCatalog(b); err != nil {
		writeError(w, http.StatusUnprocessableEntity, "%v", err)
		return
	}
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.Write([]byte("["))
	w.Write(bytes.TrimSpace(b))
	w.Write([]byte("]"))
}

func (s *Server) libraryTemplate(w http.ResponseWriter, r *http.Request) {
	name := r.PathValue("file")
	if !idPattern.MatchString(strings.TrimSuffix(name, ".json")) || name == "catalog.json" || name == "records.json" {
		writeError(w, http.StatusNotFound, "no library template %q", name)
		return
	}
	b, err := libraryFS.ReadFile("library/" + name)
	if errors.Is(err, fs.ErrNotExist) {
		writeError(w, http.StatusNotFound, "no library template %q", name)
		return
	} else if err != nil {
		writeError(w, http.StatusInternalServerError, "%v", err)
		return
	}
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.Write(b)
}

func (s *Server) records(w http.ResponseWriter, _ *http.Request) {
	writeJSON(w, http.StatusOK, s.recs)
}

// ---------------------------------------------------------------------------
// "我的模板" (TL-12): one JSON file per template id.

type templateInfo struct {
	ID        string          `json:"id"`
	Name      string          `json:"name"`
	UpdatedAt string          `json:"updatedAt,omitempty"`
	Size      *templateSize   `json:"size,omitempty"`
	Origin    json.RawMessage `json:"origin,omitempty"`
}

type templateSize struct {
	Width  float64 `json:"width"`
	Height float64 `json:"height"`
}

type templateHead struct {
	Meta struct {
		ID        string          `json:"id"`
		Name      string          `json:"name"`
		UpdatedAt string          `json:"updatedAt"`
		Origin    json.RawMessage `json:"origin"`
	} `json:"meta"`
	Page templateSize `json:"page"`
}

func infoOf(b []byte, mod time.Time) (templateInfo, error) {
	var h templateHead
	if err := json.Unmarshal(b, &h); err != nil {
		return templateInfo{}, err
	}
	in := templateInfo{ID: h.Meta.ID, Name: h.Meta.Name, UpdatedAt: h.Meta.UpdatedAt, Origin: h.Meta.Origin}
	if in.UpdatedAt == "" && !mod.IsZero() {
		in.UpdatedAt = mod.UTC().Format(time.RFC3339)
	}
	if h.Page.Width > 0 && h.Page.Height > 0 {
		sz := h.Page
		in.Size = &sz
	}
	return in, nil
}

func (s *Server) path(id string) string { return filepath.Join(s.dir, id+".json") }

func (s *Server) listTemplates(w http.ResponseWriter, _ *http.Request) {
	s.mu.Lock()
	defer s.mu.Unlock()
	entries, err := os.ReadDir(s.dir)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "%v", err)
		return
	}
	list := []templateInfo{}
	for _, e := range entries {
		id, ok := strings.CutSuffix(e.Name(), ".json")
		if !ok || e.IsDir() || !idPattern.MatchString(id) {
			continue
		}
		b, err := os.ReadFile(s.path(id))
		if err != nil {
			continue
		}
		var mod time.Time
		if fi, err := e.Info(); err == nil {
			mod = fi.ModTime()
		}
		in, err := infoOf(b, mod)
		if err != nil {
			continue
		}
		in.ID = id
		list = append(list, in)
	}
	sort.Slice(list, func(i, j int) bool { return list[i].UpdatedAt > list[j].UpdatedAt })
	writeJSON(w, http.StatusOK, list)
}

func (s *Server) templateID(w http.ResponseWriter, r *http.Request) (string, bool) {
	id := r.PathValue("id")
	if !idPattern.MatchString(id) {
		writeError(w, http.StatusBadRequest, "invalid template id %q", id)
		return "", false
	}
	return id, true
}

func (s *Server) getTemplate(w http.ResponseWriter, r *http.Request) {
	id, ok := s.templateID(w, r)
	if !ok {
		return
	}
	s.mu.Lock()
	b, err := os.ReadFile(s.path(id))
	s.mu.Unlock()
	if errors.Is(err, fs.ErrNotExist) {
		writeError(w, http.StatusNotFound, "template %s not found", id)
		return
	} else if err != nil {
		writeError(w, http.StatusInternalServerError, "%v", err)
		return
	}
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	w.Write(b)
}

func (s *Server) putTemplate(w http.ResponseWriter, r *http.Request) {
	id, ok := s.templateID(w, r)
	if !ok {
		return
	}
	b, err := io.ReadAll(http.MaxBytesReader(w, r.Body, maxTemplateBytes))
	if err != nil {
		writeError(w, http.StatusRequestEntityTooLarge, "%v", err)
		return
	}
	t, err := label.LoadTemplate(b)
	if err != nil {
		writeError(w, http.StatusUnprocessableEntity, "%v", err)
		return
	}
	if t.Meta.ID != id {
		writeError(w, http.StatusBadRequest, "meta.id %q does not match %q", t.Meta.ID, id)
		return
	}
	in, err := infoOf(b, time.Now())
	if err != nil {
		writeError(w, http.StatusBadRequest, "%v", err)
		return
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	tmp, err := os.CreateTemp(s.dir, ".tmp-*")
	if err == nil {
		_, err = tmp.Write(b)
		if cerr := tmp.Close(); err == nil {
			err = cerr
		}
		if err == nil {
			err = os.Rename(tmp.Name(), s.path(id))
		}
		if err != nil {
			os.Remove(tmp.Name())
		}
	}
	if err != nil {
		writeError(w, http.StatusInternalServerError, "%v", err)
		return
	}
	writeJSON(w, http.StatusOK, in)
}

func (s *Server) deleteTemplate(w http.ResponseWriter, r *http.Request) {
	id, ok := s.templateID(w, r)
	if !ok {
		return
	}
	s.mu.Lock()
	err := os.Remove(s.path(id))
	s.mu.Unlock()
	if err != nil && !errors.Is(err, fs.ErrNotExist) {
		writeError(w, http.StatusInternalServerError, "%v", err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

// ---------------------------------------------------------------------------
// Printing: Go SDK render → TSPL, optionally sent to the printer.

type printRequest struct {
	// TemplateID prints a saved template; Template prints the given (possibly unsaved) one.
	TemplateID string          `json:"templateId"`
	Template   json.RawMessage `json:"template"`
	// Data is the print data (object = one record, array = several); omitted = the sample records.
	Data    json.RawMessage `json:"data"`
	Copies  int             `json:"copies"`
	Send    bool            `json:"send"`
	Printer string          `json:"printer"`
}

type warning struct {
	Code      string `json:"code"`
	Message   string `json:"message"`
	ElementID string `json:"elementId,omitempty"`
}

type sendResult struct {
	Via       string `json:"via"`
	Printer   string `json:"printer"`
	Transport string `json:"transport,omitempty"`
	JobID     string `json:"jobId,omitempty"`
	Output    string `json:"output,omitempty"`
}

type printResponse struct {
	Labels    int         `json:"labels"`
	WidthDots int         `json:"widthDots"`
	Pages     []string    `json:"pages"`
	TSPL      string      `json:"tspl"`
	TSPLBytes int         `json:"tsplBytes"`
	Warnings  []warning   `json:"warnings"`
	Sent      *sendResult `json:"sent,omitempty"`
}

func (s *Server) print(w http.ResponseWriter, r *http.Request) {
	var req printRequest
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, maxTemplateBytes)).Decode(&req); err != nil {
		writeError(w, http.StatusBadRequest, "invalid request: %v", err)
		return
	}
	raw := []byte(req.Template)
	if len(raw) == 0 {
		if !idPattern.MatchString(req.TemplateID) {
			writeError(w, http.StatusBadRequest, "templateId or template is required")
			return
		}
		s.mu.Lock()
		b, err := os.ReadFile(s.path(req.TemplateID))
		s.mu.Unlock()
		if err != nil {
			writeError(w, http.StatusNotFound, "template %s not found", req.TemplateID)
			return
		}
		raw = b
	}
	t, err := label.LoadTemplate(raw)
	if err != nil {
		writeError(w, http.StatusUnprocessableEntity, "%v", err)
		return
	}
	var data any = s.recs
	if len(req.Data) > 0 {
		if data, err = label.DecodeData(req.Data); err != nil {
			writeError(w, http.StatusBadRequest, "%v", err)
			return
		}
	}
	ctx := r.Context()
	res, err := label.Render(t, data, label.Options{Fonts: s.cfg.Fonts, Copies: req.Copies, Context: ctx})
	if err != nil {
		writeError(w, http.StatusUnprocessableEntity, "render: %v", err)
		return
	}
	out := printResponse{Pages: []string{}, Warnings: []warning{}}
	for _, p := range s.cfg.Fonts.Problems {
		out.Warnings = append(out.Warnings, warning{Code: p.Code, Message: p.Message})
	}
	if missing := label.MissingVariables(t, data); len(missing) > 0 {
		out.Warnings = append(out.Warnings, warning{Code: "missing-variables", Message: "缺少变量：" + strings.Join(missing, "、")})
	}
	for _, w := range res.Warnings {
		out.Warnings = append(out.Warnings, warning{Code: w.Code, Message: w.Message, ElementID: w.ElementID})
	}
	for i, p := range res.Pages {
		if p.Bitmap.W > out.WidthDots {
			out.WidthDots = p.Bitmap.W
		}
		if i >= maxPreviewPages {
			continue
		}
		var buf bytes.Buffer
		if err := p.Bitmap.WritePNG(&buf); err == nil {
			out.Pages = append(out.Pages, "data:image/png;base64,"+base64.StdEncoding.EncodeToString(buf.Bytes()))
		}
	}
	job := res.Job("")
	out.Labels = job.Labels()
	tspl, encWarnings, err := printer.EncodeJob(s.cfg.Profile, job, printer.EncodeOptions{Registry: s.cfg.Registry})
	if err != nil {
		writeError(w, http.StatusUnprocessableEntity, "encode: %v", err)
		return
	}
	for _, m := range encWarnings {
		out.Warnings = append(out.Warnings, warning{Code: "printer", Message: m})
	}
	out.TSPL = base64.StdEncoding.EncodeToString(tspl)
	out.TSPLBytes = len(tspl)
	if req.Send {
		sent, err := s.send(ctx, job, tspl, req.Printer)
		if err != nil {
			writeJSON(w, http.StatusBadGateway, map[string]any{"error": "打印失败：" + err.Error(), "result": out})
			return
		}
		out.Sent = sent
	}
	writeJSON(w, http.StatusOK, out)
}

func (s *Server) send(ctx context.Context, job *printer.Job, tspl []byte, name string) (*sendResult, error) {
	if name == "" {
		name = s.cfg.PrinterName
	}
	if cli := s.cfg.LabelprintCLI; cli != "" {
		args := []string{"raw", "--file", "-", "--profile", s.cfg.ProfileRef}
		if name != "" {
			args = append(args, "--printer", name)
		}
		if s.cfg.Transport != "" {
			args = append(args, "--transport", s.cfg.Transport)
		}
		ctx, cancel := context.WithTimeout(ctx, time.Minute)
		defer cancel()
		cmd := exec.CommandContext(ctx, cli, args...)
		cmd.Stdin = bytes.NewReader(tspl)
		outb, err := cmd.CombinedOutput()
		res := &sendResult{Via: "labelprint", Printer: name, Output: strings.TrimSpace(string(outb))}
		if err != nil {
			return nil, fmt.Errorf("%v: %s", err, res.Output)
		}
		return res, nil
	}
	p, err := printer.Open(s.cfg.Profile, printer.Options{Transport: s.cfg.Transport, PrinterName: name, Registry: s.cfg.Registry})
	if err != nil {
		return nil, err
	}
	if p.PrinterName == "" {
		return nil, errors.New("没有打印机名：启动参数 -printer 或请求里的 printer")
	}
	r, err := p.Print(ctx, job)
	if err != nil {
		return nil, err
	}
	return &sendResult{Via: "sdk", Printer: r.Printer, Transport: r.Transport, JobID: r.JobID}, nil
}
