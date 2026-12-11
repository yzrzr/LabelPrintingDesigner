package layout_test

import (
	"bytes"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"image"
	"image/color"
	"image/png"
	"math"
	"strings"
	"testing"

	"github.com/yzrzr/LabelPrintingDesigner/go/internal/ir"
	"github.com/yzrzr/LabelPrintingDesigner/go/internal/layout"
	"github.com/yzrzr/LabelPrintingDesigner/go/internal/template"
	"github.com/yzrzr/LabelPrintingDesigner/go/internal/testutil"
)

// Line height of 9pt text at 203 dpi (layout-rules §4.2): 30.45 dots.
var stackLH = 1.2 * 9 * 203.0 / 72

func sd(mm float64) int { return layout.D(mm, 203) }

// Two lines in a 20mm box at 9pt (six CJK characters fit per line).
const twoLines = "一二三四五六七八九十"

func loadStack(t *testing.T, elements string) *template.Template {
	t.Helper()
	tpl, err := template.Load([]byte(`{"schemaVersion":"1.1","page":{"width":60,"height":40},"elements":[` + elements + `]}`))
	if err != nil {
		t.Fatal(err)
	}
	return tpl
}

// stx is a 9pt text element; extra is appended to the element (",..." fields)
// and props is appended to its props.
func stx(id string, x, y, w, h float64, content, extra, props string) string {
	return fmt.Sprintf(`{"id":%q,"type":"text","x":%v,"y":%v,"width":%v,"height":%v%s,
		"props":{"content":%q,"font":{"family":"SourceHanSansSC","size":9}%s}}`, id, x, y, w, h, extra, content, props)
}

func stackEl(id string, x, y, w, h float64, extra string, children ...string) string {
	return fmt.Sprintf(`{"id":%q,"type":"stack","x":%v,"y":%v,"width":%v,"height":%v%s,"props":{"elements":[%s]}}`,
		id, x, y, w, h, extra, strings.Join(children, ","))
}

func renderStack(t *testing.T, tpl *template.Template, data any) *ir.Document {
	t.Helper()
	doc, err := layout.Layout(tpl, data, layout.Options{Fonts: testutil.Fonts(t), Now: testutil.FixedNow, Location: testutil.Location})
	if err != nil {
		t.Fatal(err)
	}
	return doc
}

func pageOps(doc *ir.Document, page int, id string) []ir.Op {
	var out []ir.Op
	for _, op := range doc.Pages[page].Ops {
		if op.ElementID == id {
			out = append(out, op)
		}
	}
	return out
}

func oneOp(t *testing.T, doc *ir.Document, page int, id string) ir.Op {
	t.Helper()
	ops := pageOps(doc, page, id)
	if len(ops) != 1 {
		t.Fatalf("element %q on page %d: %d ops, want 1", id, page+1, len(ops))
	}
	return ops[0]
}

func hasWarning(doc *ir.Document, code, id string) bool {
	for _, w := range doc.Warnings {
		if w.Code == code && w.ElementID == id {
			return true
		}
	}
	return false
}

func TestStackGrowsTextByWholeLines(t *testing.T) {
	build := func(content string) *ir.Document {
		tpl := loadStack(t, stackEl("s", 0, 0, 40, 30, "",
			stx("a", 0, 0, 20, 5, content, "", `,"vAlign":"middle"`),
			stx("b", 0, 6, 20, 4, "B", "", "")))
		return renderStack(t, tpl, nil)
	}
	doc := build(twoLines)
	a := oneOp(t, doc, 0, "a")
	if len(a.Lines) != 2 {
		t.Fatalf("a has %d lines, want 2: %+v", len(a.Lines), a.Lines)
	}
	grow := int(math.Ceil(stackLH))
	if want := sd(5) + grow; a.H != want || a.Y != 0 { // 40 + 31 = 71
		t.Errorf("a: y=%d h=%d, want y=0 h=%d", a.Y, a.H, want)
	}
	if want := sd(6) + grow; oneOp(t, doc, 0, "b").Y != want { // 48 + 31 = 79
		t.Errorf("b: y=%d, want %d", oneOp(t, doc, 0, "b").Y, want)
	}
	if hasWarning(doc, "text-overflow", "a") {
		t.Errorf("grown text must not overflow: %+v", doc.Warnings)
	}

	one := build("一二三")
	a1 := oneOp(t, one, 0, "a")
	if a1.H != sd(5) || len(a1.Lines) != 1 {
		t.Fatalf("one-line a: h=%d lines=%d, want h=%d lines=1", a1.H, len(a1.Lines), sd(5))
	}
	if d := a.Lines[0].Baseline - a1.Lines[0].Baseline; d < -1 || d > 1 {
		t.Errorf("first baseline moved by %d (two lines %d, one line %d)", d, a.Lines[0].Baseline, a1.Lines[0].Baseline)
	}
	if b1 := oneOp(t, one, 0, "b"); b1.Y != sd(6) {
		t.Errorf("one-line b: y=%d, want %d", b1.Y, sd(6))
	}
}

func TestStackShortBoxNeedsFullLines(t *testing.T) {
	tpl := loadStack(t, stackEl("s", 0, 0, 40, 30, "",
		stx("a", 0, 0, 20, 2, twoLines, "", "")))
	doc := renderStack(t, tpl, nil)
	a := oneOp(t, doc, 0, "a")
	// r0 = rows(16) = 1, h1 = 16 + ceil(lh) = 47, need = ceil(2·lh − 0.01) = 61.
	h1 := sd(2) + int(math.Ceil(stackLH))
	need := int(math.Ceil(float64(2*stackLH) - 0.01))
	want := max(h1, need)
	if want != 61 {
		t.Fatalf("expected value drifted: %d", want)
	}
	if a.H != want || len(a.Lines) != 2 {
		t.Errorf("a: h=%d lines=%d, want h=%d lines=2", a.H, len(a.Lines), want)
	}
	if hasWarning(doc, "text-overflow", "a") {
		t.Errorf("unexpected text-overflow: %+v", doc.Warnings)
	}
}

