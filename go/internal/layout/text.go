package layout

import (
	"fmt"
	"math"
	"strings"

	"github.com/yzrzr/LabelPrintingDesigner/go/fontreg"
	"github.com/yzrzr/LabelPrintingDesigner/go/internal/expr"
	"github.com/yzrzr/LabelPrintingDesigner/go/internal/ir"
	"github.com/yzrzr/LabelPrintingDesigner/go/internal/template"

	"golang.org/x/image/font/sfnt"
)

// Glyph is a shaped character: which face draws it and its advance in dots.
type Glyph struct {
	Rune    rune
	Face    *fontreg.Face
	Index   sfnt.GlyphIndex
	Advance float64
	Missing bool
}

// Shaper maps characters to glyphs for one resolved font at one size.
type Shaper struct {
	Res      *fontreg.Resolution
	SizeDots float64
}

// Shape returns one glyph per rune (layout-rules §4.1: no kerning/ligatures,
// per-character fallback).
func (s *Shaper) Shape(text []rune) []Glyph {
	out := make([]Glyph, len(text))
	for i, r := range text {
		out[i] = s.glyph(r)
	}
	return out
}

func (s *Shaper) glyph(r rune) Glyph {
	faces := append([]*fontreg.Face{s.Res.Face}, s.Res.Fallbacks...)
	for i, f := range faces {
		if gi, adv, ok := f.Glyph(r); ok {
			return Glyph{Rune: r, Face: f, Index: gi, Advance: float64(adv) * s.SizeDots / float64(f.UnitsPerEm), Missing: i > 0}
		}
	}
	f := s.Res.Face
	_, adv, _ := f.Glyph(r)
	return Glyph{Rune: r, Face: f, Index: 0, Advance: float64(adv) * s.SizeDots / float64(f.UnitsPerEm), Missing: true}
}

// FontRequest describes a text font request.
type FontRequest struct {
	Family string
	SizePt float64
	Weight int
	Italic bool
}

// ResolveFont resolves a font request against the registry (shared by layout
// and render so both pick the same faces).
func ResolveFont(reg *fontreg.Registry, family string, weight int, italic bool) (*fontreg.Resolution, error) {
	return reg.Resolve(family, weight, italic)
}

const eps = 0.01

func isCJK(r rune) bool {
	switch {
	case r >= 0x1100 && r <= 0x11FF, r >= 0x2E80 && r <= 0x2FDF, r >= 0x2FF0 && r <= 0x303F,
		r >= 0x3040 && r <= 0x31FF, r >= 0x3400 && r <= 0x4DBF, r >= 0x4E00 && r <= 0x9FFF,
		r >= 0xA960 && r <= 0xA97F, r >= 0xAC00 && r <= 0xD7FF, r >= 0xF900 && r <= 0xFAFF,
		r >= 0xFE10 && r <= 0xFE1F, r >= 0xFE30 && r <= 0xFE4F, r >= 0xFF00 && r <= 0xFFEF,
		r >= 0x20000 && r <= 0x3FFFF:
		return true
	}
	switch r {
	case 0x2014, 0x2018, 0x2019, 0x201C, 0x201D, 0x2026:
		return true
	}
	return false
}

const lineStartProhibited = "!),.:;?]}%·、。，．：；？！）］｝」』】〉》〕〗”’…‥～—–"
const lineEndProhibited = "([{（［｛「『【〈《〔〖“‘"

type unitKind int

const (
	uWord unitKind = iota
	uCJK
	uSpace
)

type unit struct {
	start, end int // rune indices [start, end)
	kind       unitKind
}

func splitUnits(text []rune) []unit {
	var units []unit
	for i := 0; i < len(text); {
		r := text[i]
		switch {
		case r == ' ':
			units = append(units, unit{i, i + 1, uSpace})
			i++
		case isCJK(r):
			units = append(units, unit{i, i + 1, uCJK})
			i++
		default:
			j := i + 1
			for j < len(text) && text[j] != ' ' && !isCJK(text[j]) {
				j++
			}
			units = append(units, unit{i, j, uWord})
			i = j
		}
	}
	return units
}

