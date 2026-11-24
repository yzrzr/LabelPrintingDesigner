package printer

import (
	"context"
	"errors"
	"fmt"
	"strings"
	"testing"

	"github.com/yzrzr/LabelPrintingDesigner/go/bitmap"
	"github.com/yzrzr/LabelPrintingDesigner/go/profile"
)

type fakeEncoder struct{}

func (fakeEncoder) Encode(job *Job, _ *profile.Profile) ([]byte, []string, error) {
	n, err := job.Labels()
	if err != nil {
		return nil, nil, err
	}
	return []byte(fmt.Sprintf("labels=%d", n)), []string{"enc"}, nil
}

type fakeTransport struct {
	name      string
	available bool
	printers  []PrinterInfo
	sent      []string
}

func (f *fakeTransport) Name() string       { return f.name }
func (f *fakeTransport) NeedsEncoder() bool { return true }
func (f *fakeTransport) Available() error {
	if !f.available {
		return ErrUnavailable
	}
	return nil
}
func (f *fakeTransport) Send(_ context.Context, printer, job string, p Payload) (string, error) {
	f.sent = append(f.sent, printer+"|"+job+"|"+string(p.Data))
	return "42", nil
}
func (f *fakeTransport) List(context.Context) ([]PrinterInfo, error) { return f.printers, nil }

func prof(t *testing.T) *profile.Profile {
	p, err := profile.Builtin("4barcode-3b-t362u")
	if err != nil {
		t.Fatal(err)
	}
	return p
}

func TestOpenPicksPlatformTransportAndMatchesQueue(t *testing.T) {
	reg := NewRegistry()
	reg.RegisterEncoder("tspl", fakeEncoder{})
	reg.RegisterTransport(&fakeTransport{name: "winspool-raw"})
	cups := &fakeTransport{name: "cups-lp", available: true, printers: []PrinterInfo{
		{Name: "Office_Laser"}, {Name: "_4BARCODE_3B_T362U_DESKTOP"},
	}}
	reg.RegisterTransport(cups)

	var logs []LogEntry
	p, err := Open(prof(t), Options{Registry: reg, Log: func(e LogEntry) { logs = append(logs, e) }})
	if err != nil {
		t.Fatal(err)
	}
	if p.Transport.Name() != "cups-lp" || p.PrinterName != "_4BARCODE_3B_T362U_DESKTOP" {
		t.Fatalf("got %s / %q", p.Transport.Name(), p.PrinterName)
	}
	job := &Job{Name: "j", WidthMm: 60, HeightMm: 40, Pages: []Page{{Bitmap: bitmap.New(480, 320), Copies: 2}, {Bitmap: bitmap.New(480, 320)}}}
	res, err := p.Print(context.Background(), job)
	if err != nil {
		t.Fatal(err)
	}
	if res.JobID != "42" || res.Labels != 3 || len(cups.sent) != 1 || cups.sent[0] != "_4BARCODE_3B_T362U_DESKTOP|j|labels=3" {
		t.Fatalf("res=%+v sent=%v", res, cups.sent)
	}
	if len(logs) != 1 || logs[0].Result != "ok" || logs[0].Labels != 3 || logs[0].Warnings[0] != "enc" {
		t.Fatalf("logs=%+v", logs)
	}
}

func TestExplicitUnavailableTransportFails(t *testing.T) {
	reg := NewRegistry()
	reg.RegisterEncoder("tspl", fakeEncoder{})
	reg.RegisterTransport(&fakeTransport{name: "winspool-raw"})
	if _, err := Open(prof(t), Options{Registry: reg, Transport: "winspool-raw"}); !errors.Is(err, ErrUnavailable) {
		t.Fatalf("err = %v", err)
	}
	if _, err := Open(prof(t), Options{Registry: reg}); !errors.Is(err, ErrUnavailable) {
		t.Fatalf("err = %v", err)
	}
}

func TestLimitsAndWidthWarning(t *testing.T) {
	reg := NewRegistry()
	reg.RegisterEncoder("tspl", fakeEncoder{})
	reg.RegisterTransport(&fakeTransport{name: "winspool-raw", available: true})
	p, err := Open(prof(t), Options{Registry: reg, MaxLabels: 2, PrinterName: "X"})
	if err != nil {
		t.Fatal(err)
	}
	if _, _, err := p.Encode(&Job{Pages: []Page{{Bitmap: bitmap.New(8, 8), Copies: 3}}}); err == nil {
		t.Error("expected label limit error")
	}
	_, w, err := p.Encode(&Job{Pages: []Page{{Bitmap: bitmap.New(640, 8)}}})
	if err != nil || len(w) != 2 {
		t.Errorf("warnings = %v, err = %v (want width warning + encoder warning)", w, err)
	}
}