// threeRows is A (0,0,20,5), the middle child B (0,7,20,4) and C (0,13,20,4).
func threeRows(bExtra, bContent string) string {
	return stackEl("s", 0, 0, 40, 30, "",
		stx("a", 0, 0, 20, 5, "A", "", ""),
		stx("b", 0, 7, 20, 4, bContent, bExtra, ""),
		stx("c", 0, 13, 20, 4, "C", "", ""))
}

func TestStackCollapse(t *testing.T) {
	// C moves up to A's bottom plus its own design gap (B's lead is removed with B).
	want := sd(5) + (sd(13) - sd(11)) // 40 + (104 − 88) = 56
	cases := []struct {
		name, content string
		data          any
	}{
		{"empty", "", nil},
		{"blank binding", "{{x}}", map[string]any{"x": "  \n"}},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			doc := renderStack(t, loadStack(t, threeRows("", tc.content)), tc.data)
			if ops := pageOps(doc, 0, "b"); len(ops) != 0 {
				t.Errorf("collapsed b has ops: %+v", ops)
			}
			if c := oneOp(t, doc, 0, "c"); c.Y != want {
				t.Errorf("c: y=%d, want %d", c.Y, want)
			}
			if a := oneOp(t, doc, 0, "a"); a.Y != 0 || a.H != sd(5) {
				t.Errorf("a: y=%d h=%d", a.Y, a.H)
			}
		})
	}
	// Not blank: stays in place.
	doc := renderStack(t, loadStack(t, threeRows("", "{{x}}")), map[string]any{"x": " b "})
	if b := oneOp(t, doc, 0, "b"); b.Y != sd(7) {
		t.Errorf("b: y=%d, want %d", b.Y, sd(7))
	}
	if c := oneOp(t, doc, 0, "c"); c.Y != sd(13) {
		t.Errorf("c: y=%d, want %d", c.Y, sd(13))
	}
}

func TestStackHiddenVisibleIfShowOn(t *testing.T) {
	collapsed := sd(5) + (sd(13) - sd(11))
	cases := []struct {
		name, extra, content string
		cY                   int
	}{
		{"hidden", `,"hidden":true`, "B", collapsed},
		{"visibleIf false", `,"visibleIf":"false"`, "B", collapsed},
		{"printable false", `,"printable":false`, "B", sd(13)},
		// Not printed, but still laid out: it grows and pushes C down.
		{"printable false grows", `,"printable":false`, twoLines, sd(13) + int(math.Ceil(stackLH))},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			doc := renderStack(t, loadStack(t, threeRows(tc.extra, tc.content)), nil)
			if bOps := pageOps(doc, 0, "b"); len(bOps) != 0 {
				t.Errorf("b has ops: %+v", bOps)
			}
			if c := oneOp(t, doc, 0, "c"); c.Y != tc.cY {
				t.Errorf("c: y=%d, want %d", c.Y, tc.cY)
			}
		})
	}
}

func TestStackShowOnPages(t *testing.T) {
	list := `{"id":"l","type":"list","x":0,"y":30,"width":60,"height":10,"props":{"source":"items","rowHeight":5,"overflow":"paginate",
		"row":{"elements":[{"id":"r","type":"rect","x":0,"y":0,"width":10,"height":4}]}}}`
	tpl := loadStack(t, stackEl("s", 0, 0, 40, 28, "",
		stx("a", 0, 0, 20, 5, "A", "", ""),
		stx("b", 0, 7, 20, 4, "B", `,"showOn":"lastPage"`, ""),
		stx("c", 0, 13, 20, 4, "C", "", ""))+","+list)
	doc := renderStack(t, tpl, map[string]any{"items": []any{map[string]any{}, map[string]any{}, map[string]any{}}})
	if len(doc.Pages) != 2 {
		t.Fatalf("pages = %d, want 2", len(doc.Pages))
	}
	if ops := pageOps(doc, 0, "b"); len(ops) != 0 {
		t.Errorf("page 1: b has ops")
	}
	if c := oneOp(t, doc, 0, "c"); c.Y != sd(5)+(sd(13)-sd(11)) {
		t.Errorf("page 1: c y=%d, want %d", c.Y, sd(5)+(sd(13)-sd(11)))
	}
	if b := oneOp(t, doc, 1, "b"); b.Y != sd(7) {
		t.Errorf("page 2: b y=%d, want %d", b.Y, sd(7))
	}
	if c := oneOp(t, doc, 1, "c"); c.Y != sd(13) {
		t.Errorf("page 2: c y=%d, want %d", c.Y, sd(13))
	}
}

func TestStackBands(t *testing.T) {
	tpl := loadStack(t, stackEl("s", 0, 0, 40, 30, "",
		stx("p", 0, 0, 20, 5, twoLines, "", ""),
		stx("q", 22, 0, 15, 5, "Q", "", ""),
		stx("r", 0, 7, 20, 4, "R", "", "")))
	doc := renderStack(t, tpl, nil)
	grow := int(math.Ceil(stackLH))
	if p := oneOp(t, doc, 0, "p"); p.H != sd(5)+grow {
		t.Errorf("p: h=%d, want %d", p.H, sd(5)+grow)
	}
	if q := oneOp(t, doc, 0, "q"); q.Y != 0 || q.H != sd(5) || q.X != sd(22) {
		t.Errorf("q: x=%d y=%d h=%d, want x=%d y=0 h=%d", q.X, q.Y, q.H, sd(22), sd(5))
	}
	if r := oneOp(t, doc, 0, "r"); r.Y != sd(7)+grow { // 56 + 31 = 87
		t.Errorf("r: y=%d, want %d", r.Y, sd(7)+grow)
	}
}

