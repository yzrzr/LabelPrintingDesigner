// Package tspl encodes rendered labels as TSPL/TSPL2 commands for TSC
// compatible label printers (requirements 5.2–5.4, 7.3): every label is one
// 1-bit BITMAP preceded by the full job setup, because drivers ignore their
// own preferences for RAW jobs.
//
//	SIZE 60 mm,40 mm
//	GAP 2 mm,0 mm
//	DIRECTION 0,0
//	REFERENCE 0,0
//	SPEED 4
//	DENSITY 8
//	CLS
//	BITMAP 0,0,60,320,0,<19200 bytes>
//	PRINT 1,1
//
// Importing the package registers the encoder for language "tspl" in
// printer.DefaultRegistry.
package tspl

import (
	"bytes"
	"errors"
	"fmt"
	"math"
	"strconv"

	"github.com/yzrzr/LabelPrintingDesigner/go/bitmap"
	"github.com/yzrzr/LabelPrintingDesigner/go/printer"
	"github.com/yzrzr/LabelPrintingDesigner/go/profile"
)

func init() { printer.DefaultRegistry.RegisterEncoder("tspl", Encoder{}) }

// Encoder implements printer.Encoder.
type Encoder struct{}

func (Encoder) Encode(job *printer.Job, prof *profile.Profile) ([]byte, []string, error) {
	return Encode(job, prof)
}

// Setup holds the job-level commands written before the first label.
type Setup struct {
	WidthMm, HeightMm float64
	Media             printer.Media
	// Direction is the TSPL DIRECTION value (0 or 1); Mirror is 0 or 1.
	Direction, Mirror int
	Speed             float64
	Density           int
	// Extra commands appended after the standard ones (profile initCommands).
	Extra []string
}

// Num formats a number the way TSPL expects (no exponent, no trailing zeros).
func Num(v float64) string { return strconv.FormatFloat(v, 'f', -1, 64) }

// AppendCommand appends one command terminated by CR LF.
func AppendCommand(buf []byte, cmd string) []byte {
	return append(append(buf, cmd...), '\r', '\n')
}

// AppendSetup appends SIZE, GAP/BLINE, DIRECTION, REFERENCE, SPEED, DENSITY
// and the extra commands.
func AppendSetup(buf []byte, s Setup) []byte {
	buf = AppendCommand(buf, fmt.Sprintf("SIZE %s mm,%s mm", Num(s.WidthMm), Num(s.HeightMm)))
	switch s.Media.Type {
	case "continuous":
		buf = AppendCommand(buf, "GAP 0,0")
	case "blackmark":
		buf = AppendCommand(buf, fmt.Sprintf("BLINE %s mm,%s mm", Num(s.Media.GapMm), Num(s.Media.OffsetMm)))
	default:
		buf = AppendCommand(buf, fmt.Sprintf("GAP %s mm,%s mm", Num(s.Media.GapMm), Num(s.Media.OffsetMm)))
	}
	buf = AppendCommand(buf, fmt.Sprintf("DIRECTION %d,%d", s.Direction, s.Mirror))
	buf = AppendCommand(buf, "REFERENCE 0,0")
	buf = AppendCommand(buf, "SPEED "+Num(s.Speed))
	buf = AppendCommand(buf, "DENSITY "+strconv.Itoa(s.Density))
	for _, c := range s.Extra {
		buf = AppendCommand(buf, c)
	}
	return buf
}

// AppendBitmap appends "BITMAP x,y,widthBytes,height,0,<data>" CR LF. The
// bitmap is 1 = black; invert writes TSPL's native polarity (bit 0 = print).
// Padding bits at the end of each row are always "no print".
func AppendBitmap(buf []byte, x, y int, m *bitmap.Mono, invert bool) []byte {
	buf = append(buf, fmt.Sprintf("BITMAP %d,%d,%d,%d,0,", x, y, m.Stride, m.H)...)
	start := len(buf)
	buf = append(buf, m.Pix[:m.Stride*m.H]...)
	if invert {
		for i := start; i < len(buf); i++ {
			buf[i] = ^buf[i]
		}
	} else if pad := m.Stride*8 - m.W; pad > 0 {
		mask := byte(0xFF) << pad
		for r := 0; r < m.H; r++ {
			buf[start+r*m.Stride+m.Stride-1] &= mask
		}
	}
	return append(buf, '\r', '\n')
}

