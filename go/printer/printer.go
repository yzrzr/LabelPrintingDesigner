// Package printer turns rendered labels into printer jobs. A printer profile
// selects an Encoder (by language, e.g. "tspl") and a Transport (e.g.
// "winspool-raw", "cups-lp"); both are looked up in a Registry so new
// models or channels plug in without touching rendering.
package printer

import (
	"context"
	"errors"
	"fmt"
	"math"
	"runtime"
	"sort"
	"strings"
	"sync"
	"time"
	"unicode"

	"github.com/yzrzr/LabelPrintingDesigner/go/bitmap"
	"github.com/yzrzr/LabelPrintingDesigner/go/profile"
)

// Media is the label stock description sent with a job.
type Media struct {
	Type     string // gap | blackmark | continuous
	GapMm    float64
	OffsetMm float64
}

// Page is one rendered label printed Copies times (1 = black in Bitmap).
type Page struct {
	Bitmap *bitmap.Mono
	Copies int
}

// Job is a print job: label geometry, print settings and rendered pages.
type Job struct {
	Name     string
	WidthMm  float64
	HeightMm float64
	Media    Media
	// PrintDirection is the template direction (0 or 180).
	PrintDirection int
	// DPI is the template raster DPI. Encoding fails when it disagrees with the profile.
	DPI int
	// Density and Speed override the profile defaults when non-nil.
	Density *int
	Speed   *float64
	Pages   []Page
	// TemplateID and TemplateVersion are used for logging only.
	TemplateID, TemplateVersion string
}

// Labels returns the number of physical labels (pages × copies).
// A copy count below 1 counts as 1. The sum is accumulated in int64; a sum
// that does not fit returns ErrLimitExceeded so a wrapped negative count
// cannot pass a later limit check.
//
// The (int, error) result is the pre-v1 form of this method. The module is
// still untagged v0; this signature is the one a later v1 tag will keep.
// Callers must handle the error.
func (j *Job) Labels() (int, error) {
	var n int64
	for _, p := range j.Pages {
		c := int64(p.Copies)
		if c < 1 {
			c = 1
		}
		if n > math.MaxInt64-c {
			return 0, fmt.Errorf("printer: label count overflows: %w", ErrLimitExceeded)
		}
		n += c
	}
	if n > int64(math.MaxInt) {
		return 0, fmt.Errorf("printer: label count overflows: %w", ErrLimitExceeded)
	}
	return int(n), nil
}

// Encoder converts a job into printer instructions. Warnings report
// adjustments such as settings clamped to the profile's ranges.
type Encoder interface {
	Encode(job *Job, prof *profile.Profile) (data []byte, warnings []string, err error)
}

// Payload is what a transport sends. Data is set for instruction-based
// transports; Job (with bitmaps) is available for bitmap transports such as a
// future GDI channel, which skip the encoder.
type Payload struct {
	Data []byte
	Job  *Job
}

// PrinterInfo describes an installed printer or queue.
type PrinterInfo struct {
	Name    string `json:"name"`
	Default bool   `json:"default,omitempty"`
	Port    string `json:"port,omitempty"`
	Driver  string `json:"driver,omitempty"`
	Device  string `json:"device,omitempty"`
	Status  string `json:"status,omitempty"`
}

// Transport delivers payloads to a printer.
type Transport interface {
	Name() string
	// Available returns nil when the transport works on this platform.
	Available() error
	// NeedsEncoder is false for transports that consume bitmaps directly.
	NeedsEncoder() bool
	Send(ctx context.Context, printerName, jobName string, p Payload) (jobID string, err error)
	List(ctx context.Context) ([]PrinterInfo, error)
}

var (
	ErrPrinterNotFound = errors.New("printer not found")
	ErrPrinterOffline  = errors.New("printer is offline")
	ErrUnavailable     = errors.New("transport not available on this platform")
	// ErrLimitExceeded is wrapped when a job has more labels than the limit.
	// label.ErrLimitExceeded is this same value. The job is not truncated.
	ErrLimitExceeded = errors.New("batch limit exceeded")
)