func TestStackChildAboveTop(t *testing.T) {
	tpl := loadStack(t, stackEl("s", 0, 5, 40, 30, "",
		stx("a", 0, -2, 20, 5, "A", "", ""),
		stx("b", 0, 6, 20, 4, "B", "", "")))
	doc := renderStack(t, tpl, nil)
	if a := oneOp(t, doc, 0, "a"); a.Y != sd(5-2) || a.H != sd(5-2+5)-sd(5-2) {
		t.Errorf("a: y=%d h=%d, want y=%d", a.Y, a.H, sd(5-2))
	}
	if b := oneOp(t, doc, 0, "b"); b.Y != sd(5+6) {
		t.Errorf("b: y=%d, want %d", b.Y, sd(5+6))
	}
}

func TestStackEmpty(t *testing.T) {
	doc := renderStack(t, loadStack(t, stackEl("s", 0, 0, 40, 30, "")), nil)
	if n := len(doc.Pages[0].Ops); n != 0 {
		t.Errorf("ops = %d, want 0", n)
	}
	if len(doc.Warnings) != 0 {
		t.Errorf("warnings = %+v", doc.Warnings)
	}
}

func opsJSON(t *testing.T, ops []ir.Op) string {
	t.Helper()
	b, err := json.Marshal(ops)
	if err != nil {
		t.Fatal(err)
	}
	return string(b)
}

func TestStackOpsUseChildIDAndOutsideUnaffected(t *testing.T) {
	before := stx("o1", 42, 0, 15, 5, twoLines, "", "")
	after := `{"id":"o2","type":"rect","x":0,"y":35,"width":50,"height":3}`
	children := []string{
		stx("a", 0, 0, 20, 5, twoLines, "", ""),
		`{"id":"bc","type":"barcode","x":0,"y":7,"width":30,"height":8,"props":{"symbology":"code128","content":"A12"}}`,
		`{"id":"ln","type":"line","x":0,"y":16,"width":30,"height":0,"props":{"x2":30,"y2":0}}`,
		`{"id":"rc","type":"rect","x":0,"y":18,"width":10,"height":3}`,
	}
	ids := []string{"a", "bc", "ln", "rc"}
	build := func(stackExtra string) *ir.Document {
		return renderStack(t, loadStack(t, before+","+stackEl("s", 1, 1, 40, 30, stackExtra, children...)+","+after), nil)
	}
	doc := build("")
	for _, op := range doc.Pages[0].Ops {
		if op.ElementID == "s" {
			t.Errorf("op attributed to the container: %+v", op)
		}
	}
	for _, id := range ids {
		if len(pageOps(doc, 0, id)) == 0 {
			t.Errorf("child %q has no ops", id)
		}
	}
	if n := len(pageOps(doc, 0, "bc")); n != 2 {
		t.Errorf("barcode ops = %d, want bars + HRI", n)
	}
	// Ops in container array order, between the outside elements.
	var order []string
	for _, op := range doc.Pages[0].Ops {
		if len(order) == 0 || order[len(order)-1] != op.ElementID {
			order = append(order, op.ElementID)
		}
	}
	if got := strings.Join(order, " "); got != "o1 a bc ln rc o2" {
		t.Errorf("op order = %s", got)
	}

	plain := renderStack(t, loadStack(t, before+","+after), nil)
	for _, id := range []string{"o1", "o2"} {
		if got, want := opsJSON(t, pageOps(doc, 0, id)), opsJSON(t, pageOps(plain, 0, id)); got != want {
			t.Errorf("%s changed by the container:\n got %s\nwant %s", id, got, want)
		}
	}

	rot := build(`,"rotation":90`)
	if !hasWarning(rot, "feature-unsupported", "s") {
		t.Errorf("rotated container: warnings %+v", rot.Warnings)
	}
	if got, want := opsJSON(t, rot.Pages[0].Ops), opsJSON(t, doc.Pages[0].Ops); got != want {
		t.Errorf("container rotation changed the layout:\n got %s\nwant %s", got, want)
	}
}

func TestStackShiftsFramesAndLines(t *testing.T) {
	// A grows by one line; every later band moves down by ceil(lh). The
	// rotated barcode's band uses its rotated extent [D(12) − 48, …) = [48, 208),
	// so it starts below A's design bottom (40) and forms its own band.
	tpl := loadStack(t, stackEl("s", 0, 0, 50, 38, "",
		stx("a", 0, 0, 20, 5, twoLines, "", ""),
		`{"id":"bc","type":"barcode","x":0,"y":12,"width":20,"height":8,"rotation":90,"props":{"symbology":"code128","content":"A12"}}`,
		`{"id":"ln","type":"line","x":0,"y":27,"width":30,"height":0,"props":{"x2":30,"y2":0}}`,
		`{"id":"dg","type":"line","x":0,"y":30,"width":10,"height":2,"props":{"x2":10,"y2":-2}}`))
	doc := renderStack(t, tpl, nil)
	grow := int(math.Ceil(stackLH))
	bc := pageOps(doc, 0, "bc")
	if len(bc) != 2 {
		t.Fatalf("barcode ops = %d, want bars + HRI", len(bc))
	}
	// The frame is the unrotated box, moved once (both ops share it).
	box := ir.Rect{X: 0, Y: sd(12) + grow, W: sd(20), H: sd(20) - sd(12)}
	for _, op := range bc {
		if op.Rotation != 90 || op.Frame == nil || *op.Frame != box {
			t.Errorf("barcode %s frame %+v, want %+v", op.Op, op.Frame, box)
		}
	}
	if bc[0].Y != sd(12)+grow {
		t.Errorf("bars y=%d, want %d", bc[0].Y, sd(12)+grow)
	}
	ln := oneOp(t, doc, 0, "ln")
	if ln.Y1 != sd(27)+grow || ln.Y2 != sd(27)+grow {
		t.Errorf("line y1=%d y2=%d, want %d", ln.Y1, ln.Y2, sd(27)+grow)
	}
	dg := oneOp(t, doc, 0, "dg")
	if dg.Y1 != sd(30)+grow || dg.Y2 != sd(28)+grow {
		t.Errorf("diagonal y1=%d y2=%d, want %d %d", dg.Y1, dg.Y2, sd(30)+grow, sd(28)+grow)
	}
}