// measurer computes line widths over a shaped paragraph.
type measurer struct {
	text   []rune
	glyphs []Glyph
	ls     float64
}

// width of text[start:end] excluding trailing spaces.
func (m *measurer) width(start, end int) float64 {
	for end > start && m.text[end-1] == ' ' {
		end--
	}
	if end <= start {
		return 0
	}
	w := 0.0
	for i := start; i < end; i++ {
		w += m.glyphs[i].Advance
	}
	return w + m.ls*float64(end-start-1)
}

type lineRange struct{ start, end int }

// breakParagraph implements layout-rules §4.3 step 3.
func breakParagraph(m *measurer, innerW float64) []lineRange {
	units := splitUnits(m.text)
	var lines []lineRange
	var cur []unit
	first := true
	flush := func() {
		if len(cur) == 0 {
			lines = append(lines, lineRange{0, 0})
			return
		}
		end := cur[len(cur)-1].end
		for end > cur[0].start && m.text[end-1] == ' ' {
			end--
		}
		lines = append(lines, lineRange{cur[0].start, end})
		cur = nil
		first = false
	}
	hasContent := func() bool {
		for _, u := range cur {
			if u.kind != uSpace {
				return true
			}
		}
		return false
	}
	for i := 0; i < len(units); i++ {
		u := units[i]
		if u.kind == uSpace && len(cur) == 0 && !first {
			continue
		}
		start := u.start
		if len(cur) > 0 {
			start = cur[0].start
		}
		fits := m.width(start, u.end) <= innerW+eps
		if fits {
			cur = append(cur, u)
			continue
		}
		if !hasContent() {
			if u.kind == uWord && u.end-u.start > 1 {
				// Split an over-long word into single characters.
				var chars []unit
				for k := u.start; k < u.end; k++ {
					chars = append(chars, unit{k, k + 1, uCJK})
				}
				units = append(units[:i], append(chars, units[i+1:]...)...)
				i--
				continue
			}
			cur = append(cur, u)
			continue
		}
		if u.end-u.start == 1 && strings.ContainsRune(lineStartProhibited, m.text[u.start]) {
			cur = append(cur, u)
			continue
		}
		var carry []unit
		if last := cur[len(cur)-1]; len(cur) > 1 && last.end-last.start == 1 && strings.ContainsRune(lineEndProhibited, m.text[last.start]) {
			carry = []unit{last}
			cur = cur[:len(cur)-1]
		}
		flush()
		cur = carry
		i--
	}
	if len(cur) > 0 || len(lines) == 0 {
		flush()
	}
	return lines
}

type textLayout struct {
	sizePt float64
	s      float64
	lh     float64
	res    *fontreg.Resolution
	lines  []ir.TextLine
	over   bool
}

func normalizeText(s string) string {
	s = strings.ReplaceAll(s, "\r\n", "\n")
	s = strings.ReplaceAll(s, "\r", "\n")
	return strings.ReplaceAll(s, "\t", " ")
}

func (c *ctx) resolveFont(f template.FontSpec) (*fontreg.Resolution, error) {
	family := f.Family
	if family == "" {
		family = c.opt.Fonts.DefaultFamily()
	}
	res, err := ResolveFont(c.opt.Fonts, family, f.Weight, f.Italic)
	if err != nil {
		return nil, err
	}
	for i, code := range res.Codes {
		if code == "font-fallback" && c.opt.FontMode == FontStrict {
			return nil, fmt.Errorf("strict font mode: %s", res.Warnings[i])
		}
		c.warn(code, res.Warnings[i])
	}
	key := res.Face.SHA256
	if !c.fontOK[key] {
		c.fontOK[key] = true
		for _, fr := range c.t.Fonts {
			if fr.Family != res.Family {
				continue
			}
			for _, fc := range fr.Faces {
				if fc.Weight == res.Face.Weight && fc.SHA256 != "" && fc.SHA256 != res.Face.SHA256 {
					msg := fmt.Sprintf("font %s %d fingerprint differs from template (template %s…, local %s…)", res.Family, fc.Weight, fc.SHA256[:12], res.Face.SHA256[:12])
					if c.opt.FontMode == FontStrict {
						return nil, fmt.Errorf("strict font mode: %s", msg)
					}
					c.warn("font-fingerprint-mismatch", msg)
				}
			}
		}
	}
	return res, nil
}

