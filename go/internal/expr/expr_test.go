package expr

import (
	"strings"
	"testing"
	"time"
)

func TestInterpolate(t *testing.T) {
	root := map[string]any{
		"order": map[string]any{"no": "SO1", "total": 1234.5, "items": []any{map[string]any{"name": "苹果"}}},
		"phone": "13812345678",
		"n":     7.0,
		"price": 99.5,
		"neg":   -1.0,
		"half":  1.005,
		"empty": "",
		"date":  "2026-10-21T09:30:05+08:00",
		"day":   "2026-01-02",
		"ms":    1792540800000.0,
		"text":  "  Hello World  ",
		"cn":    "标签打印设计器",
	}
	scope := &Scope{Root: root}
	var warnings []string
	env := &Env{Location: time.FixedZone("CST", 8*3600), Warn: func(code, msg string) { warnings = append(warnings, code) }}
	cases := []struct{ in, want string }{
		{"固定文本", "固定文本"},
		{"订单号：{{order.no}}", "订单号：SO1"},
		{`\{{ literal`, "{{ literal"},
		{"{{ order.total | number(2, ',') }}", "1,234.50"},
		{"{{price | currency('¥', 2)}}", "¥99.50"},
		{"{{neg | currency}}", "-¥1.00"},
		{"{{half | number(2)}}", "1.01"},
		{"{{n | pad(4)}}", "0007"},
		{"{{phone | mask(3, 4)}}", "138****5678"},
		{"{{empty | default('-')}}", "-"},
		{"{{missing | default('无')}}", "无"},
		{"{{order.items[0].name}}/{{order.items.0.name}}", "苹果/苹果"},
		{"{{date | date('MM-DD HH:mm:ss')}}", "10-21 09:30:05"},
		{"{{day | date('YYYY年M月D日')}}", "2026年1月2日"},
		{"{{ms | date('YYYY-MM-DD HH:mm')}}", "2026-10-21 08:00"},
		{"{{text | trim | upper}}", "HELLO WORLD"},
		{"{{cn | substr(2, 2)}}", "打印"},
		{"{{cn | replace('设计器', '')}}", "标签打印"},
		{"{{n}}|{{price}}|{{order.total}}", "7|99.5|1234.5"},
	}
	for _, c := range cases {
		got, err := Interpolate(c.in, scope, env)
		if err != nil {
			t.Errorf("%s: %v", c.in, err)
			continue
		}
		if got != c.want {
			t.Errorf("%s = %q, want %q", c.in, got, c.want)
		}
	}
	if !strings.Contains(strings.Join(warnings, ","), "variable-missing") {
		t.Errorf("missing variable should warn, got %v", warnings)
	}
}

func TestErrors(t *testing.T) {
	for _, in := range []string{"{{order.no", "{{ x | nope }}", "{{ x | number( }}", "{{ 'unterminated }}"} {
		if _, err := Interpolate(in, &Scope{Root: map[string]any{}}, nil); err == nil {
			t.Errorf("%q: expected error", in)
		}
	}
}

func TestCondition(t *testing.T) {
	scope := &Scope{Root: map[string]any{"yes": true, "zero": 0.0, "list": []any{}, "s": "x"}}
	cases := map[string]bool{"yes": true, "!yes": false, "zero": false, "list": false, "s": true, "missing": false, " ! missing ": true}
	for cond, want := range cases {
		if got, ok := Condition(scope, nil, cond); !ok || got != want {
			t.Errorf("Condition(%q) = %v,%v want %v", cond, got, ok, want)
		}
	}
	if got, ok := Condition(scope, nil, "s == 'x' && !zero"); !ok || !got {
		t.Errorf("expression: got %v,%v", got, ok)
	}
	for _, bad := range []string{"a > ", "a = 1", "(a", "a == 1 == 1", "a b"} {
		if got, ok := Condition(scope, nil, bad); ok || !got {
			t.Errorf("%q: bad syntax should be visible and not ok, got %v,%v", bad, got, ok)
		}
		if CheckCondition(bad) == nil {
			t.Errorf("%q: CheckCondition should fail", bad)
		}
	}
}

func TestScopeShadowing(t *testing.T) {
	root := &Scope{Root: map[string]any{"item": "root", "x": "rx"}}
	child := root.With(map[string]any{"item": map[string]any{"name": "row"}})
	got, _ := Interpolate("{{item.name}}-{{x}}", child, nil)
	if got != "row-rx" {
		t.Errorf("got %q", got)
	}
}