// DefaultMaxLabels is the per-job label cap, including copies, when
// Options.MaxLabels or EncodeOptions.MaxLabels is less than 1 (layout-rules §11).
// A positive value overrides it and may be above or below this default.
// Exceeding the cap returns ErrLimitExceeded.
const DefaultMaxLabels = 100

// Registry maps languages to encoders and names to transports.
type Registry struct {
	mu         sync.RWMutex
	encoders   map[string]Encoder
	transports map[string]Transport
}

func NewRegistry() *Registry {
	return &Registry{encoders: map[string]Encoder{}, transports: map[string]Transport{}}
}

// DefaultRegistry is populated by the tspl, winprint and cupsprint packages.
var DefaultRegistry = NewRegistry()

func (r *Registry) RegisterEncoder(language string, e Encoder) {
	r.mu.Lock()
	r.encoders[language] = e
	r.mu.Unlock()
}

func (r *Registry) RegisterTransport(t Transport) {
	r.mu.Lock()
	r.transports[t.Name()] = t
	r.mu.Unlock()
}

func (r *Registry) Encoder(language string) (Encoder, error) {
	r.mu.RLock()
	defer r.mu.RUnlock()
	if e, ok := r.encoders[language]; ok {
		return e, nil
	}
	return nil, fmt.Errorf("printer: no encoder registered for language %q", language)
}

func (r *Registry) Transport(name string) (Transport, error) {
	r.mu.RLock()
	defer r.mu.RUnlock()
	if t, ok := r.transports[name]; ok {
		return t, nil
	}
	return nil, fmt.Errorf("printer: no transport registered as %q", name)
}

// Transports lists registered transport names.
func (r *Registry) Transports() []string {
	r.mu.RLock()
	defer r.mu.RUnlock()
	var out []string
	for k := range r.transports {
		out = append(out, k)
	}
	sort.Strings(out)
	return out
}

// platformPreference orders transports tried when the requested one is not
// available on this OS (production: winspool-raw on Windows; testing:
// cups-lp on macOS/Linux).
var platformPreference = []string{"winspool-raw", "cups-lp"}

// PickTransport returns the requested transport if available here, otherwise
// the first available transport in platform preference order.
func (r *Registry) PickTransport(requested string) (Transport, error) {
	if requested != "" {
		t, err := r.Transport(requested)
		if err == nil && t.Available() == nil {
			return t, nil
		}
	}
	for _, name := range platformPreference {
		if t, err := r.Transport(name); err == nil && t.Available() == nil {
			return t, nil
		}
	}
	return nil, fmt.Errorf("printer: no usable transport on %s (requested %q): %w", runtime.GOOS, requested, ErrUnavailable)
}

// LogEntry is one print log record (requirements 3.8).
type LogEntry struct {
	Time            time.Time `json:"time"`
	JobID           string    `json:"jobId,omitempty"`
	JobName         string    `json:"jobName"`
	TemplateID      string    `json:"templateId,omitempty"`
	TemplateVersion string    `json:"templateVersion,omitempty"`
	Profile         string    `json:"profile"`
	Printer         string    `json:"printer"`
	Transport       string    `json:"transport"`
	Labels          int       `json:"labels"`
	Bytes           int       `json:"bytes"`
	DurationMs      float64   `json:"durationMs"`
	Result          string    `json:"result"`
	Error           string    `json:"error,omitempty"`
	Warnings        []string  `json:"warnings,omitempty"`
}

// Options configures Open.
type Options struct {
	// Transport overrides profile.transport ("" = profile value, falling back
	// to the platform transport when unavailable here).
	Transport string
	// PrinterName overrides the profile's printer/queue name.
	PrinterName string
	Registry    *Registry
	// MaxLabels bounds labels per job (≤ 0 = DefaultMaxLabels).
	MaxLabels int
	// Log receives one entry per job.
	Log func(LogEntry)
}

// Printer is an opened printer: profile + encoder + transport.
type Printer struct {
	Profile     *profile.Profile
	Encoder     Encoder
	Transport   Transport
	PrinterName string
	opt         Options
}

