package expr

import (
	"fmt"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"
)

type filterFunc func(v any, args []any, env *Env) (any, error)

var filters map[string]filterFunc

func init() {
	filters = map[string]filterFunc{
		"number":   fNumber,
		"currency": fCurrency,
		"date":     fDate,
		"default":  fDefault,
		"upper":    func(v any, _ []any, env *Env) (any, error) { return strings.ToUpper(ToString(v, env)), nil },
		"lower":    func(v any, _ []any, env *Env) (any, error) { return strings.ToLower(ToString(v, env)), nil },
		"trim":     func(v any, _ []any, env *Env) (any, error) { return strings.TrimSpace(ToString(v, env)), nil },
		"substr":   fSubstr,
		"pad":      fPad,
		"mask":     fMask,
		"replace":  fReplace,
	}
}

func argString(args []any, i int, def string) string {
	if i < len(args) && args[i] != nil {
		if s, ok := args[i].(string); ok {
			return s
		}
		return FormatNumber(toFloatOr(args[i], 0))
	}
	return def
}

func argInt(args []any, i int, def int) int {
	if i < len(args) {
		if f, ok := args[i].(float64); ok {
			return int(f)
		}
	}
	return def
}

func toFloatOr(v any, def float64) float64 {
	if f, ok := toFloat(v); ok {
		return f
	}
	return def
}

func toFloat(v any) (float64, bool) {
	switch c := v.(type) {
	case float64:
		return c, true
	case int:
		return float64(c), true
	case int64:
		return float64(c), true
	case string:
		f, err := strconv.ParseFloat(strings.TrimSpace(c), 64)
		return f, err == nil
	}
	return 0, false
}

// FormatFixed formats f with exactly decimals digits, rounding half away from
// zero on the shortest decimal representation (so 1.005 → "1.01").
func FormatFixed(f float64, decimals int, thousands string) string {
	if decimals < 0 {
		decimals = 0
	}
	neg := f < 0
	if neg {
		f = -f
	}
	s := strconv.FormatFloat(f, 'f', -1, 64)
	intPart, frac, _ := strings.Cut(s, ".")
	digits := []byte(intPart + frac)
	cut := len(intPart) + decimals
	for len(digits) < cut+1 {
		digits = append(digits, '0')
	}
	roundUp := digits[cut] >= '5'
	digits = digits[:cut]
	if roundUp {
		i := len(digits) - 1
		for ; i >= 0; i-- {
			if digits[i] == '9' {
				digits[i] = '0'
				continue
			}
			digits[i]++
			break
		}
		if i < 0 {
			digits = append([]byte{'1'}, digits...)
		}
	}
	ip := string(digits[:len(digits)-decimals])
	fp := string(digits[len(digits)-decimals:])
	if ip == "" {
		ip = "0"
	}
	if thousands != "" && len(ip) > 3 {
		var sb strings.Builder
		pre := len(ip) % 3
		if pre > 0 {
			sb.WriteString(ip[:pre])
		}
		for i := pre; i < len(ip); i += 3 {
			if sb.Len() > 0 {
				sb.WriteString(thousands)
			}
			sb.WriteString(ip[i : i+3])
		}
		ip = sb.String()
	}
	out := ip
	if decimals > 0 {
		out += "." + fp
	}
	if neg && strings.Trim(out, "0.,") != "" {
		out = "-" + out
	}
	return out
}

func fNumber(v any, args []any, env *Env) (any, error) {
	f, ok := toFloat(v)
	if !ok {
		if v != nil {
			env.warn("filter-input", "number: %v is not a number", v)
		}
		return v, nil
	}
	return FormatFixed(f, argInt(args, 0, 0), argString(args, 1, "")), nil
}

func fCurrency(v any, args []any, env *Env) (any, error) {
	f, ok := toFloat(v)
	if !ok {
		if v != nil {
			env.warn("filter-input", "currency: %v is not a number", v)
		}
		return v, nil
	}
	sym := argString(args, 0, "¥")
	s := FormatFixed(f, argInt(args, 1, 2), "")
	if strings.HasPrefix(s, "-") {
		return "-" + sym + s[1:], nil
	}
	return sym + s, nil
}

func fDefault(v any, args []any, env *Env) (any, error) {
	if v == nil {
		return argOrNil(args, 0), nil
	}
	if s, ok := v.(string); ok && s == "" {
		return argOrNil(args, 0), nil
	}
	return v, nil
}

func argOrNil(args []any, i int) any {
	if i < len(args) {
		return args[i]
	}
	return nil
}