// Settings resolves DIRECTION, SPEED and DENSITY for a job: job values
// override profile defaults and are clamped to the profile ranges.
func Settings(job *printer.Job, prof *profile.Profile) (Setup, []string) {
	var warnings []string
	s := Setup{
		WidthMm: job.WidthMm, HeightMm: job.HeightMm, Media: job.Media,
		Direction: prof.Direction, Mirror: prof.Mirror, Extra: prof.InitCommands,
		Speed: 4, Density: 8,
	}
	if job.PrintDirection == 180 {
		s.Direction ^= 1
	}
	if prof.Speed != nil {
		s.Speed = prof.Speed.Default
	}
	if job.Speed != nil {
		s.Speed = *job.Speed
	}
	if v, clamped := prof.Speed.Clamp(s.Speed); clamped {
		warnings = append(warnings, fmt.Sprintf("speed %s outside printer range, using %s", Num(s.Speed), Num(v)))
		s.Speed = v
	}
	d := 8.0
	if prof.Density != nil {
		d = prof.Density.Default
	}
	if job.Density != nil {
		d = float64(*job.Density)
	}
	if v, clamped := prof.Density.Clamp(d); clamped {
		warnings = append(warnings, fmt.Sprintf("density %s outside printer range, using %s", Num(d), Num(v)))
		d = v
	}
	s.Density = int(math.Round(d))
	return s, warnings
}

// Encode builds the TSPL job: setup once, then CLS / BITMAP / PRINT 1,n per
// label. The profile's originOffsetDots shifts the bitmap; negative offsets
// crop the left/top edge.
//
// Encode does not apply the business label cap. printer.DefaultMaxLabels, and
// the MaxLabels field of printer.Options or printer.EncodeOptions, are
// enforced by printer.EncodeJob, Printer.Encode and Printer.Print. A direct
// call encodes any per-page copy count that fits in an int32, including
// math.MaxInt32, as PRINT 1,n. Hosts should use printer.EncodeJob or
// Printer.Print.
//
// A per-page count above math.MaxInt32, and a page total that does not fit in
// int, still returns an error wrapping printer.ErrLimitExceeded. The int32
// bound only keeps PRINT from carrying a quantity that does not fit in 32
// bits; it is not MaxLabels. Checking DefaultMaxLabels inside Encode would
// reject jobs EncodeJob accepts when the caller sets MaxLabels above the
// default: this signature has no limit argument, and EncodeJob applies the
// caller's limit before it calls the encoder.
func Encode(job *printer.Job, prof *profile.Profile) ([]byte, []string, error) {
	if job == nil {
		return nil, nil, errors.New("tspl: job is nil")
	}
	if prof == nil {
		return nil, nil, errors.New("tspl: profile is nil")
	}
	for _, cmd := range prof.InitCommands {
		if cmdHasControl(cmd) {
			return nil, nil, fmt.Errorf("tspl: init command %q contains a control character", cmd)
		}
	}
	if len(job.Pages) == 0 {
		return nil, nil, errors.New("tspl: job has no labels")
	}
	if _, err := job.Labels(); err != nil {
		return nil, nil, err
	}
	for _, p := range job.Pages {
		if p.Bitmap == nil {
			return nil, nil, errors.New("tspl: page bitmap is nil")
		}
		copies := p.Copies
		if copies < 1 {
			copies = 1
		}
		// Wire-format guard only: PRINT 1,n must fit in 32 bits. This is not
		// printer.DefaultMaxLabels; Encode does not apply that business cap.
		if copies > math.MaxInt32 {
			return nil, nil, fmt.Errorf("tspl: copies %d does not fit in a 32-bit PRINT count: %w", copies, printer.ErrLimitExceeded)
		}
	}
	if job.WidthMm <= 0 || job.HeightMm <= 0 {
		return nil, nil, fmt.Errorf("tspl: invalid label size %s×%s mm", Num(job.WidthMm), Num(job.HeightMm))
	}
	setup, warnings := Settings(job, prof)
	var buf bytes.Buffer
	size := 0
	for _, p := range job.Pages {
		size += p.Bitmap.Stride*p.Bitmap.H + 64
	}
	buf.Grow(size + 256)
	out := AppendSetup(buf.Bytes(), setup)
	ox, oy := prof.OriginOffsetDots.X, prof.OriginOffsetDots.Y
	for _, p := range job.Pages {
		m := p.Bitmap
		x, y := ox, oy
		if x < 0 || y < 0 {
			m = crop(m, max(0, -x), max(0, -y))
			x, y = max(0, x), max(0, y)
		}
		copies := p.Copies
		if copies < 1 {
			copies = 1
		}
		out = AppendCommand(out, "CLS")
		out = AppendBitmap(out, x, y, m, prof.Invert())
		out = AppendCommand(out, "PRINT 1,"+strconv.Itoa(copies))
	}
	return out, warnings, nil
}

func cmdHasControl(s string) bool {
	for i := 0; i < len(s); i++ {
		if s[i] < 0x20 || s[i] == 0x7f {
			return true
		}
	}
	return false
}

func crop(m *bitmap.Mono, dx, dy int) *bitmap.Mono {
	c := bitmap.New(m.W-dx, m.H-dy)
	for y := 0; y < c.H; y++ {
		for x := 0; x < c.W; x++ {
			if m.Get(x+dx, y+dy) {
				c.Set(x, y, true)
			}
		}
	}
	return c
}