func TestStackRotatedAndLineExtents(t *testing.T) {
	grow := int(math.Ceil(stackLH))
	// rr's rotated extent is [D(6) + floor((32 − 128) / 2), +128) = [0, 128):
	// it overlaps A's design range [0, 40), so it joins A's band and does not
	// move when A grows. The band's design bottom is 128, so z (top 136) keeps
	// its place too.
	doc := renderStack(t, loadStack(t, stackEl("s", 0, 0, 50, 38, "",
		stx("a", 0, 0, 20, 5, twoLines, "", ""),
		`{"id":"rr","type":"rect","x":22,"y":6,"width":16,"height":4,"rotation":90}`,
		stx("z", 0, 17, 20, 4, "Z", "", ""))), nil)
	if a := oneOp(t, doc, 0, "a"); a.H != sd(5)+grow {
		t.Fatalf("a: h=%d", a.H)
	}
	rr := oneOp(t, doc, 0, "rr")
	if rr.Frame == nil || rr.Frame.Y != sd(6) || rr.Y != sd(6) {
		t.Errorf("rr: y=%d frame=%+v, want %d", rr.Y, rr.Frame, sd(6))
	}
	if z := oneOp(t, doc, 0, "z"); z.Y != sd(17) {
		t.Errorf("z: y=%d, want %d", z.Y, sd(17))
	}

	// A line drawn upward covers [D(3), D(6)) = [24, 48), not its box
	// [D(6), D(9)): it joins A's band and stays put.
	doc = renderStack(t, loadStack(t, stackEl("s", 0, 0, 50, 38, "",
		stx("a", 0, 0, 20, 5, twoLines, "", ""),
		`{"id":"ln","type":"line","x":45,"y":6,"width":0,"height":3,"props":{"x2":0,"y2":-3}}`)), nil)
	if ln := oneOp(t, doc, 0, "ln"); ln.Y1 != sd(6) || ln.Y2 != sd(3) {
		t.Errorf("ln: y1=%d y2=%d, want %d %d", ln.Y1, ln.Y2, sd(6), sd(3))
	}

	// A slanted line from D(5.1) = 41 covers its raster grid
	// [floor(41 − (t/2 + 1)), …) = [39, 47): it joins A's band and stays put.
	doc = renderStack(t, loadStack(t, stackEl("s", 0, 0, 50, 38, "",
		stx("a", 0, 0, 20, 5, twoLines, "", ""),
		`{"id":"dg","type":"line","x":30,"y":5.1,"width":5,"height":0.5,"props":{"x2":5,"y2":0.5}}`)), nil)
	if dg := oneOp(t, doc, 0, "dg"); dg.Y1 != sd(5.1) || dg.Y2 != sd(5.6) {
		t.Errorf("dg: y1=%d y2=%d, want %d %d", dg.Y1, dg.Y2, sd(5.1), sd(5.6))
	}
}

func TestStackBandShrinksWhenTallestCollapses(t *testing.T) {
	// The line covers [D(5.9), D(5.9) + t) = [47, 49) and b starts at D(6) = 48,
	// so they share a band. When b collapses the band ends at the line's real
	// bottom and c keeps its own design gap below b.
	tk := max(1, sd(0.25))
	build := func(b string) *ir.Document {
		return renderStack(t, loadStack(t, stackEl("s", 0, 0, 50, 38, "",
			`{"id":"ln","type":"line","x":0,"y":5.9,"width":30,"height":0,"props":{"x2":30,"y2":0}}`,
			stx("b", 0, 6, 20, 4, b, "", ""),
			stx("c", 0, 11, 20, 4, "C", "", ""))), nil)
	}
	doc := build("")
	if ln := oneOp(t, doc, 0, "ln"); ln.Y1 != sd(5.9) {
		t.Errorf("ln: y1=%d, want %d", ln.Y1, sd(5.9))
	}
	if want := sd(5.9) + tk + (sd(11) - sd(10)); oneOp(t, doc, 0, "c").Y != want { // 47 + 2 + 8 = 57
		t.Errorf("c: y=%d, want %d", oneOp(t, doc, 0, "c").Y, want)
	}
	if c := oneOp(t, build("B"), 0, "c"); c.Y != sd(11) {
		t.Errorf("b shown: c y=%d, want %d", c.Y, sd(11))
	}
}

func TestStackChildWarningsUseChildID(t *testing.T) {
	doc := renderStack(t, loadStack(t, stackEl("s", 0, 0, 40, 30, "",
		stx("w", 0, 0, 20, 5, "{{nope}} x", "", ""),
		stx("v", 0, 6, 20, 4, "V", `,"visibleIf":"a +"`, ""))), nil)
	if !hasWarning(doc, "variable-missing", "w") {
		t.Errorf("variable-missing not attributed to the child: %+v", doc.Warnings)
	}
	if !hasWarning(doc, "feature-unsupported", "v") {
		t.Errorf("visibleIf warning not attributed to the child: %+v", doc.Warnings)
	}
	for _, w := range doc.Warnings {
		if w.ElementID == "s" {
			t.Errorf("warning attributed to the container: %+v", w)
		}
	}
}

