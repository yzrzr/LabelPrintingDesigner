package expr

import (
	"fmt"
	"math"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"unicode/utf8"
)

// visibleIf conditions, spec/docs/expression.md §5.
// web/packages/core/src/expr/index.ts implements the same rules.

type condKind int

const (
	condLiteral condKind = iota
	condPath
	condPipeline
	condNot
	condAnd
	condOr
	condCompare
)

type condNode struct {
	kind        condKind
	value       any
	path        []string
	pipe        *pipeline
	op          string
	left, right *condNode
}

type condToken struct {
	op   string // operator, or "" for an operand
	node *condNode
	end  bool
	at   int
}

var (
	condOperators  = []string{"&&", "||", "==", "!=", ">=", "<=", ">", "<", "!", "(", ")"}
	condCompareOps = map[string]bool{"==": true, "!=": true, ">": true, ">=": true, "<": true, "<=": true}
	condNumberRE   = regexp.MustCompile(`^-?(?:\d+(?:\.\d+)?|\.\d+)(?:[eE][+-]?\d+)?`)
	numericTextRE  = regexp.MustCompile(`^[ \t\n\r]*[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?[ \t\n\r]*$`)
)

type condResult struct {
	node *condNode
	err  error
}

var condCache = struct {
	sync.Mutex
	m map[string]condResult
}{m: map[string]condResult{}}

// Condition evaluates a visibleIf. Empty is visible. ok is false when the
// expression cannot be parsed; the element is then shown. Variable lookups
// never warn (a missing path is null); env supplies the time zone for filters.
func Condition(scope *Scope, env *Env, cond string) (visible bool, ok bool) {
	if strings.TrimSpace(cond) == "" {
		return true, true
	}
	node, err := parseConditionCached(cond)
	if err != nil {
		return true, false
	}
	quiet := &Env{Location: env.loc()}
	return Truthy(node.eval(scope, quiet)), true
}

// CheckCondition reports why a visibleIf cannot be parsed, or nil.
func CheckCondition(cond string) error {
	if strings.TrimSpace(cond) == "" {
		return nil
	}
	_, err := parseConditionCached(cond)
	return err
}

// parseConditionCached parses a visibleIf expression. Results are cached.
func parseConditionCached(src string) (*condNode, error) {
	condCache.Lock()
	r, hit := condCache.m[src]
	condCache.Unlock()
	if hit {
		return r.node, r.err
	}
	node, err := parseCondition(src)
	condCache.Lock()
	if len(condCache.m) > 2000 {
		condCache.m = map[string]condResult{}
	}
	condCache.m[src] = condResult{node, err}
	condCache.Unlock()
	return node, err
}

type condParser struct {
	tokens []condToken
	i      int
	err    error
}

func parseCondition(src string) (*condNode, error) {
	tokens, err := tokenizeCondition(src)
	if err != nil {
		return nil, err
	}
	p := &condParser{tokens: tokens}
	node := p.or()
	if p.err == nil && !p.peek().end {
		p.fail("多出了内容，条件之间请用 && 或 || 连接")
	}
	if p.err != nil {
		return nil, p.err
	}
	return node, nil
}

func (p *condParser) peek() condToken { return p.tokens[p.i] }

func (p *condParser) isOp(op string) bool {
	t := p.peek()
	return !t.end && t.op == op
}

func (p *condParser) fail(msg string) {
	if p.err == nil {
		p.err = fmt.Errorf("expr: %s（位置 %d）", msg, p.peek().at)
	}
}

func (p *condParser) or() *condNode {
	left := p.and()
	for p.err == nil && p.isOp("||") {
		p.i++
		left = &condNode{kind: condOr, left: left, right: p.and()}
	}
	return left
}

func (p *condParser) and() *condNode {
	left := p.compare()
	for p.err == nil && p.isOp("&&") {
		p.i++
		left = &condNode{kind: condAnd, left: left, right: p.compare()}
	}
	return left
}