// Open selects the encoder and transport for a profile.
func Open(prof *profile.Profile, opt Options) (*Printer, error) {
	reg := opt.Registry
	if reg == nil {
		reg = DefaultRegistry
	}
	if opt.MaxLabels <= 0 {
		opt.MaxLabels = DefaultMaxLabels
	}
	want := opt.Transport
	if want == "" {
		want = prof.Transport
	}
	var t Transport
	var err error
	if opt.Transport != "" {
		t, err = reg.Transport(opt.Transport)
		if err == nil {
			err = t.Available()
		}
	} else {
		t, err = reg.PickTransport(want)
	}
	if err != nil {
		return nil, err
	}
	p := &Printer{Profile: prof, Transport: t, opt: opt}
	if t.NeedsEncoder() {
		if p.Encoder, err = reg.Encoder(prof.Language); err != nil {
			return nil, err
		}
	}
	name := opt.PrinterName
	if name == "" {
		name = prof.PrinterName(t.Name())
	}
	if name == "" {
		name = prof.WindowsPrinterName
	}
	if name != "" {
		ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
		if list, err := t.List(ctx); err == nil {
			if m, ok := MatchPrinter(list, name); ok {
				name = m
			}
		}
		cancel()
	}
	p.PrinterName = name
	return p, nil
}

// MatchPrinter finds want in list: an exact name first, then a unique
// printer whose name matches ignoring case and punctuation (CUPS turns
// "4BARCODE 3B-T362U" into queue names like "_4BARCODE_3B_T362U" or
// "4BARCODE_3B_T362U_PC").
func MatchPrinter(list []PrinterInfo, want string) (string, bool) {
	for _, p := range list {
		if p.Name == want {
			return p.Name, true
		}
	}
	w := normalizeName(want)
	if w == "" {
		return "", false
	}
	var equal, contains []string
	for _, p := range list {
		n := normalizeName(p.Name)
		switch {
		case n == w:
			equal = append(equal, p.Name)
		case strings.Contains(n, w):
			contains = append(contains, p.Name)
		}
	}
	if len(equal) == 1 {
		return equal[0], true
	}
	if len(equal) == 0 && len(contains) == 1 {
		return contains[0], true
	}
	return "", false
}

func normalizeName(s string) string {
	var b strings.Builder
	for _, r := range strings.ToLower(s) {
		if unicode.IsLetter(r) || unicode.IsDigit(r) {
			b.WriteRune(r)
		}
	}
	return b.String()
}

// Result describes a submitted job.
type Result struct {
	JobID     string
	Printer   string
	Transport string
	Bytes     int
	Labels    int
	Duration  time.Duration
	Warnings  []string
}

// EncodeOptions configures EncodeJob. The zero value uses DefaultRegistry
// and the same DefaultMaxLabels limit as Open.
type EncodeOptions struct {
	// Registry selects the encoder (nil = DefaultRegistry).
	Registry *Registry
	// MaxLabels bounds labels per job (≤ 0 = DefaultMaxLabels).
	MaxLabels int
}

// EncodeJob encodes a job for a profile without opening a transport, so a
// host can produce TSPL on a machine that has no lp/winspool. It applies the
// same label limit and print-width warning as Printer.Encode. The language
// encoder (tspl.Encode) does not apply that business cap; hosts should call
// EncodeJob or Print rather than the encoder directly.
func EncodeJob(prof *profile.Profile, job *Job, opt EncodeOptions) ([]byte, []string, error) {
	if prof == nil {
		return nil, nil, errors.New("printer: profile is nil")
	}
	reg := opt.Registry
	if reg == nil {
		reg = DefaultRegistry
	}
	enc, err := reg.Encoder(prof.Language)
	if err != nil {
		return nil, nil, err
	}
	return encodeWith(enc, prof, job, opt.MaxLabels)
}

// Encode returns the instruction bytes for a job without sending it.
func (p *Printer) Encode(job *Job) ([]byte, []string, error) {
	if p.Encoder == nil {
		return nil, nil, fmt.Errorf("printer: transport %s has no encoder", p.Transport.Name())
	}
	return encodeWith(p.Encoder, p.Profile, job, p.opt.MaxLabels)
}