// Three lines in a 20mm box at 9pt (6 + 6 + 3 characters).
const threeLines = "一二三四五六七八九十一二三四五"

// grownHeight is §8A.6 for n lines in a box of design height h0 with padding
// pad (dots), at 9pt.
func grownHeight(h0, pad, n int) int {
	rows := func(h int) int { return max(1, int(math.Floor((float64(h-2*pad)+0.01)/stackLH))) }
	r0 := rows(h0)
	if n <= r0 {
		return h0
	}
	h1 := h0 + int(math.Ceil(float64(n-r0)*stackLH))
	need := int(math.Ceil(float64(float64(n)*stackLH) - 0.01 + float64(2*pad)))
	if rows(need) < n {
		need++
	}
	return max(h1, need)
}

func stackOverflows(doc *ir.Document) []ir.Warning {
	var out []ir.Warning
	for _, w := range doc.Warnings {
		if w.Code == "stack-overflow" {
			out = append(out, w)
		}
	}
	return out
}

// wantStackOverflow checks there is exactly one stack-overflow warning for
// container id, listing ids.
func wantStackOverflow(t *testing.T, doc *ir.Document, id, ids string) {
	t.Helper()
	var got []ir.Warning
	for _, w := range stackOverflows(doc) {
		if w.ElementID == id {
			got = append(got, w)
		}
	}
	if want := "stack content crosses the bottom edge: " + ids; len(got) != 1 || got[0].Message != want {
		t.Errorf("stack-overflow for %q = %+v, want one %q (all warnings %+v)", id, got, want, doc.Warnings)
	}
}

func wantNoStackOverflow(t *testing.T, doc *ir.Document) {
	t.Helper()
	if ws := stackOverflows(doc); len(ws) != 0 {
		t.Errorf("unexpected stack-overflow: %+v", ws)
	}
}

// bottomPair is P (0,0,20,4) and A (0,5,20,5, two lines) in a 12mm stack:
// A starts at childTop = D(5) = 40 and grows to 40 + ceil(lh) = 71, but
// S.y1 = D(12) = 96 leaves only 56.
func bottomPair(props string) string {
	return stackEl("s", 0, 0, 40, 12, "",
		stx("p", 0, 0, 20, 4, "P", "", ""),
		stx("a", 0, 5, 20, 5, twoLines, "", props))
}

func TestStackBottomWrapDropsLines(t *testing.T) {
	doc := renderStack(t, loadStack(t, bottomPair("")), nil)
	childTop := sd(5)
	if h := grownHeight(sd(5), 0, 2); h != 71 {
		t.Fatalf("expected value drifted: %d", h)
	}
	avail := sd(12) - childTop // 56 < 71: h' = 56, rows(56) = 1
	a := oneOp(t, doc, 0, "a")
	if a.Y != childTop || a.H != avail || len(a.Lines) != 1 {
		t.Errorf("a: y=%d h=%d lines=%d, want y=%d h=%d lines=1", a.Y, a.H, len(a.Lines), childTop, avail)
	}
	if !hasWarning(doc, "text-overflow", "a") {
		t.Errorf("no text-overflow for a: %+v", doc.Warnings)
	}
	wantStackOverflow(t, doc, "s", "a")
}

func TestStackBottomShrink(t *testing.T) {
	doc := renderStack(t, loadStack(t, bottomPair(`,"overflow":"shrink"`)), nil)
	childTop, avail := sd(5), sd(12)-sd(5) // 40, 56
	a := oneOp(t, doc, 0, "a")
	if a.Y != childTop || a.H != avail {
		t.Errorf("a: y=%d h=%d, want y=%d h=%d", a.Y, a.H, childTop, avail)
	}
	// Two lines at 8.5pt need 2 × 1.2 × 8.5 × 203/72 = 57.5 > 56 dots; at 8pt
	// (seven characters per line) 54.1 fits.
	if a.Font == nil || a.Font.SizePt != 8 || len(a.Lines) != 2 {
		t.Errorf("a: font %+v lines=%d, want 8pt (below the declared 9pt), 2 lines", a.Font, len(a.Lines))
	}
	if hasWarning(doc, "text-overflow", "a") {
		t.Errorf("shrink fitted, unexpected text-overflow: %+v", doc.Warnings)
	}
	wantStackOverflow(t, doc, "s", "a")
}

func TestStackBottomRemovesNonText(t *testing.T) {
	build := func(a string) *ir.Document {
		return renderStack(t, loadStack(t, stackEl("s", 0, 0, 40, 12, "",
			stx("a", 0, 0, 20, 5, a, "", ""),
			`{"id":"bc","type":"barcode","x":0,"y":6,"width":30,"height":5,"props":{"symbology":"code128","content":"A12"}}`)), nil)
	}
	// One line: the barcode stays at [48, 88), inside S.y1 = D(12) = 96.
	one := build("A")
	if bc := pageOps(one, 0, "bc"); len(bc) == 0 || bc[0].Y != sd(6) {
		t.Errorf("one line: barcode ops %+v, want y=%d", bc, sd(6))
	}
	wantNoStackOverflow(t, one)
	// Two lines: childTop = 48 + 31 = 79 and 79 + 40 > 96, so no barcode at all.
	two := build(twoLines)
	if bc := pageOps(two, 0, "bc"); len(bc) != 0 {
		t.Errorf("barcode past the bottom has ops: %+v", bc)
	}
	if a := oneOp(t, two, 0, "a"); a.H != sd(5)+int(math.Ceil(stackLH)) {
		t.Errorf("a: h=%d", a.H)
	}
	wantStackOverflow(t, two, "s", "bc")
}

