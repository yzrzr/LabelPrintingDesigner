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

// measurer measures text at one font size (layout-rules §4.1). Advances are
// cached per character; the first lookup of a character that the primary
// face lacks reports it through missing.
type measurer struct {
	sh      *Shaper
	ls      float64
	adv     map[rune]float64
	missing func(r rune)
}

func newMeasurer(res *fontreg.Resolution, sizeDots, ls float64, missing func(rune)) *measurer {
	return &measurer{sh: &Shaper{Res: res, SizeDots: sizeDots}, ls: ls, adv: map[rune]float64{}, missing: missing}
}

func (m *measurer) advance(r rune) float64 {
	if a, ok := m.adv[r]; ok {
		return a
	}
	g := m.sh.glyph(r)
	if g.Missing && r != ' ' && m.missing != nil {
		m.missing(r)
	}
	m.adv[r] = g.Advance
	return g.Advance
}

func trimEndSpaces(rs []rune) []rune {
	end := len(rs)
	for end > 0 && rs[end-1] == ' ' {
		end--
	}
	return rs[:end]
}

// width is the sum of advances plus ls × (n − 1), trailing spaces excluded.
func (m *measurer) width(rs []rune) float64 {
	rs = trimEndSpaces(rs)
	if len(rs) == 0 {
		return 0
	}
	w := 0.0
	for _, r := range rs {
		w += m.advance(r)
	}
	return w + float64(m.ls*float64(len(rs)-1))
}

type rawLine struct {
	text    []rune
	paraEnd bool
}

// breakParagraph implements the greedy line breaking of layout-rules §4.3.
func breakParagraph(para []rune, innerW float64, m *measurer) []rawLine {
	units := splitUnits(para)
	var lines [][2]int
	var cur []unit
	fits := func(start, end int) bool { return m.width(para[start:end]) <= innerW+eps }
	isWord := func(u unit) bool { return u.kind == uWord }
	placeOnFreshLine := func(prefix []unit, u unit) {
		start := u.start
		if len(prefix) > 0 {
			start = prefix[0].start
		}
		if isWord(u) && !fits(start, u.end) {
			ls, le := start, u.start
			for k := u.start; k < u.end; k++ {
				if le > ls && m.width(para[ls:k+1]) > innerW+eps {
					lines = append(lines, [2]int{ls, le})
					ls = k
				}
				le = k + 1
			}
			cur = []unit{{ls, le, uWord}}
			return
		}
		cur = append(append([]unit(nil), prefix...), u)
	}
	for _, u := range units {
		if len(cur) == 0 {
			if u.kind == uSpace && len(lines) > 0 {
				continue
			}
			placeOnFreshLine(nil, u)
			continue
		}
		if fits(cur[0].start, u.end) {
			cur = append(cur, u)
			continue
		}
		if strings.ContainsRune(lineStartProhibited, para[u.start]) {
			cur = append(cur, u)
			continue
		}
		var moved []unit
		if last := cur[len(cur)-1]; len(cur) > 1 && last.end-last.start == 1 && strings.ContainsRune(lineEndProhibited, para[last.start]) {
			moved = []unit{last}
			cur = cur[:len(cur)-1]
		}
		lines = append(lines, [2]int{cur[0].start, cur[len(cur)-1].end})
		cur = nil
		if u.kind == uSpace && len(moved) == 0 {
			continue
		}
		placeOnFreshLine(moved, u)
	}
	if len(cur) > 0 || len(lines) == 0 {
		if len(cur) > 0 {
			lines = append(lines, [2]int{cur[0].start, cur[len(cur)-1].end})
		} else {
			lines = append(lines, [2]int{0, 0})
		}
	}
	out := make([]rawLine, len(lines))
	for i, l := range lines {
		out[i] = rawLine{text: para[l[0]:l[1]], paraEnd: i == len(lines)-1}
	}
	return out
}

func wrapAll(text string, innerW float64, m *measurer) []rawLine {
	var out []rawLine
	for _, para := range strings.Split(text, "\n") {
		out = append(out, breakParagraph([]rune(para), innerW, m)...)
	}
	return out
}