func (c *ctx) textElement(e *template.Element, scope *expr.Scope, b ir.Rect) ([]ir.Op, error) {
	text, err := expr.Interpolate(e.Text.Content, scope, c.env)
	if err != nil {
		return nil, err
	}
	op, err := c.textOp(e.Text, text, b, "")
	if err != nil {
		return nil, err
	}
	return []ir.Op{op}, nil
}

// textOp lays out already-interpolated text into box b.
func (c *ctx) textOp(p *template.TextProps, text string, b ir.Rect, role string) (ir.Op, error) {
	res, err := c.resolveFont(p.Font)
	if err != nil {
		return ir.Op{}, err
	}
	pad := c.d(p.Padding)
	innerW := float64(b.W - 2*pad)
	innerH := float64(b.H - 2*pad)
	lineHeight := p.LineHeight
	if lineHeight == 0 {
		lineHeight = 1.2
	}
	ls := p.LetterSpacing * c.dpi / 25.4
	text = normalizeText(text)
	overflow := p.Overflow
	if overflow == "" {
		overflow = "wrap"
	}
	size := p.Font.Size
	if size <= 0 {
		size = 9
	}

	layoutAt := func(sizePt float64, wrap bool) *textLayout {
		s := sizePt * c.dpi / 72
		tl := &textLayout{sizePt: sizePt, s: s, lh: lineHeight * s, res: res}
		sh := &Shaper{Res: res, SizeDots: s}
		paras := strings.Split(text, "\n")
		if !wrap {
			paras = []string{strings.ReplaceAll(text, "\n", " ")}
		}
		for _, para := range paras {
			rs := []rune(para)
			m := &measurer{text: rs, glyphs: sh.Shape(rs), ls: ls}
			for _, g := range m.glyphs {
				if g.Missing {
					c.warn("font-missing-glyph", fmt.Sprintf("character %q is not in font %s", string(g.Rune), res.Family))
				}
			}
			var ranges []lineRange
			if wrap {
				ranges = breakParagraph(m, innerW)
			} else {
				ranges = []lineRange{{0, len(rs)}}
			}
			for li, r := range ranges {
				line := ir.TextLine{Text: string(rs[r.start:r.end]), Width: m.width(r.start, r.end)}
				if wrap && p.Align == "justify" && li < len(ranges)-1 && r.end-r.start > 1 {
					line.ExtraSpacing = (innerW - line.Width) / float64(r.end-r.start-1)
				}
				tl.lines = append(tl.lines, line)
			}
		}
		return tl
	}
	measureLine := func(s string, sizeDots float64) float64 {
		rs := []rune(s)
		m := &measurer{text: rs, glyphs: (&Shaper{Res: res, SizeDots: sizeDots}).Shape(rs), ls: ls}
		return m.width(0, len(rs))
	}
	ellipsize := func(s string, sizeDots float64) (string, float64) {
		rs := []rune(s)
		for k := len(rs); k >= 0; k-- {
			cand := strings.TrimRight(string(rs[:k]), " ") + "…"
			if w := measureLine(cand, sizeDots); w <= innerW+eps || k == 0 {
				return cand, w
			}
		}
		return "…", measureLine("…", sizeDots)
	}
	fitsAll := func(tl *textLayout) bool {
		if float64(len(tl.lines))*tl.lh > innerH+eps {
			return false
		}
		if p.MaxLines > 0 && len(tl.lines) > p.MaxLines {
			return false
		}
		for _, l := range tl.lines {
			if l.Width > innerW+eps {
				return false
			}
		}
		return true
	}

	var tl *textLayout
	switch overflow {
	case "ellipsis":
		tl = layoutAt(size, false)
		if l := &tl.lines[0]; l.Width > innerW+eps {
			l.Text, l.Width = ellipsize(l.Text, tl.s)
		}
	case "clip":
		tl = layoutAt(size, false)
	case "shrink":
		minSize := p.MinFontSize
		if minSize == 0 {
			minSize = 6
		}
		if minSize > size {
			minSize = size
		}
		for sz := size; sz >= minSize-1e-9; sz -= 0.5 {
			cand := layoutAt(sz, true)
			if fitsAll(cand) {
				tl = cand
				break
			}
		}
		if tl == nil {
			tl = layoutAt(minSize, true)
			tl.over = true
		}
	default:
		tl = layoutAt(size, true)
	}
	if overflow != "ellipsis" && overflow != "clip" {
		maxFit := int(math.Floor((innerH + eps) / tl.lh))
		if maxFit < 1 {
			maxFit = 1
		}
		if p.MaxLines > 0 && len(tl.lines) > p.MaxLines {
			last := tl.lines[p.MaxLines-1]
			tl.lines = tl.lines[:p.MaxLines]
			if !strings.HasSuffix(last.Text, "…") {
				t, w := ellipsizeLine(last.Text, innerW, func(s string) float64 { return measureLine(s, tl.s) })
				tl.lines[p.MaxLines-1].Text, tl.lines[p.MaxLines-1].Width = t, w
				tl.lines[p.MaxLines-1].ExtraSpacing = 0
			}
		}
		if len(tl.lines) > maxFit {
			tl.lines = tl.lines[:maxFit]
			tl.over = true
		}
	}
	if tl.over {
		c.warn("text-overflow", "text does not fit its box")
	}

	// Vertical and horizontal placement (layout-rules §4.6).
	face := res.Face
	scale := tl.s / float64(face.UnitsPerEm)
	asc, desc := float64(face.Ascent)*scale, float64(face.Descent)*scale
	n := float64(len(tl.lines))
	blockH := n * tl.lh
	offY := float64(pad)
	switch p.VAlign {
	case "middle":
		offY = float64(pad) + (innerH-blockH)/2
	case "bottom":
		offY = float64(pad) + innerH - blockH
	}
	for i := range tl.lines {
		l := &tl.lines[i]
		l.Baseline = roundHalfAway(offY + float64(i)*tl.lh + (tl.lh-(asc+desc))/2 + asc)
		switch p.Align {
		case "center":
			l.X = roundHalfAway(float64(pad) + (innerW-l.Width)/2)
		case "right":
			l.X = roundHalfAway(float64(pad) + innerW - l.Width)
		default:
			l.X = pad
		}
		l.Width = round4(l.Width)
		l.ExtraSpacing = round4(l.ExtraSpacing)
	}
	weight := p.Font.Weight
	if weight == 0 {
		weight = 400
	}
	op := ir.Op{
		Op: "text", X: b.X, Y: b.Y, W: b.W, H: b.H, Role: role, Text: text,
		Font: &ir.Font{
			Family: p.Font.Family, ResolvedFamily: res.Family, SHA256: face.SHA256,
			SizePt: tl.sizePt, SizeDots: round4(tl.s), Weight: weight, Italic: p.Font.Italic,
		},
		LetterSpacingDots: round4(ls),
		LineHeightDots:    round4(tl.lh),
		Reverse:           p.Reverse,
		Underline:         p.Underline,
		Strikethrough:     p.Strikethrough,
		Lines:             tl.lines,
	}
	if op.Font.Family == "" {
		op.Font.Family = res.Family
	}
	return op, nil
}

func ellipsizeLine(s string, innerW float64, measure func(string) float64) (string, float64) {
	cand := s + "…"
	if w := measure(cand); w <= innerW+eps {
		return cand, w
	}
	rs := []rune(s)
	for k := len(rs) - 1; k >= 0; k-- {
		cand = strings.TrimRight(string(rs[:k]), " ") + "…"
		if w := measure(cand); w <= innerW+eps || k == 0 {
			return cand, w
		}
	}
	return "…", measure("…")
}

func roundHalfAway(v float64) int {
	if v < 0 {
		return -int(math.Floor(-v + 0.5))
	}
	return int(math.Floor(v + 0.5))
}

// round4 keeps IR floats stable across platforms (4 decimals).
func round4(v float64) float64 { return math.Round(v*1e4) / 1e4 }
