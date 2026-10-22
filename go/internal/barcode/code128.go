package barcode

import (
	"fmt"
	"strings"
)

// code128Patterns holds bar/space widths for values 0–105 plus stop (106).
var code128Patterns = [107]string{
	"212222", "222122", "222221", "121223", "121322", "131222", "122213", "122312", "132212", "221213",
	"221312", "231212", "112232", "122132", "122231", "113222", "123122", "123221", "223211", "221132",
	"221231", "213212", "223112", "312131", "311222", "321122", "321221", "312212", "322112", "322211",
	"212123", "212321", "232121", "111323", "131123", "131321", "112313", "132113", "132311", "211313",
	"231113", "231311", "112133", "112331", "132131", "113123", "113321", "133121", "313121", "211331",
	"231131", "213113", "213311", "213131", "311123", "311321", "331121", "312113", "312311", "332111",
	"314111", "221411", "431111", "111224", "111422", "121124", "121421", "141122", "141221", "112214",
	"112412", "122114", "122411", "142112", "142211", "241211", "221114", "413111", "241112", "134111",
	"111242", "121142", "121241", "114212", "124112", "124211", "411212", "421112", "421211", "212141",
	"214121", "412121", "111143", "111341", "131141", "114113", "114311", "411113", "411311", "113141",
	"114131", "311141", "411131", "211412", "211214", "211232", "2331112",
}

const (
	setA = iota
	setB
	setC
)

// Preference order for ties (layout-rules §5.1): C, B, A.
var setOrder = [3]int{setC, setB, setA}

var (
	startCode  = [3]int{103, 104, 105}
	switchCode = [3]int{101, 100, 99} // code value that switches *to* set A, B, C
)

const inf = 1 << 30

func isDigit(b byte) bool { return b >= '0' && b <= '9' }

func canConsume(s int, data string, i int) (n int, ok bool) {
	switch s {
	case setC:
		if i+1 < len(data) && isDigit(data[i]) && isDigit(data[i+1]) {
			return 2, true
		}
	case setA:
		if data[i] < 96 {
			return 1, true
		}
	case setB:
		if data[i] >= 32 && data[i] < 128 {
			return 1, true
		}
	}
	return 0, false
}

func valueIn(s int, data string, i int) int {
	switch s {
	case setC:
		return int(data[i]-'0')*10 + int(data[i+1]-'0')
	case setA:
		if data[i] < 32 {
			return int(data[i]) + 64
		}
		return int(data[i]) - 32
	default:
		return int(data[i]) - 32
	}
}

// Code128Values returns the symbol values (start, data, check) using the
// deterministic minimal-length encoding of layout-rules §5.1.
func Code128Values(data string) ([]int, error) {
	if data == "" {
		return nil, fmt.Errorf("barcode: code128 content is empty")
	}
	for i := 0; i < len(data); i++ {
		if data[i] >= 128 {
			return nil, fmt.Errorf("barcode: code128 supports ASCII only, got %q", data)
		}
	}
	n := len(data)
	// cost[i][s]: minimal symbols needed to encode data[i:] when currently in set s.
	cost := make([][3]int, n+1)
	for i := n - 1; i >= 0; i-- {
		var consume [3]int
		for s := 0; s < 3; s++ {
			consume[s] = inf
			if k, ok := canConsume(s, data, i); ok && cost[i+k][s] < inf {
				consume[s] = 1 + cost[i+k][s]
			}
		}
		for s := 0; s < 3; s++ {
			best := consume[s]
			for t := 0; t < 3; t++ {
				if t != s && consume[t] < inf && consume[t]+1 < best {
					best = consume[t] + 1
				}
			}
			cost[i][s] = best
		}
	}
	consumeCost := func(s, i int) int {
		if k, ok := canConsume(s, data, i); ok && cost[i+k][s] < inf {
			return 1 + cost[i+k][s]
		}
		return inf
	}
	cur := -1
	bestStart := inf
	for _, s := range setOrder {
		if c := consumeCost(s, 0); c < bestStart {
			bestStart, cur = c, s
		}
	}
	if cur < 0 {
		return nil, fmt.Errorf("barcode: code128 cannot encode %q", data)
	}
	values := []int{startCode[cur]}
	for i := 0; i < n; {
		if consumeCost(cur, i) == cost[i][cur] {
			k, _ := canConsume(cur, data, i)
			values = append(values, valueIn(cur, data, i))
			i += k
			continue
		}
		for _, t := range setOrder {
			if t != cur && consumeCost(t, i)+1 == cost[i][cur] {
				values = append(values, switchCode[t])
				cur = t
				break
			}
		}
	}
	sum := values[0]
	for i := 1; i < len(values); i++ {
		sum += i * values[i]
	}
	values = append(values, sum%103)
	return values, nil
}

// Code128Modules returns the module string ('1' = bar) including the stop pattern.
func Code128Modules(data string) (string, error) {
	values, err := Code128Values(data)
	if err != nil {
		return "", err
	}
	values = append(values, 106)
	var sb strings.Builder
	for _, v := range values {
		bar := true
		for _, w := range code128Patterns[v] {
			c := "0"
			if bar {
				c = "1"
			}
			sb.WriteString(strings.Repeat(c, int(w-'0')))
			bar = !bar
		}
	}
	return sb.String(), nil
}
