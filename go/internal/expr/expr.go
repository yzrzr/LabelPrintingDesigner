// Package expr implements template strings and the P0 filter set defined in
// spec/docs/expression.md. It is a small hand-written parser; nothing is
// evaluated dynamically.
package expr

import (
	"fmt"
	"strconv"
	"strings"
	"sync"
	"time"
)

// Scope resolves the first segment of a variable path. Vars shadow the
// parent scope; Root is the data record used when no scope defines the name.
type Scope struct {
	Vars   map[string]any
	Parent *Scope
	Root   any
}

// With returns a child scope with extra variables.
func (s *Scope) With(vars map[string]any) *Scope {
	return &Scope{Vars: vars, Parent: s, Root: s.root()}
}

func (s *Scope) root() any {
	for c := s; c != nil; c = c.Parent {
		if c.Root != nil {
			return c.Root
		}
	}
	return nil
}

func (s *Scope) lookupName(name string) (any, bool) {
	for c := s; c != nil; c = c.Parent {
		if v, ok := c.Vars[name]; ok {
			return v, true
		}
	}
	if m, ok := s.root().(map[string]any); ok {
		v, ok := m[name]
		return v, ok
	}
	return nil, false
}

// Env carries evaluation settings and collects warnings.
type Env struct {
	// Location is used for dates without a zone (default time.Local).
	Location *time.Location
	// Warn receives non-fatal problems (code per ir warning codes).
	Warn func(code, message string)
}

func (e *Env) warn(code, format string, args ...any) {
	if e != nil && e.Warn != nil {
		e.Warn(code, fmt.Sprintf(format, args...))
	}
}

func (e *Env) loc() *time.Location {
	if e != nil && e.Location != nil {
		return e.Location
	}
	return time.Local
}

// Template is a parsed template string.
type Template struct {
	parts []part
}

type part struct {
	lit  string
	pipe *pipeline
}

type pipeline struct {
	src     string
	operand operand
	filters []filterCall
}

type operand struct {
	isLit bool
	lit   any
	path  []string
}

type filterCall struct {
	name string
	args []any
}

const parseCacheMax = 256

var parseCache = struct {
	mu sync.Mutex
	m  map[string]*Template
	q  []string
}{m: map[string]*Template{}}

// Parse parses a template string. Results are cached, up to parseCacheMax
// distinct strings (oldest dropped first).
func Parse(s string) (*Template, error) {
	parseCache.mu.Lock()
	if t, ok := parseCache.m[s]; ok {
		parseCache.mu.Unlock()
		return t, nil
	}
	parseCache.mu.Unlock()
	t, err := parse(s)
	if err != nil {
		return nil, err
	}
	parseCache.mu.Lock()
	defer parseCache.mu.Unlock()
	if _, ok := parseCache.m[s]; !ok {
		if len(parseCache.q) >= parseCacheMax {
			delete(parseCache.m, parseCache.q[0])
			parseCache.q = parseCache.q[1:]
		}
		parseCache.m[s] = t
		parseCache.q = append(parseCache.q, s)
	}
	return t, nil
}

// findInterpolationEnd returns the index of the closing "}}" that is outside
// a string literal. start is the first byte after "{{".
func findInterpolationEnd(s string, start int) int {
	var quote byte
	esc := false
	for i := start; i+1 < len(s); i++ {
		c := s[i]
		if quote != 0 {
			if esc {
				esc = false
				continue
			}
			if c == '\\' {
				esc = true
				continue
			}
			if c == quote {
				quote = 0
			}
			continue
		}
		if c == '"' || c == '\'' {
			quote = c
			continue
		}
		if c == '}' && s[i+1] == '}' {
			return i
		}
	}
	return -1
}

func parse(s string) (*Template, error) {
	t := &Template{}
	var lit strings.Builder
	for i := 0; i < len(s); {
		if strings.HasPrefix(s[i:], `\{{`) {
			lit.WriteString("{{")
			i += 3
			continue
		}
		if strings.HasPrefix(s[i:], "{{") {
			end := findInterpolationEnd(s, i+2)
			if end < 0 {
				return nil, fmt.Errorf("expr: unterminated {{ in %q", s)
			}
			src := s[i+2 : end]
			p, err := parsePipeline(src)
			if err != nil {
				return nil, fmt.Errorf("expr: %q: %w", src, err)
			}
			if lit.Len() > 0 {
				t.parts = append(t.parts, part{lit: lit.String()})
				lit.Reset()
			}
			t.parts = append(t.parts, part{pipe: p})
			i = end + 2
			continue
		}
		lit.WriteByte(s[i])
		i++
	}
	if lit.Len() > 0 {
		t.parts = append(t.parts, part{lit: lit.String()})
	}
	return t, nil
}