func (p *condParser) compare() *condNode {
	left := p.unary()
	if p.err != nil {
		return nil
	}
	t := p.peek()
	if t.end || !condCompareOps[t.op] {
		return left
	}
	p.i++
	right := p.unary()
	if p.err != nil {
		return nil
	}
	if n := p.peek(); !n.end && condCompareOps[n.op] {
		p.fail("比较不能连着写，请用 && 连接")
		return nil
	}
	return &condNode{kind: condCompare, op: t.op, left: left, right: right}
}

func (p *condParser) unary() *condNode {
	if p.isOp("!") {
		p.i++
		operand := p.unary()
		if p.err != nil {
			return nil
		}
		return &condNode{kind: condNot, left: operand}
	}
	return p.primary()
}

func (p *condParser) primary() *condNode {
	t := p.peek()
	switch {
	case t.end:
		p.fail("表达式不完整")
		return nil
	case t.op == "(":
		p.i++
		inner := p.or()
		if p.err != nil {
			return nil
		}
		if !p.isOp(")") {
			p.fail("缺少 “)”")
			return nil
		}
		p.i++
		return inner
	case t.op != "":
		p.fail(fmt.Sprintf("这里不能是 “%s”", t.op))
		return nil
	}
	p.i++
	return t.node
}

func tokenizeCondition(src string) ([]condToken, error) {
	var out []condToken
	fail := func(msg string, at int) ([]condToken, error) {
		return nil, fmt.Errorf("expr: %s（位置 %d）", msg, at)
	}
	for i := 0; i < len(src); {
		c := src[i]
		if c == ' ' || c == '\t' || c == '\n' || c == '\r' {
			i++
			continue
		}
		at := utf16Index(src, i)
		rest := src[i:]
		if strings.HasPrefix(rest, "{{") {
			end := findInterpolationEnd(src, i+2)
			if end < 0 {
				return fail("“{{” 缺少配对的 “}}”", at)
			}
			pipe, err := parsePipeline(src[i+2 : end])
			if err != nil {
				return nil, fmt.Errorf("expr: %w（位置 %d）", err, at)
			}
			out = append(out, condToken{node: &condNode{kind: condPipeline, pipe: pipe}, at: at})
			i = end + 2
			continue
		}
		if c == '\'' || c == '"' {
			var sb strings.Builder
			j := i + 1
			for {
				if j >= len(src) {
					return fail("字符串未结束", at)
				}
				ch := src[j]
				if ch == '\\' && j+1 < len(src) && (src[j+1] == '\'' || src[j+1] == '"' || src[j+1] == '\\') {
					sb.WriteByte(src[j+1])
					j += 2
					continue
				}
				if ch == c {
					break
				}
				sb.WriteByte(ch)
				j++
			}
			out = append(out, condToken{node: &condNode{kind: condLiteral, value: sb.String()}, at: at})
			i = j + 1
			continue
		}
		if op := matchCondOperator(rest); op != "" {
			out = append(out, condToken{op: op, at: at})
			i += len(op)
			continue
		}
		if m := condNumberRE.FindString(rest); m != "" {
			if len(rest) > len(m) {
				if n := rest[len(m)]; isNameChar(n) || n == '$' || n == '.' {
					return fail(fmt.Sprintf("无效的数字 “%s%c”", m, n), at)
				}
			}
			f, err := strconv.ParseFloat(m, 64)
			if err != nil && !math.IsInf(f, 0) {
				return fail(fmt.Sprintf("无效的数字 “%s”", m), at)
			}
			out = append(out, condToken{node: &condNode{kind: condLiteral, value: f}, at: at})
			i += len(m)
			continue
		}
		if isNameStart(c) {
			j := i + 1
			for j < len(src) && isNameChar(src[j]) {
				j++
			}
			word := src[i:j]
			next := byte(0)
			if j < len(src) {
				next = src[j]
			}
			if (word == "true" || word == "false" || word == "null") && next != '.' && next != '[' {
				var v any
				if word != "null" {
					v = word == "true"
				}
				out = append(out, condToken{node: &condNode{kind: condLiteral, value: v}, at: at})
				i = j
				continue
			}
			l := &lexer{src: src, pos: i}
			path, err := l.path()
			if err != nil {
				return fail("路径语法错误", at)
			}
			out = append(out, condToken{node: &condNode{kind: condPath, path: path}, at: at})
			i = l.pos
			continue
		}
		if c == '=' {
			return fail("判断相等请写 ==", at)
		}
		if c == '&' || c == '|' {
			return fail("并且写 &&，或者写 ||", at)
		}
		r, _ := utf8.DecodeRuneInString(rest)
		return fail(fmt.Sprintf("意外的字符 “%c”", r), at)
	}
	return append(out, condToken{end: true, at: utf16Index(src, len(src))}), nil
}

