package expr

import (
	"fmt"
	"math"
	"strconv"
	"strings"
)

type lexer struct {
	src string
	pos int
}

func (l *lexer) eof() bool { return l.pos >= len(l.src) }

func (l *lexer) peek() byte {
	if l.eof() {
		return 0
	}
	return l.src[l.pos]
}

func (l *lexer) skipSpace() {
	for !l.eof() && (l.src[l.pos] == ' ' || l.src[l.pos] == '\t' || l.src[l.pos] == '\n' || l.src[l.pos] == '\r') {
		l.pos++
	}
}

func isNameStart(c byte) bool {
	return c == '$' || c == '_' || (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z')
}

func isNameChar(c byte) bool {
	return isNameStart(c) && c != '$' || (c >= '0' && c <= '9')
}

func (l *lexer) name() (string, error) {
	if !isNameStart(l.peek()) {
		return "", fmt.Errorf("expected name at %d", l.pos)
	}
	start := l.pos
	l.pos++
	for !l.eof() && isNameChar(l.src[l.pos]) {
		l.pos++
	}
	return l.src[start:l.pos], nil
}

func (l *lexer) digits() (string, error) {
	start := l.pos
	for !l.eof() && l.src[l.pos] >= '0' && l.src[l.pos] <= '9' {
		l.pos++
	}
	if start == l.pos {
		return "", fmt.Errorf("expected digits at %d", l.pos)
	}
	return l.src[start:l.pos], nil
}

func (l *lexer) path() ([]string, error) {
	first, err := l.name()
	if err != nil {
		return nil, err
	}
	segs := []string{first}
	for !l.eof() {
		switch l.peek() {
		case '.':
			l.pos++
			var s string
			if c := l.peek(); c >= '0' && c <= '9' {
				s, err = l.digits()
			} else {
				s, err = l.name()
			}
			if err != nil {
				return nil, err
			}
			segs = append(segs, s)
		case '[':
			l.pos++
			l.skipSpace()
			s, err := l.digits()
			if err != nil {
				return nil, err
			}
			l.skipSpace()
			if l.peek() != ']' {
				return nil, fmt.Errorf("expected ] at %d", l.pos)
			}
			l.pos++
			segs = append(segs, s)
		default:
			return segs, nil
		}
	}
	return segs, nil
}

func (l *lexer) literal() (any, bool, error) {
	c := l.peek()
	switch {
	case c == '\'' || c == '"':
		q := c
		l.pos++
		var sb strings.Builder
		for {
			if l.eof() {
				return nil, false, fmt.Errorf("unterminated string")
			}
			ch := l.src[l.pos]
			if ch == '\\' && l.pos+1 < len(l.src) {
				n := l.src[l.pos+1]
				if n == q || n == '\\' {
					sb.WriteByte(n)
					l.pos += 2
					continue
				}
			}
			if ch == q {
				l.pos++
				return sb.String(), true, nil
			}
			sb.WriteByte(ch)
			l.pos++
		}
	case c == '-' || (c >= '0' && c <= '9'):
		start := l.pos
		l.pos++
		for !l.eof() && (l.src[l.pos] >= '0' && l.src[l.pos] <= '9' || l.src[l.pos] == '.') {
			l.pos++
		}
		if !l.eof() && (l.src[l.pos] == 'e' || l.src[l.pos] == 'E') {
			l.pos++
			if !l.eof() && (l.src[l.pos] == '+' || l.src[l.pos] == '-') {
				l.pos++
			}
			for !l.eof() && l.src[l.pos] >= '0' && l.src[l.pos] <= '9' {
				l.pos++
			}
		}
		raw := l.src[start:l.pos]
		f, err := strconv.ParseFloat(raw, 64)
		if err != nil || math.IsNaN(f) {
			return nil, false, fmt.Errorf("invalid number %q", raw)
		}
		return f, true, nil
	}
	for _, kw := range []struct {
		s string
		v any
	}{{"true", true}, {"false", false}, {"null", nil}} {
		if strings.HasPrefix(l.src[l.pos:], kw.s) {
			end := l.pos + len(kw.s)
			if end == len(l.src) || !isNameChar(l.src[end]) {
				l.pos = end
				return kw.v, true, nil
			}
		}
	}
	return nil, false, nil
}

func parsePipeline(src string) (*pipeline, error) {
	l := &lexer{src: src}
	l.skipSpace()
	p := &pipeline{src: src}
	lit, ok, err := l.literal()
	if err != nil {
		return nil, err
	}
	if ok {
		p.operand = operand{isLit: true, lit: lit}
	} else {
		path, err := l.path()
		if err != nil {
			return nil, err
		}
		p.operand = operand{path: path}
	}
	for {
		l.skipSpace()
		if l.eof() {
			return p, nil
		}
		if l.peek() != '|' {
			return nil, fmt.Errorf("unexpected %q at %d", l.src[l.pos:], l.pos)
		}
		l.pos++
		l.skipSpace()
		name, err := l.name()
		if err != nil {
			return nil, err
		}
		fc := filterCall{name: name}
		l.skipSpace()
		if l.peek() == '(' {
			l.pos++
			l.skipSpace()
			if l.peek() == ')' {
				l.pos++
			} else {
				for {
					l.skipSpace()
					v, ok, err := l.literal()
					if err != nil {
						return nil, err
					}
					if !ok {
						return nil, fmt.Errorf("filter %s: arguments must be literals", name)
					}
					fc.args = append(fc.args, v)
					l.skipSpace()
					if l.peek() == ',' {
						l.pos++
						continue
					}
					if l.peek() == ')' {
						l.pos++
						break
					}
					return nil, fmt.Errorf("filter %s: expected , or )", name)
				}
			}
		}
		if _, ok := filters[name]; !ok {
			return nil, fmt.Errorf("unknown filter %q", name)
		}
		p.filters = append(p.filters, fc)
	}
}
