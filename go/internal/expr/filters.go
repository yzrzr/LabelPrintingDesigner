package expr

import (
	"fmt"
	"math"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"
)

const (
	maxFilterInt = math.MaxInt32
	maxDecimals  = 20
	maxPadLength = 1000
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

// argInt parses an integer filter argument. A missing argument is def.
// A value of the wrong type warns filter-type; a number or string that is
// not a finite int32 warns filter-input. Both cases return def.
func argInt(args []any, i int, def int, env *Env) int {
	n, _ := argIntOK(args, i, def, env)
	return n
}

func argIntOK(args []any, i int, def int, env *Env) (int, bool) {
	if i >= len(args) || args[i] == nil {
		return def, false
	}
	switch c := args[i].(type) {
	case float64:
		if math.IsNaN(c) || math.IsInf(c, 0) || c > maxFilterInt || c < -maxFilterInt {
			env.warn("filter-input", "integer argument out of range")
			return def, false
		}
		return int(c), true
	case string:
		s := strings.TrimSpace(c)
		if s == "" || !strictInt(s) {
			env.warn("filter-input", "integer argument %q", c)
			return def, false
		}
		n, err := strconv.ParseInt(s, 10, 32)
		if err != nil {
			env.warn("filter-input", "integer argument %q", c)
			return def, false
		}
		return int(n), true
	default:
		env.warn("filter-type", "integer argument has type %T", args[i])
		return def, false
	}
}

func strictInt(s string) bool {
	if s == "" {
		return false
	}
	i := 0
	if s[0] == '-' {
		if len(s) == 1 {
			return false
		}
		i = 1
	}
	for ; i < len(s); i++ {
		if s[i] < '0' || s[i] > '9' {
			return false
		}
	}
	return true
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
		if math.IsNaN(c) || math.IsInf(c, 0) {
			return 0, false
		}
		return c, true
	case int:
		return float64(c), true
	case int64:
		return float64(c), true
	case string:
		f, err := strconv.ParseFloat(strings.TrimSpace(c), 64)
		if err != nil || math.IsNaN(f) || math.IsInf(f, 0) {
			return 0, false
		}
		return f, true
	}
	return 0, false
}

// numberWarnCode is filter-input for strings and non-finite numbers, and
// filter-type for booleans, objects and arrays.
func numberWarnCode(v any) string {
	switch v.(type) {
	case string, float64, int, int64:
		return "filter-input"
	default:
		return "filter-type"
	}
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
			env.warn(numberWarnCode(v), "number: %v is not a number", v)
		}
		return v, nil
	}
	return FormatFixed(f, decimals(args, 0, 0, env), argString(args, 1, "")), nil
}

func fCurrency(v any, args []any, env *Env) (any, error) {
	f, ok := toFloat(v)
	if !ok {
		if v != nil {
			env.warn(numberWarnCode(v), "currency: %v is not a number", v)
		}
		return v, nil
	}
	sym := argString(args, 0, "¥")
	s := FormatFixed(f, decimals(args, 1, 2, env), "")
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

func decimals(args []any, i, def int, env *Env) int {
	n := argInt(args, i, def, env)
	if n < 0 {
		env.warn("filter-input", "decimals %d clamped to 0", n)
		return 0
	}
	if n > maxDecimals {
		env.warn("filter-input", "decimals %d clamped to %d", n, maxDecimals)
		return maxDecimals
	}
	return n
}

func fSubstr(v any, args []any, env *Env) (any, error) {
	r := runes(ToString(v, env))
	start := argInt(args, 0, 0, env)
	if start < 0 {
		start = 0
	}
	if start > len(r) {
		return "", nil
	}
	end := int64(len(r))
	if n, ok := argIntOK(args, 1, 0, env); ok {
		if n < 0 {
			n = 0
		}
		end = int64(start) + int64(n)
		if end > int64(len(r)) {
			end = int64(len(r))
		}
	}
	return string(r[start:int(end)]), nil
}

func fillChar(args []any, i int, def string) string {
	ch := argString(args, i, def)
	if ch == "" {
		ch = def
	}
	r, _ := utf8.DecodeRuneInString(ch)
	if r == utf8.RuneError && ch != "\uFFFD" {
		return def
	}
	return string(r)
}

func fPad(v any, args []any, env *Env) (any, error) {
	s := ToString(v, env)
	n := argInt(args, 0, 0, env)
	if n < 0 {
		n = 0
	}
	if n > maxPadLength {
		env.warn("filter-input", "pad length %d clamped to %d", n, maxPadLength)
		n = maxPadLength
	}
	ch := fillChar(args, 1, "0")
	have := utf8.RuneCountInString(s)
	if have >= n {
		return s, nil
	}
	return strings.Repeat(ch, n-have) + s, nil
}

func fMask(v any, args []any, env *Env) (any, error) {
	r := runes(ToString(v, env))
	keepStart := argInt(args, 0, 3, env)
	keepEnd := argInt(args, 1, 4, env)
	if keepStart < 0 {
		keepStart = 0
	}
	if keepEnd < 0 {
		keepEnd = 0
	}
	if keepStart > len(r) {
		keepStart = len(r)
	}
	if keepEnd > len(r) {
		keepEnd = len(r)
	}
	ch := fillChar(args, 2, "*")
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
