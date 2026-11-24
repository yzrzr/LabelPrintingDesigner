package main

import (
	"bytes"
	"context"
	"crypto/subtle"
	"embed"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"log"
	"mime"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"sort"
	"strconv"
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
	// Token is the bearer secret. Empty rejects every authenticated call.
	Token string
	// AllowedHosts is the Host header whitelist (host:port).
	AllowedHosts []string
	// AllowOrigins is the Origin whitelist. An absent Origin is allowed.
	AllowOrigins []string
	// Printers is the request `printer` whitelist. Empty ignores a client-supplied name.
	Printers []string
}

type Server struct {
	cfg      Config
	dir      string
	mux      *http.ServeMux
	mu       sync.Mutex
	recs     []any
	printSem chan struct{}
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
	s := &Server{cfg: cfg, dir: dir, mux: http.NewServeMux(), recs: recs, printSem: make(chan struct{}, 2)}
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
	s.mux.HandleFunc("GET /api/fonts/{set}/{sha}/{file}", s.fontFileHandler)
	return s, nil
}

func (s *Server) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	if !headerAllowed(r.Host, s.cfg.AllowedHosts) {
		writeError(w, http.StatusForbidden, "host not allowed")
		return
	}
	if !originAllowed(r.Header.Get("Origin"), s.cfg.AllowOrigins) {
		writeError(w, http.StatusForbidden, "origin not allowed")
		return
	}
	if r.Method == http.MethodPost || r.Method == http.MethodPut {
		media, _, err := mime.ParseMediaType(r.Header.Get("Content-Type"))
		if err != nil || media != "application/json" {
			writeError(w, http.StatusUnsupportedMediaType, "Content-Type must be application/json")
			return
		}
	}
	if r.Method == http.MethodGet && r.URL.Path == "/api/health" && !s.authorized(r) {
		writeJSON(w, http.StatusOK, map[string]bool{"ok": true})
		return
	}
	if !s.authorized(r) {
		w.Header().Set("WWW-Authenticate", "Bearer")
		writeError(w, http.StatusUnauthorized, "unauthorized")
		return
	}
	s.mux.ServeHTTP(w, r)
}

func headerAllowed(value string, allow []string) bool {
	for _, a := range allow {
		if strings.EqualFold(value, a) {
			return true
		}
	}
	return false
}

func originAllowed(origin string, allow []string) bool {
	if origin == "" {
		return true
	}
	return headerAllowed(origin, allow)
}

func (s *Server) authorized(r *http.Request) bool {
	if s.cfg.Token == "" {
		return false
	}
	h := r.Header.Get("Authorization")
	const prefix = "Bearer "
	if len(h) < len(prefix) || !strings.EqualFold(h[:len(prefix)], prefix) {
		return false
	}
	tok := h[len(prefix):]
	if len(tok) != len(s.cfg.Token) {
		return false
	}
	return subtle.ConstantTimeCompare([]byte(tok), []byte(s.cfg.Token)) == 1
}

func writeJSON(w http.ResponseWriter, code int, v any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(code)
	_ = json.NewEncoder(w).Encode(v)
}

func writeError(w http.ResponseWriter, code int, format string, args ...any) {
	writeJSON(w, code, map[string]string{"error": fmt.Sprintf(format, args...)})
}

// writeOpErr hides filesystem paths. Validation messages stay with the caller.
func writeOpErr(w http.ResponseWriter, err error) {
	var pe *os.PathError
	if errors.As(err, &pe) {
		log.Printf("internal: %v", err)
		writeError(w, http.StatusInternalServerError, "内部错误")
		return
	}
	writeError(w, http.StatusInternalServerError, "%v", err)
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
			writeOpErr(w, err)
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
		writeOpErr(w, err)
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
		writeOpErr(w, err)
		return
	}
	list := []templateInfo{}
	for _, e := range entries {
		id, ok := strings.CutSuffix(e.Name(), ".json")
		if !ok || e.IsDir() {
			continue
		}
		if canon, ok := canonicalID(id); !ok || canon != id {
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
	id, ok := canonicalID(r.PathValue("id"))
	if !ok {
		writeError(w, http.StatusBadRequest, "invalid template id %q", r.PathValue("id"))
		return "", false
	}
	return id, true
}

// canonicalID lowercases the id and rejects traversal and Windows reserved device names.
func canonicalID(id string) (string, bool) {
	if !idPattern.MatchString(id) || !filepath.IsLocal(id) {
		return "", false
	}
	id = strings.ToLower(id)
	stem := id
	if i := strings.IndexByte(id, '.'); i >= 0 {
		stem = id[:i]
	}
	if _, bad := reservedStem[stem]; bad {
		return "", false
	}
	return id, true
}

var reservedStem = func() map[string]struct{} {
	m := map[string]struct{}{"con": {}, "prn": {}, "aux": {}, "nul": {}}
	for i := 1; i <= 9; i++ {
		n := strconv.Itoa(i)
		m["com"+n] = struct{}{}
		m["lpt"+n] = struct{}{}
	}
	return m
}()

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
		writeOpErr(w, err)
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
	if !strings.EqualFold(t.Meta.ID, id) {
		writeError(w, http.StatusBadRequest, "meta.id %q does not match %q", t.Meta.ID, id)
		return
	}
	if t.Meta.ID != id {
		rewritten, rerr := withMetaID(b, id)
		if rerr != nil {
			writeError(w, http.StatusBadRequest, "%v", rerr)
			return
		}
		b = rewritten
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
		writeOpErr(w, err)
		return
	}
	writeJSON(w, http.StatusOK, in)
}

