// Package printer turns rendered labels into printer jobs. A printer profile
// selects an Encoder (by language, e.g. "tspl") and a Transport (e.g.
// "winspool-raw", "cups-lp"); both are looked up in a Registry so new
// models or channels plug in without touching rendering.
package printer

import (
	"context"
	"errors"
	"fmt"
	"runtime"
	"sort"
	"sync"
	"time"

	"corp.internal/labelkit/profile"
	"corp.internal/labelkit/render"
	"corp.internal/labelkit/template"
)

// Media is the label stock description sent with a job.
type Media struct {
	Type     string // gap | blackmark | continuous
	GapMm    float64
	OffsetMm float64
}

// Job is a print job: label geometry, print settings and rendered pages.
type Job struct {
	Name     string
	WidthMm  float64
	HeightMm float64
	Media    Media
	// PrintDirection is the template direction (0 or 180).
	PrintDirection int
	// Density and Speed override the profile defaults when non-nil.
	Density *int
	Speed   *float64
	Pages   []render.Page
	// TemplateID and TemplateVersion are used for logging only.
	TemplateID, TemplateVersion string
}

// Labels returns the number of physical labels (pages × copies).
func (j *Job) Labels() int {
	n := 0
	for _, p := range j.Pages {
		c := p.Copies
		if c < 1 {
			c = 1
		}
		n += c
	}
	return n
}

// JobFromTemplate builds a job from a template and its rendered pages.
func JobFromTemplate(t *template.Template, pages []render.Page, name string) *Job {
	j := &Job{
		Name:            name,
		WidthMm:         t.Page.Width,
		HeightMm:        t.Page.Height,
		Media:           Media{Type: t.MediaType(), GapMm: t.GapMm(), OffsetMm: t.Page.Media.Offset},
		PrintDirection:  t.Page.PrintDirection,
		Density:         t.PrintProfile.Density,
		Speed:           t.PrintProfile.Speed,
		Pages:           pages,
		TemplateID:      t.Meta.ID,
		TemplateVersion: t.Meta.Version,
	}
	if j.Name == "" {
		j.Name = t.Meta.Name
	}
	return j
}

// Encoder converts a job into printer instructions.
type Encoder interface {
	Encode(job *Job, prof *profile.Profile) ([]byte, error)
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
)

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
	// MaxLabels bounds labels per job (default 500).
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
		opt.MaxLabels = 500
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
	p.PrinterName = opt.PrinterName
	if p.PrinterName == "" {
		p.PrinterName = prof.PrinterName(t.Name())
	}
	return p, nil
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

// Encode returns the instruction bytes for a job without sending it.
func (p *Printer) Encode(job *Job) ([]byte, []string, error) {
	if p.Encoder == nil {
		return nil, nil, fmt.Errorf("printer: transport %s has no encoder", p.Transport.Name())
	}
	if n := job.Labels(); n > p.opt.MaxLabels {
		return nil, nil, fmt.Errorf("printer: job has %d labels, limit is %d", n, p.opt.MaxLabels)
	}
	var warnings []string
	if mw := p.Profile.MaxPrintWidthDots; mw > 0 {
		for _, pg := range job.Pages {
			if w := pg.Bitmap.W + max(0, p.Profile.OriginOffsetDots.X); w > mw {
				warnings = append(warnings, fmt.Sprintf("label is %d dots wide, printer prints at most %d", w, mw))
				break
			}
		}
	}
	data, err := p.Encoder.Encode(job, p.Profile)
	return data, warnings, err
}

// Print encodes and sends a job.
func (p *Printer) Print(ctx context.Context, job *Job) (*Result, error) {
	start := time.Now()
	res := &Result{Printer: p.PrinterName, Transport: p.Transport.Name(), Labels: job.Labels()}
	var data []byte
	var err error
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
