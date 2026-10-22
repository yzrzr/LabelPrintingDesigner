package label_test

import (
	"strings"
	"testing"

	"github.com/yzrzr/LabelPrintingDesigner/go/internal/testutil"
	"github.com/yzrzr/LabelPrintingDesigner/go/label"
)

func TestRenderMaskNegativeDoesNotPanic(t *testing.T) {
	fonts := testutil.Fonts(t)
	tpl, err := label.LoadTemplate([]byte(`{"schemaVersion":"1.0","page":{"width":40,"height":12},"elements":[{"id":"t","type":"text","x":1,"y":1,"width":36,"height":8,"props":{"content":"{{phone|mask(-1, 4)}}","font":{"family":"SourceHanSansSC","size":8}}}]}`))
	if err != nil {
		t.Fatal(err)
	}
	res, err := label.Render(tpl, map[string]any{"phone": "13812345678"}, label.Options{Fonts: fonts, Now: testutil.FixedNow, Location: testutil.Location})
	if err != nil {
		t.Fatal(err)
	}
	var text string
	for _, op := range res.IR.Pages[0].Ops {
		for _, l := range op.Lines {
			text += l.Text
		}
	}
	if !strings.Contains(text, "*******5678") {
		t.Fatalf("text %q", text)
	}
}