func encodeWith(enc Encoder, prof *profile.Profile, job *Job, maxLabels int) ([]byte, []string, error) {
	if job == nil {
		return nil, nil, errors.New("printer: job is nil")
	}
	if maxLabels <= 0 {
		maxLabels = DefaultMaxLabels
	}
	if job.DPI != 0 && prof.DPI != 0 && job.DPI != prof.DPI {
		return nil, nil, fmt.Errorf("printer: template is %d DPI, profile %s is %d DPI", job.DPI, prof.ID, prof.DPI)
	}
	n, err := job.Labels()
	if err != nil {
		return nil, nil, err
	}
	if n > maxLabels {
		return nil, nil, fmt.Errorf("printer: job has %d labels, limit is %d: %w", n, maxLabels, ErrLimitExceeded)
	}
	for _, pg := range job.Pages {
		c := pg.Copies
		if c < 1 {
			c = 1
		}
		if c > maxLabels {
			return nil, nil, fmt.Errorf("printer: page has %d copies, limit is %d: %w", c, maxLabels, ErrLimitExceeded)
		}
		if pg.Bitmap == nil {
			return nil, nil, errors.New("printer: page bitmap is nil")
		}
	}
	var warnings []string
	if mw := prof.MaxPrintWidthDots; mw > 0 {
		for _, pg := range job.Pages {
			if w := pg.Bitmap.W + max(0, prof.OriginOffsetDots.X); w > mw {
				warnings = append(warnings, fmt.Sprintf("label is %d dots wide, printer prints at most %d", w, mw))
				break
			}
		}
	}
	data, encWarnings, err := enc.Encode(job, prof)
	return data, append(warnings, encWarnings...), err
}

// Print encodes and sends a job.
func (p *Printer) Print(ctx context.Context, job *Job) (*Result, error) {
	if job == nil {
		return nil, errors.New("printer: job is nil")
	}
	if ctx == nil {
		ctx = context.Background()
	}
	n, err := job.Labels()
	if err != nil {
		return nil, err
	}
	maxLabels := p.opt.MaxLabels
	if maxLabels <= 0 {
		maxLabels = DefaultMaxLabels
	}
	if n > maxLabels {
		return nil, fmt.Errorf("printer: job has %d labels, limit is %d: %w", n, maxLabels, ErrLimitExceeded)
	}
	start := time.Now()
	res := &Result{Printer: p.PrinterName, Transport: p.Transport.Name(), Labels: n}
	var data []byte
	if p.Transport.NeedsEncoder() {
		data, res.Warnings, err = p.Encode(job)
	}
	if err == nil {
		res.Bytes = len(data)
		res.JobID, err = p.Transport.Send(ctx, p.PrinterName, job.Name, Payload{Data: data, Job: job})
	}
	res.Duration = time.Since(start)
	p.log(job.Name, job.TemplateID, job.TemplateVersion, res, err)
	if err != nil {
		return res, err
	}
	return res, nil
}

// SendRaw sends ready-made instructions (e.g. a .tspl file) unchanged.
func (p *Printer) SendRaw(ctx context.Context, jobName string, data []byte) (*Result, error) {
	start := time.Now()
	res := &Result{Printer: p.PrinterName, Transport: p.Transport.Name(), Bytes: len(data)}
	var err error
	res.JobID, err = p.Transport.Send(ctx, p.PrinterName, jobName, Payload{Data: data})
	res.Duration = time.Since(start)
	p.log(jobName, "", "", res, err)
	return res, err
}

func (p *Printer) log(name, tplID, tplVer string, res *Result, err error) {
	if p.opt.Log == nil {
		return
	}
	e := LogEntry{
		Time: time.Now(), JobID: res.JobID, JobName: name, TemplateID: tplID, TemplateVersion: tplVer,
		Profile: p.Profile.ID, Printer: res.Printer, Transport: res.Transport, Labels: res.Labels,
		Bytes: res.Bytes, DurationMs: float64(res.Duration.Microseconds()) / 1000, Result: "ok", Warnings: res.Warnings,
	}
	if err != nil {
		e.Result, e.Error = "error", err.Error()
	}
	p.opt.Log(e)
}
