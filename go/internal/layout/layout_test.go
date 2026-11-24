package layout_test

import (
	"errors"
	"fmt"
	"strings"
	"testing"

	"github.com/yzrzr/LabelPrintingDesigner/go/internal/ir"
	"github.com/yzrzr/LabelPrintingDesigner/go/internal/layout"
	"github.com/yzrzr/LabelPrintingDesigner/go/internal/template"
	"github.com/yzrzr/LabelPrintingDesigner/go/internal/testutil"
)

func TestD(t *testing.T) {
	cases := map[float64]int{60: 480, 40: 320, 100: 799, 70: 559, 0.125: 1, 0.25: 2, -1.5: -12, 0: 0}
	for mm, want := range cases {
		if got := layout.D(mm, 203); got != want {
			t.Errorf("D(%v) = %d, want %d", mm, got, want)
		}
	}
	if got := layout.D(25.4, 300); got != 300 {
		t.Errorf("D(25.4, 300) = %d", got)
	}
}

func load(t *testing.T, elements string) *template.Template {
	t.Helper()
	tpl, err := template.Load([]byte(`{"schemaVersion":"1.0","page":{"width":60,"height":40},"elements":[` + elements + `]}`))
	if err != nil {
		t.Fatal(err)
	}
	return tpl
}

func textLines(doc *ir.Document, id string) []string {
	var out []string
	for _, op := range doc.Pages[0].Ops {
		if op.ElementID == id {
			for _, l := range op.Lines {
				out = append(out, l.Text)
			}
		}
	}
	return out
}

func TestKinsoku(t *testing.T) {
	fonts := testutil.Fonts(t)
	const content = "请在收货后七日内（含当日）完成验收，如有破损、缺件等问题。请联系客服。"
	for w := 14.0; w <= 30; w += 0.5 {
		tpl := load(t, fmt.Sprintf(`{"id":"t","type":"text","x":0,"y":0,"width":%v,"height":40,
			"props":{"content":%q,"font":{"family":"SourceHanSansSC","size":8}}}`, w, content))
		doc, err := layout.Layout(tpl, nil, layout.Options{Fonts: fonts})
		if err != nil {
			t.Fatal(err)
		}
		lines := textLines(doc, "t")
		if strings.Join(lines, "") != content {
			t.Fatalf("width %v: lines %q lose text", w, lines)
		}
		for i, l := range lines {
			r := []rune(l)
			if i > 0 && strings.ContainsRune("，。、）！？：；", r[0]) {
				t.Errorf("width %v: line %d starts with %q: %q", w, i, string(r[0]), lines)
			}
			if i < len(lines)-1 && strings.ContainsRune("（“《", r[len(r)-1]) {
				t.Errorf("width %v: line %d ends with %q: %q", w, i, string(r[len(r)-1]), lines)
			}
		}
	}
}

func TestEllipsisAndShrink(t *testing.T) {
	fonts := testutil.Fonts(t)
	tpl := load(t, `{"id":"e","type":"text","x":0,"y":0,"width":20,"height":4,
		"props":{"content":"这是一段会被截断并显示省略号的很长很长的文本","font":{"family":"SourceHanSansSC","size":8},"overflow":"ellipsis"}},
		{"id":"s","type":"text","x":0,"y":10,"width":20,"height":4,
		"props":{"content":"自动缩小字号的标题文本","font":{"family":"SourceHanSansSC","size":12},"overflow":"shrink"}}`)
	doc, err := layout.Layout(tpl, nil, layout.Options{Fonts: fonts})
	if err != nil {
		t.Fatal(err)
	}
	e := textLines(doc, "e")
	if len(e) != 1 || !strings.HasSuffix(e[0], "…") {
		t.Errorf("ellipsis lines = %q", e)
	}
	for _, op := range doc.Pages[0].Ops {
		if op.ElementID == "s" {
			if op.Font == nil || op.Font.SizePt >= 12 || op.Font.SizePt < 6 || len(op.Lines) != 1 {
				t.Errorf("shrink: font %+v lines %d", op.Font, len(op.Lines))
			}
		}
	}
}

func TestLimits(t *testing.T) {
	fonts := testutil.Fonts(t)
	tpl := load(t, `{"id":"r","type":"rect","x":0,"y":0,"width":10,"height":10}`)
	records := make([]any, 11)
	for i := range records {
		records[i] = map[string]any{}
	}
	_, err := layout.Layout(tpl, records, layout.Options{Fonts: fonts, Limits: layout.Limits{MaxLabels: 10, MaxRowsPerList: 200}})
	if !errors.Is(err, layout.ErrLimitExceeded) {
		t.Errorf("11 labels with limit 10: err = %v", err)
	}
	doc, err := layout.Layout(tpl, records[:3], layout.Options{Fonts: fonts, Copies: 2})
	if err != nil {
		t.Fatal(err)
	}
	if len(doc.Pages) != 3 || doc.Pages[0].Copies != 2 {
		t.Errorf("pages %d copies %d", len(doc.Pages), doc.Pages[0].Copies)
	}
}