func TestStackLaterBandsRemoved(t *testing.T) {
	// Bands: [a], [b, q], [c], [d]; S.y1 = D(13) = 104 and everything fits as
	// designed (d ends at 104).
	build := func(a string) *ir.Document {
		return renderStack(t, loadStack(t, stackEl("s", 0, 0, 40, 13, "",
			stx("a", 0, 0, 20, 5, a, "", ""),
			stx("b", 0, 6, 20, 4, "B", "", ""),
			`{"id":"q","type":"rect","x":22,"y":6,"width":10,"height":2}`,
			`{"id":"c","type":"rect","x":0,"y":11,"width":10,"height":1}`,
			stx("d", 0, 12, 20, 1, "D", "", ""))), nil)
	}
	one := build("A")
	if d := oneOp(t, one, 0, "d"); d.Y != sd(12) {
		t.Errorf("one line: d y=%d, want %d", d.Y, sd(12))
	}
	wantNoStackOverflow(t, one)

	doc := build(twoLines)
	grow := int(math.Ceil(stackLH))
	// b's band moves to 48 + 31 = 79: b is cut to 104 − 79 = 25 and the band
	// ends at the bottom edge; q (79 + 16 ≤ 104) is printed as usual.
	childTop := sd(6) + grow
	if b := oneOp(t, doc, 0, "b"); b.Y != childTop || b.H != sd(13)-childTop {
		t.Errorf("b: y=%d h=%d, want y=%d h=%d", b.Y, b.H, childTop, sd(13)-childTop)
	}
	if q := oneOp(t, doc, 0, "q"); q.Y != childTop {
		t.Errorf("q: y=%d, want %d", q.Y, childTop)
	}
	// c starts at 104 + 8 = 112, d at 112 + 0: both past the bottom.
	for _, id := range []string{"c", "d"} {
		if ops := pageOps(doc, 0, id); len(ops) != 0 {
			t.Errorf("%s after the crossing band has ops: %+v", id, ops)
		}
	}
	wantStackOverflow(t, doc, "s", "b, c, d")
}

func TestStackRotatedTextNoGrowAndRemoved(t *testing.T) {
	// r is wrap text rotated 90: box (0, 56, 64, 32), rotated extent
	// [56 + floor((32 − 64) / 2), +64) = [40, 104). Its five lines would grow
	// it if it were not rotated. S.y1 = D(16) = 128; z is [112, 128).
	build := func(a string) *ir.Document {
		return renderStack(t, loadStack(t, stackEl("s", 0, 0, 40, 16, "",
			stx("a", 0, 0, 20, 5, a, "", ""),
			stx("r", 0, 7, 8, 4, twoLines, `,"rotation":90`, ""),
			stx("z", 0, 14, 20, 2, "Z", "", ""))), nil)
	}
	one := build("A")
	box := ir.Rect{X: 0, Y: sd(7), W: sd(8), H: sd(11) - sd(7)}
	r := oneOp(t, one, 0, "r")
	if r.Y != box.Y || r.H != box.H || r.Frame == nil || *r.Frame != box {
		t.Errorf("r: y=%d h=%d frame=%+v, want the design box %+v", r.Y, r.H, r.Frame, box)
	}
	if z := oneOp(t, one, 0, "z"); z.Y != sd(14) {
		t.Errorf("z: y=%d, want %d (r must not grow)", z.Y, sd(14))
	}
	wantNoStackOverflow(t, one)

	// A grows by 31: r's extent starts at 71 and 71 + 64 > 128. Only 57 dots
	// are left, but a rotated text is not cut: it is removed. Its band ends
	// at the bottom edge, so z (136) goes too.
	two := build(twoLines)
	for _, id := range []string{"r", "z"} {
		if ops := pageOps(two, 0, id); len(ops) != 0 {
			t.Errorf("%s has ops: %+v", id, ops)
		}
	}
	wantStackOverflow(t, two, "s", "r, z")
}

func TestStackLineAtBottom(t *testing.T) {
	// A grows by 31, so the horizontal line moves to Y = D(6) + 31 = 79 and
	// covers [Y, Y + t).
	build := func(h float64) *ir.Document {
		return renderStack(t, loadStack(t, stackEl("s", 0, 0, 40, h, "",
			stx("a", 0, 0, 20, 5, twoLines, "", ""),
			`{"id":"ln","type":"line","x":0,"y":6,"width":30,"height":0,"props":{"x2":30,"y2":0}}`)), nil)
	}
	tk := max(1, sd(0.25))
	y := sd(6) + int(math.Ceil(stackLH))
	if tk != 2 || y != 79 || sd(10) != y+tk-1 || sd(10.13) != y+tk {
		t.Fatalf("expected values drifted: t=%d y=%d", tk, y)
	}
	// S.y1 = 80 = Y + t − 1: the last row is past the bottom edge.
	doc := build(10)
	if ops := pageOps(doc, 0, "ln"); len(ops) != 0 {
		t.Errorf("line past the bottom has ops: %+v", ops)
	}
	wantStackOverflow(t, doc, "s", "ln")
	// S.y1 = 81 = Y + t: it just fits.
	doc = build(10.13)
	if ln := oneOp(t, doc, 0, "ln"); ln.Y1 != y || ln.Y2 != y {
		t.Errorf("ln: y1=%d y2=%d, want %d", ln.Y1, ln.Y2, y)
	}
	wantNoStackOverflow(t, doc)
}