// IsStatic reports whether the template has no interpolations.
func (t *Template) IsStatic() bool {
	for _, p := range t.parts {
		if p.pipe != nil {
			return false
		}
	}
	return true
}

// Eval renders the template string in scope.
func (t *Template) Eval(scope *Scope, env *Env) (string, error) {
	var sb strings.Builder
	for _, p := range t.parts {
		if p.pipe == nil {
			sb.WriteString(p.lit)
			continue
		}
		v, err := p.pipe.eval(scope, env)
		if err != nil {
			return "", err
		}
		sb.WriteString(ToString(v, env))
	}
	return sb.String(), nil
}

// Interpolate parses and evaluates s.
func Interpolate(s string, scope *Scope, env *Env) (string, error) {
	if !strings.Contains(s, "{{") {
		return s, nil
	}
	t, err := Parse(s)
	if err != nil {
		return "", err
	}
	return t.Eval(scope, env)
}

func (p *pipeline) eval(scope *Scope, env *Env) (any, error) {
	var v any
	if p.operand.isLit {
		v = p.operand.lit
	} else {
		var ok bool
		v, ok = LookupPath(scope, p.operand.path)
		if !ok {
			env.warn("variable-missing", "variable %s is missing", strings.Join(p.operand.path, "."))
		}
	}
	for _, f := range p.filters {
		fn, ok := filters[f.name]
		if !ok {
			return nil, fmt.Errorf("expr: unknown filter %q", f.name)
		}
		var err error
		v, err = fn(v, f.args, env)
		if err != nil {
			return nil, fmt.Errorf("expr: %s: %w", f.name, err)
		}
	}
	return v, nil
}

// LookupPath resolves a parsed path in scope.
func LookupPath(scope *Scope, path []string) (any, bool) {
	if len(path) == 0 {
		return nil, false
	}
	v, ok := scope.lookupName(path[0])
	if !ok {
		return nil, false
	}
	for _, seg := range path[1:] {
		switch c := v.(type) {
		case map[string]any:
			v, ok = c[seg]
			if !ok {
				return nil, false
			}
		case []any:
			i, err := strconv.Atoi(seg)
			if err != nil || i < 0 || i >= len(c) {
				return nil, false
			}
			v = c[i]
		default:
			return nil, false
		}
	}
	return v, true
}

// Lookup parses a dotted path (e.g. "order.items[0].name") and resolves it.
func Lookup(scope *Scope, path string) (any, bool, error) {
	l := &lexer{src: strings.TrimSpace(path)}
	segs, err := l.path()
	if err != nil {
		return nil, false, err
	}
	l.skipSpace()
	if !l.eof() {
		return nil, false, fmt.Errorf("expr: invalid path %q", path)
	}
	v, ok := LookupPath(scope, segs)
	return v, ok, nil
}

// Truthy implements the visibleIf truth rules.
func Truthy(v any) bool {
	switch c := v.(type) {
	case nil:
		return false
	case bool:
		return c
	case float64:
		return c != 0
	case int:
		return c != 0
	case string:
		return c != ""
	case []any:
		return len(c) > 0
	}
	return true
}

// Condition evaluates a P0 visibleIf: "path" or "!path". ok is false when the
// expression uses syntax outside the P0 subset.
func Condition(scope *Scope, cond string) (visible bool, ok bool) {
	c := strings.TrimSpace(cond)
	if c == "" {
		return true, true
	}
	neg := false
	if strings.HasPrefix(c, "!") {
		neg = true
		c = strings.TrimSpace(c[1:])
	}
	v, _, err := Lookup(scope, c)
	if err != nil {
		return true, false
	}
	t := Truthy(v)
	if neg {
		t = !t
	}
	return t, true
}

// ToString converts a value to its template string form.
func ToString(v any, env *Env) string {
	switch c := v.(type) {
	case nil:
		return ""
	case string:
		return c
	case bool:
		if c {
			return "true"
		}
		return "false"
	case float64:
		return FormatNumber(c)
	case int:
		return strconv.Itoa(c)
	case int64:
		return strconv.FormatInt(c, 10)
	case time.Time:
		return c.Format(time.RFC3339)
	}
	env.warn("variable-type", "cannot print value of type %T", v)
	return ""
}

// FormatNumber returns the shortest round-trip decimal form without exponent.
func FormatNumber(f float64) string {
	return strconv.FormatFloat(f, 'f', -1, 64)
}