const ellipsis = '…'

// withEllipsis appends "…" to a line, deleting trailing characters until it
// fits (layout-rules §4.5.1).
func withEllipsis(line []rune, innerW float64, m *measurer) []rune {
	cps := line
	for {
		cand := append(append([]rune(nil), trimEndSpaces(cps)...), ellipsis)
		if m.width(cand) <= innerW || len(cps) == 0 {
			return cand
		}
		cps = cps[:len(cps)-1]
	}
}

// ellipsisLine is overflow = ellipsis: the longest prefix k such that
// prefix (trailing spaces removed) + "…" fits (layout-rules §4.5).
func ellipsisLine(text string, innerW float64, m *measurer) []rune {
	single := []rune(strings.ReplaceAll(text, "\n", " "))
	if m.width(single) <= innerW {
		return single
	}
	best := []rune{ellipsis}
	lo, hi := 0, len(single)
	for lo <= hi {
		k := (lo + hi) >> 1
		cand := append(append([]rune(nil), trimEndSpaces(single[:k])...), ellipsis)
		if m.width(cand) <= innerW {
			best = cand
			lo = k + 1
		} else {
			hi = k - 1
		}
	}
	return best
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

// textGrowHeight is the height in dots of a wrap / shrink text box inside a
// stack (layout-rules §8A.6): the declared-size line count n beyond the
// design capacity rows(b.H) grows the box by whole lines, and the box is at
// least tall enough to hold n lines. Other overflow modes keep b.H.
func (c *ctx) textGrowHeight(p *template.TextProps, text string, b ir.Rect) (int, error) {
	overflow := p.Overflow
	if overflow == "" {
		overflow = "wrap"
	}
	if overflow != "wrap" && overflow != "shrink" {
		return b.H, nil
	}
	res, err := c.resolveFont(p.Font)
	if err != nil {
		return 0, err
	}
	pad := c.d(p.Padding)
	innerW := float64(b.W - 2*pad)
	lineHeight := p.LineHeight
	if lineHeight == 0 {
		lineHeight = 1.2
	}
	ls := p.LetterSpacing * c.dpi / 25.4
	size := p.Font.Size
	if size <= 0 {
		size = 9
	}
	missing := func(r rune) {
		c.warn("font-missing-glyph", fmt.Sprintf("character %q is not in font %s", string(r), res.Family))
	}
	m := newMeasurer(res, size*c.dpi/72, ls, missing)
	n := len(wrapAll(normalizeText(text), innerW, m))
	if p.MaxLines > 0 && n > p.MaxLines {
		n = p.MaxLines
	}
	lh := float64(lineHeight * m.sh.SizeDots)
	rows := func(h int) int { return max(1, int(math.Floor((float64(h-2*pad)+eps)/lh))) }
	r0 := rows(b.H)
	if n <= r0 {
		return b.H, nil
	}
	h1 := b.H + int(math.Ceil(float64(n-r0)*lh))
	need := int(math.Ceil(float64(float64(float64(n)*lh)-eps) + float64(2*pad)))
	if rows(need) < n {
		need++
	}
	return max(h1, need), nil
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
	missing := func(r rune) {
		c.warn("font-missing-glyph", fmt.Sprintf("character %q is not in font %s", string(r), res.Family))
	}
	makeM := func(sizePt float64) *measurer { return newMeasurer(res, sizePt*c.dpi/72, ls, missing) }
	over := false
	truncateRows := func(lines []rawLine, lh float64, m *measurer) []rawLine {
		if p.MaxLines > 0 && len(lines) > p.MaxLines {
			lines = append([]rawLine(nil), lines[:p.MaxLines]...)
			last := lines[len(lines)-1]
			lines[len(lines)-1] = rawLine{text: withEllipsis(last.text, innerW, m), paraEnd: last.paraEnd}
		}
		rows := max(1, int(math.Floor((innerH+eps)/lh)))
		if len(lines) > rows {
			over = true
			lines = lines[:rows]
		}
		return lines
	}

	sizePt := size
	m := makeM(sizePt)
	var raw []rawLine
	switch overflow {
	case "ellipsis":
		raw = []rawLine{{text: ellipsisLine(text, innerW, m), paraEnd: true}}
	case "clip":
		raw = []rawLine{{text: []rune(strings.ReplaceAll(text, "\n", " ")), paraEnd: true}}
	case "shrink":
		minSize := p.MinFontSize
		if minSize == 0 {
			minSize = 6
		}
		found := false
		for k := 0; ; k++ {
			sz := size - float64(0.5*float64(k))
			if k > 0 && sz < minSize-1e-9 {
				break
			}
			mm := makeM(sz)
			lines := wrapAll(text, innerW, mm)
			lh := float64(lineHeight * mm.sh.SizeDots)
			ok := float64(len(lines))*lh <= innerH+eps && (p.MaxLines == 0 || len(lines) <= p.MaxLines)
			for _, l := range lines {
				if mm.width(l.text) > innerW+eps {
					ok = false
					break
				}
			}
			if ok {
				sizePt, m, raw, found = sz, mm, lines, true
				break
			}
			if minSize > size {
				break
			}
		}
		if !found {
			sizePt = math.Min(size, minSize)
			m = makeM(sizePt)
			raw = truncateRows(wrapAll(text, innerW, m), float64(lineHeight*m.sh.SizeDots), m)
			over = true
		}
	default:
		raw = truncateRows(wrapAll(text, innerW, m), float64(lineHeight*m.sh.SizeDots), m)
	}
	if over {
		c.warn("text-overflow", "text does not fit its box")
	}

	// Line placement (layout-rules §4.6).
	s := m.sh.SizeDots
	lh := float64(lineHeight * s)
	face := res.Face
	asc := float64(face.Ascent) * s / float64(face.UnitsPerEm)
	desc := float64(face.Descent) * s / float64(face.UnitsPerEm)
	blockH := float64(float64(len(raw)) * lh)
	offY := float64(pad)
	switch p.VAlign {
	case "middle":
		offY = float64(pad) + float64((innerH-blockH)/2)
	case "bottom":
		offY = float64(pad) + innerH - blockH
	}
	lines := make([]ir.TextLine, len(raw))
	for i, rl := range raw {
		t := trimEndSpaces(rl.text)
		width := m.width(t)
		l := ir.TextLine{Text: string(t), Width: width, X: pad}
		l.Baseline = roundHalfAway(float64(offY+float64(float64(i)*lh)) + float64((lh-(asc+desc))/2) + asc)
		switch p.Align {
		case "center":
			l.X = roundHalfAway(float64(pad) + float64((innerW-width)/2))
		case "right":
			l.X = roundHalfAway(float64(pad) + innerW - width)
		case "justify":
			if n := len(t); !rl.paraEnd && n > 1 {
				l.ExtraSpacing = (innerW - width) / float64(n-1)
			}
		}
		lines[i] = l
	}
	weight := p.Font.Weight
	if weight == 0 {
		weight = 400
	}
	op := ir.Op{
		Op: "text", X: b.X, Y: b.Y, W: b.W, H: b.H, Role: role, Text: text,
		Font: &ir.Font{
			Family: p.Font.Family, ResolvedFamily: res.Family, SHA256: face.SHA256,
			SizePt: sizePt, SizeDots: s, Weight: weight, Italic: p.Font.Italic,
		},
		LetterSpacingDots: ls,
		LineHeightDots:    lh,
		Reverse:           p.Reverse,
		Underline:         p.Underline,
		Strikethrough:     p.Strikethrough,
		Lines:             lines,
	}
	if op.Font.Family == "" {
		op.Font.Family = res.Family
	}
	return op, nil
}

// roundHalfAway rounds half away from zero (layout-rules §1).
func roundHalfAway(v float64) int { return int(math.Round(v)) }