// utf16Index converts a byte offset to the UTF-16 offset the TS side reports.
func utf16Index(s string, byteOff int) int {
	n := 0
	for _, r := range s[:byteOff] {
		if r > 0xFFFF {
			n += 2
		} else {
			n++
		}
	}
	return n
}

func matchCondOperator(rest string) string {
	for _, op := range condOperators {
		if strings.HasPrefix(rest, op) {
			return op
		}
	}
	return ""
}

func (n *condNode) eval(scope *Scope, env *Env) any {
	switch n.kind {
	case condLiteral:
		return n.value
	case condPath:
		v, ok := LookupPath(scope, n.path)
		if !ok {
			return nil
		}
		return v
	case condPipeline:
		v, err := n.pipe.eval(scope, env)
		if err != nil {
			return nil
		}
		return v
	case condNot:
		return !Truthy(n.left.eval(scope, env))
	case condAnd:
		return Truthy(n.left.eval(scope, env)) && Truthy(n.right.eval(scope, env))
	case condOr:
		return Truthy(n.left.eval(scope, env)) || Truthy(n.right.eval(scope, env))
	case condCompare:
		return compareValues(n.op, n.left.eval(scope, env), n.right.eval(scope, env))
	}
	return nil
}

// compareValues follows the rules in expression.md §5.
func compareValues(op string, a, b any) bool {
	if op == "==" || op == "!=" {
		eq := looseEqual(a, b)
		if op == "==" {
			return eq
		}
		return !eq
	}
	o, ok := ordering(a, b)
	if !ok {
		return false
	}
	switch op {
	case ">":
		return o > 0
	case ">=":
		return o >= 0
	case "<":
		return o < 0
	}
	return o <= 0
}

func looseEqual(a, b any) bool {
	_, ab := a.(bool)
	_, bb := b.(bool)
	if ab || bb {
		return Truthy(a) == Truthy(b)
	}
	if a == nil || b == nil {
		return a == nil && b == nil
	}
	if isNumber(a) || isNumber(b) {
		x, okX := condNumber(a)
		y, okY := condNumber(b)
		return okX && okY && x == y
	}
	as, okA := a.(string)
	bs, okB := b.(string)
	return okA && okB && as == bs
}

func ordering(a, b any) (int, bool) {
	x, okX := condNumber(a)
	y, okY := condNumber(b)
	if okX && okY {
		switch {
		case x == y:
			return 0, true
		case x < y:
			return -1, true
		}
		return 1, true
	}
	as, okA := a.(string)
	bs, okB := b.(string)
	if okA && okB {
		// Byte order of UTF-8 is code point order.
		return strings.Compare(as, bs), true
	}
	return 0, false
}

func isNumber(v any) bool {
	switch v.(type) {
	case float64, float32, int, int64:
		return true
	}
	return false
}

func condNumber(v any) (float64, bool) {
	var f float64
	switch x := v.(type) {
	case float64:
		f = x
	case float32:
		f = float64(x)
	case int:
		f = float64(x)
	case int64:
		f = float64(x)
	case string:
		if !numericTextRE.MatchString(x) {
			return 0, false
		}
		n, err := strconv.ParseFloat(strings.Trim(x, " \t\n\r"), 64)
		if err != nil {
			return 0, false
		}
		f = n
	default:
		return 0, false
	}
	if math.IsNaN(f) || math.IsInf(f, 0) {
		return 0, false
	}
	return f, true
}