func TestEncodeJobWithoutTransport(t *testing.T) {
	reg := NewRegistry()
	reg.RegisterEncoder("tspl", fakeEncoder{})
	p := prof(t)
	data, w, err := EncodeJob(p, &Job{Pages: []Page{{Bitmap: bitmap.New(480, 320)}}}, EncodeOptions{Registry: reg})
	if err != nil || string(data) != "labels=1" || len(w) != 1 || w[0] != "enc" {
		t.Fatalf("data=%q warnings=%v err=%v", data, w, err)
	}
	_, w, err = EncodeJob(p, &Job{Pages: []Page{{Bitmap: bitmap.New(640, 8)}}}, EncodeOptions{Registry: reg})
	if err != nil || len(w) != 2 || w[0] == "enc" {
		t.Fatalf("width warning missing: %v %v", w, err)
	}
	if _, _, err := EncodeJob(p, &Job{Pages: []Page{{Bitmap: bitmap.New(8, 8), Copies: 100}}}, EncodeOptions{Registry: reg}); err != nil {
		t.Fatal(err)
	}
	if _, _, err := EncodeJob(p, &Job{Pages: []Page{{Bitmap: bitmap.New(8, 8), Copies: 101}}}, EncodeOptions{Registry: reg}); err == nil {
		t.Fatal("expected the default 100-label limit")
	}
	if _, _, err := EncodeJob(p, &Job{Pages: []Page{{Bitmap: bitmap.New(8, 8), Copies: 9}}}, EncodeOptions{Registry: reg, MaxLabels: 9}); err != nil {
		t.Fatal(err)
	}
	if _, _, err := EncodeJob(p, &Job{Pages: []Page{{Bitmap: bitmap.New(8, 8), Copies: 101}}}, EncodeOptions{Registry: reg, MaxLabels: 150}); err != nil {
		t.Fatal(err)
	}
	if data, _, err := EncodeJob(p, &Job{Pages: []Page{{Bitmap: bitmap.New(8, 8), Copies: 151}}}, EncodeOptions{Registry: reg, MaxLabels: 150}); data != nil || !errors.Is(err, ErrLimitExceeded) {
		t.Fatalf("151 with limit 150: data=%v err=%v", data, err)
	}
	if _, _, err := EncodeJob(p, &Job{Pages: []Page{{Bitmap: bitmap.New(8, 8), Copies: 101}}}, EncodeOptions{Registry: reg, MaxLabels: 0}); !errors.Is(err, ErrLimitExceeded) {
		t.Fatalf("explicit 0 uses the default 100: err=%v", err)
	}
	if _, _, err := EncodeJob(p, &Job{Pages: []Page{{Bitmap: bitmap.New(8, 8), Copies: 1}}}, EncodeOptions{Registry: reg, MaxLabels: -5}); err != nil {
		t.Fatalf("negative limit: err=%v", err)
	}
	if data, _, err := EncodeJob(p, &Job{Pages: []Page{{Bitmap: bitmap.New(8, 8), Copies: 101}}}, EncodeOptions{Registry: reg, MaxLabels: -5}); data != nil || !errors.Is(err, ErrLimitExceeded) {
		t.Fatalf("negative limit uses the default 100: data=%v err=%v", data, err)
	}
	if _, _, err := EncodeJob(p, &Job{}, EncodeOptions{}); err == nil {
		t.Fatal("nil registry must not invent an encoder when tspl is not imported")
	}
}

func TestMatchPrinter(t *testing.T) {
	list := []PrinterInfo{{Name: "4BARCODE 3B-T362U"}, {Name: "4BARCODE_3B_T362U"}, {Name: "Other"}}
	if m, ok := MatchPrinter(list, "4BARCODE 3B-T362U"); !ok || m != "4BARCODE 3B-T362U" {
		t.Errorf("exact: %q %v", m, ok)
	}
	if _, ok := MatchPrinter(list, "4barcode-3b t362u"); ok {
		t.Error("ambiguous normalized match must fail")
	}
	if m, ok := MatchPrinter(list[1:], "4BARCODE 3B-T362U"); !ok || m != "4BARCODE_3B_T362U" {
		t.Errorf("normalized: %q %v", m, ok)
	}
	if _, ok := MatchPrinter(list, "Zebra"); ok {
		t.Error("unexpected match")
	}
}

func TestDPIMismatchAndNilJob(t *testing.T) {
	reg := NewRegistry()
	reg.RegisterEncoder("tspl", fakeEncoder{})
	p := prof(t)
	_, _, err := EncodeJob(p, &Job{DPI: 300, Pages: []Page{{Bitmap: bitmap.New(8, 8)}}}, EncodeOptions{Registry: reg})
	if err == nil || !strings.Contains(err.Error(), "DPI") {
		t.Fatalf("dpi err = %v", err)
	}
	if _, _, err := EncodeJob(p, &Job{DPI: p.DPI, Pages: []Page{{Bitmap: bitmap.New(8, 8)}}}, EncodeOptions{Registry: reg}); err != nil {
		t.Fatal(err)
	}
	_, _, err = EncodeJob(p, nil, EncodeOptions{Registry: reg})
	if err == nil {
		t.Fatal("nil job")
	}
	_, _, err = EncodeJob(p, &Job{Pages: []Page{{}}}, EncodeOptions{Registry: reg})
	if err == nil || !strings.Contains(err.Error(), "bitmap") {
		t.Fatalf("nil bitmap err = %v", err)
	}
	_, _, err = EncodeJob(p, &Job{Pages: []Page{{Bitmap: bitmap.New(8, 8), Copies: 101}}}, EncodeOptions{Registry: reg})
	if !errors.Is(err, ErrLimitExceeded) {
		t.Fatalf("limit err = %v", err)
	}
	overflow := &Job{Pages: []Page{
		{Bitmap: bitmap.New(8, 8), Copies: 1 << 62},
		{Bitmap: bitmap.New(8, 8), Copies: 1 << 62},
	}}
	if _, err := overflow.Labels(); err == nil || !errors.Is(err, ErrLimitExceeded) {
		t.Fatalf("labels overflow err = %v", err)
	}
	if _, _, err := EncodeJob(p, overflow, EncodeOptions{Registry: reg}); err == nil || !errors.Is(err, ErrLimitExceeded) {
		t.Fatalf("encode overflow err = %v", err)
	}
	pr := &Printer{Profile: p, Transport: &fakeTransport{name: "t", available: true}, Encoder: fakeEncoder{}, PrinterName: "x"}
	if _, err := pr.Print(nil, nil); err == nil {
		t.Fatal("nil print job")
	}
}