func TestMaxLabelsCanBeRaised(t *testing.T) {
	fonts := testutil.Fonts(t)
	tpl := load(t, `{"id":"r","type":"rect","x":0,"y":0,"width":10,"height":10}`)
	records := make([]any, 151)
	for i := range records {
		records[i] = map[string]any{}
	}
	opt := func(max int) layout.Options {
		return layout.Options{Fonts: fonts, Limits: layout.Limits{MaxLabels: max}}
	}
	doc, err := layout.Layout(tpl, records[:101], opt(150))
	if err != nil || len(doc.Pages) != 101 {
		t.Fatalf("101 labels with limit 150: pages=%d err=%v", len(doc.Pages), err)
	}
	doc, err = layout.Layout(tpl, records, opt(150))
	if doc != nil || !errors.Is(err, layout.ErrLimitExceeded) {
		t.Fatalf("151 labels with limit 150: pages=%v err=%v", doc, err)
	}
	if _, err := layout.Layout(tpl, records[:101], opt(0)); !errors.Is(err, layout.ErrLimitExceeded) {
		t.Fatalf("explicit 0 uses the default 100: err=%v", err)
	}
	doc, err = layout.Layout(tpl, records[:1], opt(-5))
	if err != nil || len(doc.Pages) != 1 {
		t.Fatalf("negative limit uses the default and allows one label: pages=%v err=%v", doc, err)
	}
	doc, err = layout.Layout(tpl, records[:101], opt(-5))
	if doc != nil || !errors.Is(err, layout.ErrLimitExceeded) {
		t.Fatalf("negative limit uses the default 100: pages=%v err=%v", doc, err)
	}
}

func TestCopyAndListLimits(t *testing.T) {
	fonts := testutil.Fonts(t)
	tpl, err := template.Load([]byte(`{"schemaVersion":"1.0","page":{"width":40,"height":20},"printProfile":{"copies":10},"dataBinding":{"copies":"100"},"elements":[]}`))
	if err != nil {
		t.Fatal(err)
	}
	// 10 × "100" = 1000. The default cap is 100, so this only passes when the override is used.
	doc, err := layout.Layout(tpl, map[string]any{}, layout.Options{Fonts: fonts, Limits: layout.Limits{MaxLabels: 1000}})
	if err != nil || len(doc.Pages) != 1 || doc.Pages[0].Copies != 1000 {
		t.Fatalf("copies 10×100 with limit 1000: pages=%v err=%v", doc, err)
	}
	exp, err := template.Load([]byte(`{"schemaVersion":"1.0","page":{"width":20,"height":10},"dataBinding":{"copies":"1e300"},"elements":[]}`))
	if err != nil {
		t.Fatal(err)
	}
	doc, err = layout.Layout(exp, nil, layout.Options{Fonts: fonts})
	if err != nil || len(doc.Pages) != 1 || doc.Pages[0].Copies != 1 {
		t.Fatalf("1e300 copies: pages=%v err=%v", doc, err)
	}
	if len(doc.Warnings) != 1 || doc.Warnings[0].Code != "copies-invalid" {
		t.Fatalf("warnings %+v", doc.Warnings)
	}
	two, err := template.Load([]byte(`{"schemaVersion":"1.0","page":{"width":20,"height":10},"dataBinding":{"copies":"100"},"elements":[]}`))
	if err != nil {
		t.Fatal(err)
	}
	records := []any{map[string]any{}, map[string]any{}}
	_, err = layout.Layout(two, records, layout.Options{Fonts: fonts})
	if !errors.Is(err, layout.ErrLimitExceeded) || !strings.Contains(err.Error(), "limit-labels") {
		t.Fatalf("100 copies × 2 records: err = %v", err)
	}
	ok, err := layout.Layout(two, records[:1], layout.Options{Fonts: fonts})
	if err != nil || len(ok.Pages) != 1 || ok.Pages[0].Copies != 100 {
		t.Fatalf("100 copies × 1 record: pages=%v err=%v", ok, err)
	}

	huge, err := template.Load([]byte(`{"schemaVersion":"1.0","page":{"width":1000,"height":1000},"elements":[]}`))
	if err != nil {
		t.Fatal(err)
	}
	_, err = layout.Layout(huge, nil, layout.Options{Fonts: fonts})
	if !errors.Is(err, layout.ErrLimitExceeded) || !strings.Contains(err.Error(), "limit-bitmap") {
		t.Fatalf("bitmap err = %v", err)
	}

	list := load(t, `{"id":"l","type":"list","x":0,"y":0,"width":30,"height":20,"props":{"source":"items","rowHeight":5,"row":{"elements":[{"id":"r","type":"rect","x":0,"y":0,"width":10,"height":4}]}}}`)
	_, err = layout.Layout(list, map[string]any{"items": map[string]any{"nope": true}}, layout.Options{Fonts: fonts})
	if err == nil || !strings.Contains(err.Error(), "list-source") {
		t.Fatalf("list source err = %v", err)
	}
	rows := make([]any, 201)
	for i := range rows {
		rows[i] = map[string]any{}
	}
	_, err = layout.Layout(list, map[string]any{"items": rows}, layout.Options{Fonts: fonts, Limits: layout.Limits{MaxRowsPerList: 200}})
	if !errors.Is(err, layout.ErrLimitExceeded) || !strings.Contains(err.Error(), "limit-rows") {
		t.Fatalf("rows err = %v", err)
	}

	bound, err := template.Load([]byte(`{"schemaVersion":"1.0","page":{"width":40,"height":15},"dataBinding":{"mode":"perItem","source":"items"},"elements":[{"id":"t","type":"text","x":1,"y":1,"width":20,"height":8,"props":{"content":"{{$index}}","font":{"family":"SourceHanSansSC","size":8}}}]}`))
	if err != nil {
		t.Fatal(err)
	}
	doc, err = layout.Layout(bound, map[string]any{"items": "nope"}, layout.Options{Fonts: fonts})
	if err != nil {
		t.Fatal(err)
	}
	if len(doc.Pages) != 0 || len(doc.Warnings) != 1 || doc.Warnings[0].Code != "list-source" {
		t.Fatalf("pages %d warnings %+v", len(doc.Pages), doc.Warnings)
	}
}