func TestStackDesignedPastBottom(t *testing.T) {
	// S.y1 = D(10) = 80; a and r are designed at [56, 96), e at [80, 104).
	doc := renderStack(t, loadStack(t, stackEl("s", 0, 0, 40, 10, "",
		stx("a", 0, 7, 20, 5, "A", "", ""),
		`{"id":"r","type":"rect","x":22,"y":7,"width":10,"height":5}`,
		stx("e", 0, 10, 20, 3, "E", "", ""))), nil)
	// a: avail = 80 − 56 = 24, so h' = 24.
	if a := oneOp(t, doc, 0, "a"); a.Y != sd(7) || a.H != sd(10)-sd(7) {
		t.Errorf("a: y=%d h=%d, want y=%d h=%d", a.Y, a.H, sd(7), sd(10)-sd(7))
	}
	// r: 56 + 40 > 80. e: avail = 0 < 1, not output (not a zero-height box).
	for _, id := range []string{"r", "e"} {
		if ops := pageOps(doc, 0, id); len(ops) != 0 {
			t.Errorf("%s has ops: %+v", id, ops)
		}
	}
	wantStackOverflow(t, doc, "s", "a, r, e")
}

func TestStackOverflowWarnsOncePerStack(t *testing.T) {
	// Both children of s1 and the child of s2 are designed past S.y1 = 80.
	doc := renderStack(t, loadStack(t,
		stackEl("s1", 0, 0, 28, 10, "",
			stx("a", 0, 7, 12, 5, "A", "", ""),
			stx("b", 14, 7, 12, 5, "B", "", ""))+","+
			stackEl("s2", 30, 0, 28, 10, "",
				stx("c", 0, 7, 12, 5, "C", "", ""))), nil)
	if n := len(stackOverflows(doc)); n != 2 {
		t.Errorf("stack-overflow warnings = %d, want one per container: %+v", n, doc.Warnings)
	}
	wantStackOverflow(t, doc, "s1", "a, b")
	wantStackOverflow(t, doc, "s2", "c")
}

func TestStackRemovedChildStillReportsExpressionError(t *testing.T) {
	// S.y1 = D(9) = 72. b is designed at [48, 72); A's growth moves it to
	// 79, past the bottom, so it is not printed, but its broken binding still
	// fails the label as it would at the top level.
	child := func(content string) map[string]string {
		return map[string]string{
			"text":    stx("b", 0, 6, 20, 3, content, "", ""),
			"image":   `{"id":"b","type":"image","x":0,"y":6,"width":10,"height":3,"props":{"src":"` + content + `"}}`,
			"barcode": `{"id":"b","type":"barcode","x":0,"y":6,"width":20,"height":3,"props":{"symbology":"code128","content":"` + content + `"}}`,
			"qrcode":  `{"id":"b","type":"qrcode","x":0,"y":6,"width":3,"height":3,"props":{"content":"` + content + `"}}`,
		}
	}
	data := map[string]any{"x": "1"}
	for name, b := range child("{{x | nosuch}}") {
		t.Run(name, func(t *testing.T) {
			tpl := loadStack(t, stackEl("s", 0, 0, 40, 9, "", stx("a", 0, 0, 20, 5, twoLines, "", ""), b))
			_, err := layout.Layout(tpl, data, layout.Options{Fonts: testutil.Fonts(t), Now: testutil.FixedNow, Location: testutil.Location})
			if err == nil || !strings.Contains(err.Error(), `element "b"`) || !strings.Contains(err.Error(), "nosuch") {
				t.Errorf("err = %v, want the expression error of b", err)
			}
		})
	}
	// Control: with a valid binding the same child is removed silently (no
	// op, listed as crossing).
	for name, b := range child("{{x}}") {
		t.Run("valid "+name, func(t *testing.T) {
			doc := renderStack(t, loadStack(t, stackEl("s", 0, 0, 40, 9, "", stx("a", 0, 0, 20, 5, twoLines, "", ""), b)), data)
			if ops := pageOps(doc, 0, "b"); len(ops) != 0 {
				t.Errorf("b has ops: %+v", ops)
			}
			wantStackOverflow(t, doc, "s", "b")
		})
	}
}

func TestStackPrintableFalseIgnoresExpressionError(t *testing.T) {
	bad := stx("b", 0, 6, 20, 3, "{{x | nosuch}}", `,"printable":false`, "")
	data := map[string]any{"x": "1"}
	// In place: b keeps its design height [48, 72), so c stays at D(10) = 80.
	doc := renderStack(t, loadStack(t, stackEl("s", 0, 0, 40, 30, "",
		stx("a", 0, 0, 20, 5, "A", "", ""), bad, stx("c", 0, 10, 20, 3, "C", "", ""))), data)
	if ops := pageOps(doc, 0, "b"); len(ops) != 0 {
		t.Errorf("b has ops: %+v", ops)
	}
	if c := oneOp(t, doc, 0, "c"); c.Y != sd(10) {
		t.Errorf("c: y=%d, want %d", c.Y, sd(10))
	}
	// Pushed past S.y1 = D(9) = 72 (to 79): still no error; the crossing is
	// reported like any other child's.
	doc = renderStack(t, loadStack(t, stackEl("s", 0, 0, 40, 9, "",
		stx("a", 0, 0, 20, 5, twoLines, "", ""), bad)), data)
	if ops := pageOps(doc, 0, "b"); len(ops) != 0 {
		t.Errorf("b has ops: %+v", ops)
	}
	wantStackOverflow(t, doc, "s", "b")
}

