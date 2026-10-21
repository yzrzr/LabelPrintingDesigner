package barcode

// Mask selection per layout-rules §6. The symbol from the encoder is
// re-masked with every pattern and the one with the lowest penalty wins
// (ties go to the lower pattern number), so the result does not depend on
// the encoder library's own penalty implementation.

var ecFormatBits = map[string]int{"L": 1, "M": 0, "Q": 3, "H": 2}

func maskBit(mask, i, j int) bool { // i = row, j = column
	switch mask {
	case 0:
		return (i+j)%2 == 0
	case 1:
		return i%2 == 0
	case 2:
		return j%3 == 0
	case 3:
		return (i+j)%3 == 0
	case 4:
		return (i/2+j/3)%2 == 0
	case 5:
		return (i*j)%2+(i*j)%3 == 0
	case 6:
		return ((i*j)%2+(i*j)%3)%2 == 0
	default:
		return ((i+j)%2+(i*j)%3)%2 == 0
	}
}

func alignmentPositions(ver int) []int {
	if ver == 1 {
		return nil
	}
	n := ver/7 + 2
	step := 26
	if ver != 32 {
		step = (ver*4 + n*2 + 1) / (n*2 - 2) * 2
	}
	out := make([]int, n)
	out[0] = 6
	for i, pos := n-1, ver*4+10; i >= 1; i, pos = i-1, pos-step {
		out[i] = pos
	}
	return out
}

// functionModules marks finder, separator, timing, alignment, format and
// version areas and the dark module.
func functionModules(ver int) [][]bool {
	n := ver*4 + 17
	f := make([][]bool, n)
	for i := range f {
		f[i] = make([]bool, n)
	}
	box := func(r0, c0, h, w int) {
		for r := max(0, r0); r < min(n, r0+h); r++ {
			for c := max(0, c0); c < min(n, c0+w); c++ {
				f[r][c] = true
			}
		}
	}
	box(0, 0, 9, 9)
	box(0, n-8, 9, 8)
	box(n-8, 0, 8, 9)
	for k := 0; k < n; k++ {
		f[6][k], f[k][6] = true, true
	}
	al := alignmentPositions(ver)
	for _, a := range al {
		for _, b := range al {
			last := al[len(al)-1]
			if (a == 6 && b == 6) || (a == 6 && b == last) || (a == last && b == 6) {
				continue
			}
			box(a-2, b-2, 5, 5)
		}
	}
	if ver >= 7 {
		box(0, n-11, 6, 3)
		box(n-11, 0, 3, 6)
	}
	return f
}

func formatBits(ec string, mask int) int {
	data := ecFormatBits[ec]<<3 | mask
	rem := data
	for i := 0; i < 10; i++ {
		rem = rem<<1 ^ (rem>>9)*0x537
	}
	return (data<<10 | rem) ^ 0x5412
}

// formatCells lists the module positions (row, column) of format bit i, both copies.
func formatCells(n, i int) [2][2]int {
	var a, b [2]int
	switch {
	case i < 6:
		a = [2]int{i, 8}
	case i == 6:
		a = [2]int{7, 8}
	case i == 7:
		a = [2]int{8, 8}
	case i == 8:
		a = [2]int{8, 7}
	default:
		a = [2]int{8, 14 - i}
	}
	if i < 8 {
		b = [2]int{8, n - 1 - i}
	} else {
		b = [2]int{n - 15 + i, 8}
	}
	return [2][2]int{a, b}
}

func putFormat(m [][]bool, ec string, mask int) {
	n := len(m)
	bits := formatBits(ec, mask)
	for i := 0; i < 15; i++ {
		for _, c := range formatCells(n, i) {
			m[c[0]][c[1]] = bits>>i&1 == 1
		}
	}
	m[n-8][8] = true
}

// readMask returns the mask pattern recorded in the symbol's format info, or -1.
func readMask(m [][]bool, ec string) int {
	n := len(m)
	for k := 0; k < 8; k++ {
		bits := formatBits(ec, k)
		ok := true
		for i := 0; i < 15 && ok; i++ {
			c := formatCells(n, i)[0]
			ok = m[c[0]][c[1]] == (bits>>i&1 == 1)
		}
		if ok {
			return k
		}
	}
	return -1
}

// QRPenalty scores a complete symbol (layout-rules §6):
// N1 3 + (run − 5) per run of ≥ 5 same-colour modules in a row or column;
// N2 3 per 2×2 same-colour block; N3 40 per 1011101 0000 / 0000 1011101
// window inside the symbol; N4 10 × floor(|20·dark − 10·total| / total).
func QRPenalty(m [][]bool) int {
	n := len(m)
	at := func(row, col int, vertical bool) bool {
		if vertical {
			return m[col][row]
		}
		return m[row][col]
	}
	p := 0
	for _, vertical := range []bool{false, true} {
		for r := 0; r < n; r++ {
			run := 0
			bits := 0
			for c := 0; c < n; c++ {
				v := at(r, c, vertical)
				if c > 0 && v == at(r, c-1, vertical) {
					run++
				} else {
					if run >= 5 {
						p += 3 + run - 5
					}
					run = 1
				}
				bits = (bits<<1)&0x7FF | b2i(v)
				if c >= 10 && (bits == 0x5D0 || bits == 0x05D) {
					p += 40
				}
			}
			if run >= 5 {
				p += 3 + run - 5
			}
		}
	}
	dark := 0
	for r := 0; r < n; r++ {
		for c := 0; c < n; c++ {
			if m[r][c] {
				dark++
			}
			if r < n-1 && c < n-1 && m[r][c] == m[r][c+1] && m[r][c] == m[r+1][c] && m[r][c] == m[r+1][c+1] {
				p += 3
			}
		}
	}
	total := n * n
	d := 20*dark - 10*total
	if d < 0 {
		d = -d
	}
	return p + 10*(d/total)
}

func b2i(v bool) int {
	if v {
		return 1
	}
	return 0
}

// remask applies the lowest-penalty mask to a symbol currently masked with
// pattern cur, rewriting the format info. It returns the new mask.
func remask(m [][]bool, ver int, ec string, cur int) int {
	n := len(m)
	f := functionModules(ver)
	data := make([][]bool, n)
	for i := range m {
		data[i] = make([]bool, n)
		for j := range m[i] {
			data[i][j] = m[i][j] != (!f[i][j] && maskBit(cur, i, j))
		}
	}
	best, bestP := -1, 0
	var bestM [][]bool
	for k := 0; k < 8; k++ {
		t := make([][]bool, n)
		for i := range data {
			t[i] = make([]bool, n)
			for j := range data[i] {
				t[i][j] = data[i][j] != (!f[i][j] && maskBit(k, i, j))
			}
		}
		putFormat(t, ec, k)
		if p := QRPenalty(t); best < 0 || p < bestP {
			best, bestP, bestM = k, p, t
		}
	}
	for i := range m {
		copy(m[i], bestM[i])
	}
	return best
}