func withMetaID(b []byte, id string) ([]byte, error) {
	var m map[string]any
	if err := json.Unmarshal(b, &m); err != nil {
		return nil, err
	}
	meta, _ := m["meta"].(map[string]any)
	if meta == nil {
		return nil, errors.New("missing meta")
	}
	meta["id"] = id
	return json.Marshal(m)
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
		writeOpErr(w, err)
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
	select {
	case s.printSem <- struct{}{}:
		defer func() { <-s.printSem }()
	default:
		writeError(w, http.StatusServiceUnavailable, "too many print jobs")
		return
	}
	var req printRequest
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, maxTemplateBytes)).Decode(&req); err != nil {
		writeError(w, http.StatusBadRequest, "invalid request: %v", err)
		return
	}
	raw := []byte(req.Template)
	if len(raw) == 0 {
		id, ok := canonicalID(req.TemplateID)
		if !ok {
			writeError(w, http.StatusBadRequest, "templateId or template is required")
			return
		}
		req.TemplateID = id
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
	limits := label.Limits{MaxLabels: label.DefaultMaxLabels, MaxRowsPerList: 200}
	ctx := r.Context()
	res, err := label.Render(t, data, label.Options{
		Fonts:   s.cfg.Fonts,
		Copies:  req.Copies,
		Context: ctx,
		Limits:  limits,
	})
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
	labels, err := job.Labels()
	if err != nil {
		writeError(w, http.StatusUnprocessableEntity, "labels: %v", err)
		return
	}
	out.Labels = labels
	tspl, encWarnings, err := printer.EncodeJob(s.cfg.Profile, job, printer.EncodeOptions{Registry: s.cfg.Registry, MaxLabels: limits.MaxLabels})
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
		name, err := s.printerName(req.Printer)
		if err != nil {
			writeError(w, http.StatusForbidden, "%s", err.Error())
			return
		}
		sent, err := s.send(ctx, job, tspl, name, limits.MaxLabels)
		if err != nil {
			log.Printf("print send: %v", err)
			writeJSON(w, http.StatusBadGateway, map[string]any{"error": "打印失败", "result": out})
			return
		}
		out.Sent = sent
	}
	writeJSON(w, http.StatusOK, out)
}

// printerName returns the queue to use. An empty whitelist ignores a client-supplied name.
func (s *Server) printerName(requested string) (string, error) {
	if len(s.cfg.Printers) == 0 {
		return s.cfg.PrinterName, nil
	}
	name := requested
	if name == "" {
		name = s.cfg.PrinterName
	}
	for _, p := range s.cfg.Printers {
		if p == name {
			return name, nil
		}
	}
	return "", fmt.Errorf("printer %q is not allowed", requested)
}

func (s *Server) send(ctx context.Context, job *printer.Job, tspl []byte, name string, maxLabels int) (*sendResult, error) {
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
		if err != nil {
			log.Printf("labelprint: %v: %s", err, bytes.TrimSpace(outb))
			return nil, errors.New("打印失败")
		}
		return &sendResult{Via: "labelprint", Printer: name}, nil
	}
	p, err := printer.Open(s.cfg.Profile, printer.Options{Transport: s.cfg.Transport, PrinterName: name, Registry: s.cfg.Registry, MaxLabels: maxLabels})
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