func TestStackGrowPaddedShortBox(t *testing.T) {
	// Padding 1mm = 8 dots leaves 144 dots: five characters per line, two
	// lines. Design height D(3) = 24 is less than one line:
	// r0 = rows(24) = max(1, floor((24 − 16 + 0.01) / lh)) = 1,
	// h1 = 24 + ceil(lh) = 55, need = ceil((2·lh − 0.01) + 16) = 77,
	// rows(77) = floor(61.01 / lh) = 2, so h = max(55, 77) = 77.
	pad, h0 := sd(1), sd(3)
	h1 := h0 + int(math.Ceil(stackLH))
	want := grownHeight(h0, pad, 2)
	if pad != 8 || h1 != 55 || want != 77 {
		t.Fatalf("expected values drifted: pad=%d h1=%d h=%d", pad, h1, want)
	}
	doc := renderStack(t, loadStack(t, stackEl("s", 0, 0, 40, 30, "",
		stx("a", 0, 0, 20, 3, twoLines, "", `,"padding":1`),
		stx("b", 0, 4, 20, 3, "B", "", ""))), nil)
	if a := oneOp(t, doc, 0, "a"); a.H != want || len(a.Lines) != 2 {
		t.Errorf("a: h=%d lines=%d, want h=%d lines=2", a.H, len(a.Lines), want)
	}
	if hasWarning(doc, "text-overflow", "a") {
		t.Errorf("unexpected text-overflow: %+v", doc.Warnings)
	}
	// b keeps its 8-dot gap below a: 77 + (32 − 24) = 85.
	if b := oneOp(t, doc, 0, "b"); b.Y != want+(sd(4)-h0) {
		t.Errorf("b: y=%d, want %d", b.Y, want+(sd(4)-h0))
	}
}

func TestStackGrowMaxLines(t *testing.T) {
	build := func(props string) *ir.Document {
		return renderStack(t, loadStack(t, stackEl("s", 0, 0, 40, 30, "",
			stx("a", 0, 0, 20, 5, threeLines, "", props),
			stx("b", 0, 6, 20, 4, "B", "", ""))), nil)
	}
	// n = 3: h1 = 40 + ceil(2·lh) = 101, need = ceil(3·lh − 0.01) = 92 → 101.
	// maxLines 2 caps n = 2: h1 = 40 + ceil(lh) = 71, need = 61 → 71.
	h3, h2 := grownHeight(sd(5), 0, 3), grownHeight(sd(5), 0, 2)
	if h3 != 101 || h2 != 71 {
		t.Fatalf("expected values drifted: %d %d", h3, h2)
	}
	doc := build("")
	if a := oneOp(t, doc, 0, "a"); a.H != h3 || len(a.Lines) != 3 {
		t.Errorf("a: h=%d lines=%d, want h=%d lines=3", a.H, len(a.Lines), h3)
	}
	if b := oneOp(t, doc, 0, "b"); b.Y != sd(6)+(h3-sd(5)) { // 48 + 61 = 109
		t.Errorf("b: y=%d, want %d", b.Y, sd(6)+(h3-sd(5)))
	}
	doc = build(`,"maxLines":2`)
	if a := oneOp(t, doc, 0, "a"); a.H != h2 || len(a.Lines) != 2 {
		t.Errorf("maxLines: a h=%d lines=%d, want h=%d lines=2", a.H, len(a.Lines), h2)
	}
	if b := oneOp(t, doc, 0, "b"); b.Y != sd(6)+(h2-sd(5)) { // 48 + 31 = 79
		t.Errorf("maxLines: b y=%d, want %d", b.Y, sd(6)+(h2-sd(5)))
	}
}

func TestStackEllipsisDoesNotGrow(t *testing.T) {
	for _, overflow := range []string{"ellipsis", "clip"} {
		t.Run(overflow, func(t *testing.T) {
			doc := renderStack(t, loadStack(t, stackEl("s", 0, 0, 40, 30, "",
				stx("a", 0, 0, 20, 5, twoLines, "", `,"overflow":"`+overflow+`"`),
				stx("b", 0, 6, 20, 4, "B", "", ""))), nil)
			if a := oneOp(t, doc, 0, "a"); a.H != sd(5) || len(a.Lines) != 1 {
				t.Errorf("a: h=%d lines=%d, want h=%d lines=1", a.H, len(a.Lines), sd(5))
			}
			if b := oneOp(t, doc, 0, "b"); b.Y != sd(6) {
				t.Errorf("b: y=%d, want %d", b.Y, sd(6))
			}
		})
	}
}

// grayPNG is a 2×1 data URL (black, white).
func grayPNG(t *testing.T) string {
	t.Helper()
	img := image.NewGray(image.Rect(0, 0, 2, 1))
	img.SetGray(1, 0, color.Gray{Y: 255})
	var buf bytes.Buffer
	if err := png.Encode(&buf, img); err != nil {
		t.Fatal(err)
	}
	return "data:image/png;base64," + base64.StdEncoding.EncodeToString(buf.Bytes())
}

func TestStackShiftsImageClip(t *testing.T) {
	// The 2×1 image covers the (0, 48, 80, 32) box at 80×40: it is cropped
	// and carries clip = the box.
	src := grayPNG(t)
	build := func(a string) ir.Op {
		doc := renderStack(t, loadStack(t, stackEl("s", 0, 0, 40, 30, "",
			stx("a", 0, 0, 20, 5, a, "", ""),
			`{"id":"im","type":"image","x":0,"y":6,"width":10,"height":4,"props":{"src":"`+src+`","fit":"cover","dither":"none"}}`)), nil)
		return oneOp(t, doc, 0, "im")
	}
	box := ir.Rect{X: 0, Y: sd(6), W: sd(10), H: sd(10) - sd(6)}
	still := build("A")
	if still.Clip == nil || *still.Clip != box || still.Y != box.Y {
		t.Fatalf("unshifted image: y=%d clip=%+v, want %+v", still.Y, still.Clip, box)
	}
	grow := int(math.Ceil(stackLH))
	moved := build(twoLines)
	box.Y += grow // 79
	if moved.Clip == nil || *moved.Clip != box || moved.Y != still.Y+grow {
		t.Errorf("shifted image: y=%d clip=%+v, want y=%d clip=%+v", moved.Y, moved.Clip, still.Y+grow, box)
	}
	if moved.X != still.X || moved.W != still.W || moved.H != still.H || moved.Data != still.Data {
		t.Errorf("shift changed more than y: %+v vs %+v", moved, still)
	}
}