func runes(s string) []rune { return []rune(s) }

func fSubstr(v any, args []any, env *Env) (any, error) {
	r := runes(ToString(v, env))
	start := argInt(args, 0, 0)
	if start < 0 {
		start = 0
	}
	if start > len(r) {
		return "", nil
	}
	end := len(r)
	if len(args) > 1 {
		end = start + argInt(args, 1, 0)
		if end > len(r) {
			end = len(r)
		}
		if end < start {
			end = start
		}
	}
	return string(r[start:end]), nil
}

func fPad(v any, args []any, env *Env) (any, error) {
	s := ToString(v, env)
	n := argInt(args, 0, 0)
	ch := argString(args, 1, "0")
	if ch == "" {
		ch = "0"
	}
	for utf8.RuneCountInString(s) < n {
		s = ch + s
	}
	return s, nil
}

func fMask(v any, args []any, env *Env) (any, error) {
	r := runes(ToString(v, env))
	keepStart, keepEnd := argInt(args, 0, 3), argInt(args, 1, 4)
	ch := argString(args, 2, "*")
	if len(r) <= keepStart+keepEnd {
		return string(r), nil
	}
	return string(r[:keepStart]) + strings.Repeat(ch, len(r)-keepStart-keepEnd) + string(r[len(r)-keepEnd:]), nil
}

func fReplace(v any, args []any, env *Env) (any, error) {
	from := argString(args, 0, "")
	if from == "" {
		return ToString(v, env), nil
	}
	return strings.ReplaceAll(ToString(v, env), from, argString(args, 1, "")), nil
}

// ParseDate parses the accepted date inputs (expression.md §4).
func ParseDate(v any, loc *time.Location) (time.Time, error) {
	switch c := v.(type) {
	case time.Time:
		return c, nil
	case float64:
		return time.UnixMilli(int64(c)).In(loc), nil
	case string:
		s := strings.TrimSpace(c)
		if t, err := time.Parse(time.RFC3339Nano, s); err == nil {
			return t, nil
		}
		for _, layout := range []string{"2006-01-02T15:04:05", "2006-01-02T15:04", "2006-01-02 15:04:05", "2006-01-02 15:04", "2006-01-02"} {
			if t, err := time.ParseInLocation(layout, s, loc); err == nil {
				return t, nil
			}
		}
		return time.Time{}, fmt.Errorf("cannot parse date %q", s)
	}
	return time.Time{}, fmt.Errorf("cannot parse date from %T", v)
}

var dateTokens = []string{"YYYY", "YY", "MM", "M", "DD", "D", "HH", "H", "mm", "m", "ss", "s"}

// FormatDate formats t with the expression.md date tokens.
func FormatDate(t time.Time, format string) string {
	var sb strings.Builder
	for i := 0; i < len(format); {
		matched := false
		for _, tok := range dateTokens {
			if strings.HasPrefix(format[i:], tok) {
				switch tok {
				case "YYYY":
					fmt.Fprintf(&sb, "%04d", t.Year())
				case "YY":
					fmt.Fprintf(&sb, "%02d", t.Year()%100)
				case "MM":
					fmt.Fprintf(&sb, "%02d", int(t.Month()))
				case "M":
					fmt.Fprintf(&sb, "%d", int(t.Month()))
				case "DD":
					fmt.Fprintf(&sb, "%02d", t.Day())
				case "D":
					fmt.Fprintf(&sb, "%d", t.Day())
				case "HH":
					fmt.Fprintf(&sb, "%02d", t.Hour())
				case "H":
					fmt.Fprintf(&sb, "%d", t.Hour())
				case "mm":
					fmt.Fprintf(&sb, "%02d", t.Minute())
				case "m":
					fmt.Fprintf(&sb, "%d", t.Minute())
				case "ss":
					fmt.Fprintf(&sb, "%02d", t.Second())
				case "s":
					fmt.Fprintf(&sb, "%d", t.Second())
				}
				i += len(tok)
				matched = true
				break
			}
		}
		if !matched {
			_, size := utf8.DecodeRuneInString(format[i:])
			sb.WriteString(format[i : i+size])
			i += size
		}
	}
	return sb.String()
}

func fDate(v any, args []any, env *Env) (any, error) {
	if v == nil || v == "" {
		return "", nil
	}
	t, err := ParseDate(v, env.loc())
	if err != nil {
		env.warn("filter-input", "date: %v", err)
		return v, nil
	}
	return FormatDate(t, argString(args, 0, "YYYY-MM-DD HH:mm:ss")), nil
}
