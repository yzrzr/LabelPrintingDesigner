package template_test

import (
	"strings"
	"testing"

	"github.com/yzrzr/LabelPrintingDesigner/go/internal/template"
)

func loadStackTpl(elements string) (*template.Template, error) {
	return template.Load([]byte(`{"schemaVersion":"1.1","page":{"width":60,"height":40},"elements":[` + elements + `]}`))
}

func stackText(id, content string) string {
	return `{"id":"` + id + `","type":"text","x":0,"y":0,"width":20,"height":5,"props":{"content":"` + content + `","font":{"family":"Noto Sans SC","size":10}}}`
}

func stackOf(id string, children ...string) string {
	return `{"id":"` + id + `","type":"stack","x":1,"y":1,"width":30,"height":20,"props":{"elements":[` + strings.Join(children, ",") + `]}}`
}

func TestLoadStack(t *testing.T) {
	tpl, err := loadStackTpl(stackOf("s1", stackText("a", "A"), stackText("b", "B")))
	if err != nil {
		t.Fatal(err)
	}
	st := tpl.Elements[0].Stack
	if st == nil || len(st.Elements) != 2 {
		t.Fatalf("stack children = %+v", st)
	}
	if st.Elements[0].Text.Content != "A" || st.Elements[1].Text.Content != "B" {
		t.Errorf("unexpected children content")
	}
}

func TestStackChildIDsAreGlobal(t *testing.T) {
	_, err := loadStackTpl(stackText("dup", "X") + "," + stackOf("s1", stackText("dup", "Y")))
	if err == nil || !strings.Contains(err.Error(), "duplicate element id") {
		t.Fatalf("err = %v, want duplicate element id", err)
	}
}

func TestStackRejectsNestedList(t *testing.T) {
	list := `{"id":"l","type":"list","x":0,"y":0,"width":10,"height":10,"props":{"source":"items","itemAlias":"it","rowHeight":5,"row":{"elements":[]}}}`
	_, err := loadStackTpl(stackOf("s1", list))
	if err == nil || !strings.Contains(err.Error(), "schema validation failed") {
		t.Fatalf("err = %v, want schema validation failed", err)
	}
}
