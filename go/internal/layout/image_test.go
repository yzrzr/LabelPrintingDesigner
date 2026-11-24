package layout

import (
	"bytes"
	"encoding/base64"
	"encoding/json"
	"hash/crc32"
	"image"
	"image/color"
	"image/png"
	"math"
	"strings"
	"testing"
	"time"

	"github.com/yzrzr/LabelPrintingDesigner/go/internal/template"
	"github.com/yzrzr/LabelPrintingDesigner/go/internal/testutil"
)

func load(t *testing.T, elements string) *template.Template {
	t.Helper()
	tpl, err := template.Load([]byte(`{"schemaVersion":"1.0","page":{"width":60,"height":40},"elements":[` + elements + `]}`))
	if err != nil {
		t.Fatal(err)
	}
	return tpl
}

func TestCoverMatchesFullScaleOnVisibleWindow(t *testing.T) {
	const iw, ih, bw, bh = 3, 5, 8, 4
	src := make([]uint8, iw*ih)
	for i := range src {
		src[i] = uint8(i * 40)
	}
	dw, dh, err := fitSize(iw, ih, bw, bh, true)
	if err != nil {
		t.Fatal(err)
	}
	full := ScaleBilinear(src, iw, ih, dw, dh)
	ox := int(math.Floor(float64(bw-dw) / 2))
	oy := int(math.Floor(float64(bh-dh) / 2))
	vx0, vy0 := max(0, -ox), max(0, -oy)
	vx1, vy1 := min(dw, bw-ox), min(dh, bh-oy)
	if vx1 <= vx0 || vy1 <= vy0 {
		t.Fatal("empty visible window")
	}
	if (vx1-vx0)*(vy1-vy0) >= dw*dh {
		t.Fatal("cover fixture should crop")
	}
	for y := vy0; y < vy1; y++ {
		for x := vx0; x < vx1; x++ {
			if got := sampleBilinear(src, iw, ih, dw, dh, x, y); got != full[y*dw+x] {
				t.Fatalf("pixel %d,%d = %d, full scale %d", x, y, got, full[y*dw+x])
			}
		}
	}
}

func TestCoverDoesNotAllocateScaledImage(t *testing.T) {
	fonts := testutil.Fonts(t)
	src := "data:image/png;base64," + base64.StdEncoding.EncodeToString(tallPNG(t, 1, 5000))
	tpl := load(t, `{"id":"im","type":"image","x":0,"y":0,"width":20,"height":2,"props":{"src":`+quote(src)+`,"fit":"cover","dither":"none"}}`)
	start := time.Now()
	doc, err := Layout(tpl, nil, Options{Fonts: fonts})
	if err != nil {
		t.Fatal(err)
	}
	if time.Since(start) > 2*time.Second {
		t.Fatalf("cover of a 1×5000 image took %s", time.Since(start))
	}
	if len(doc.Pages) != 1 || len(doc.Pages[0].Ops) != 1 {
		t.Fatalf("ops %+v", doc.Pages)
	}
	op := doc.Pages[0].Ops[0]
	wantW, wantH := D(20, 203), D(2, 203)
	if op.W != wantW || op.H != wantH {
		t.Fatalf("bitmap %d×%d, element is %d×%d dots", op.W, op.H, wantW, wantH)
	}
}

func TestImagePixelCapAndSVG(t *testing.T) {
	fonts := testutil.Fonts(t)
	huge := "data:image/png;base64," + base64.StdEncoding.EncodeToString(pngSizeHeader(20000, 20000))
	tpl := load(t, `{"id":"im","type":"image","x":0,"y":0,"width":10,"height":10,"props":{"src":`+quote(huge)+`,"fit":"contain"}}`)
	_, err := Layout(tpl, nil, Options{Fonts: fonts})
	if err == nil || !strings.Contains(err.Error(), "image-too-large") {
		t.Fatalf("huge image err = %v", err)
	}

	svg := "data:image/svg+xml;base64," + base64.StdEncoding.EncodeToString([]byte(`<svg xmlns="http://www.w3.org/2000/svg"/>`))
	tpl = load(t, `{"id":"im","type":"image","x":0,"y":0,"width":10,"height":10,"props":{"src":`+quote(svg)+`}}`)
	doc, err := Layout(tpl, nil, Options{Fonts: fonts})
	if err != nil {
		t.Fatal(err)
	}
	if len(doc.Pages[0].Ops) != 0 {
		t.Fatal("svg should be skipped")
	}
	if len(doc.Warnings) != 1 || doc.Warnings[0].Code != "image-load-failed" {
		t.Fatalf("warnings %+v", doc.Warnings)
	}
	if _, err := Layout(tpl, nil, Options{Fonts: fonts, StrictImages: true}); err == nil || !strings.Contains(err.Error(), "svg") {
		t.Fatalf("strict svg err = %v", err)
	}
}

func TestScaledDimensionCap(t *testing.T) {
	if _, err := scaleDim(1<<20, 1<<20); err == nil || !strings.Contains(err.Error(), "image-too-large") {
		t.Fatalf("err = %v", err)
	}
}

func tallPNG(t *testing.T, w, h int) []byte {
	t.Helper()
	img := image.NewGray(image.Rect(0, 0, w, h))
	for y := 0; y < h; y++ {
		img.SetGray(0, y, color.Gray{Y: uint8(y % 256)})
	}
	var buf bytes.Buffer
	if err := png.Encode(&buf, img); err != nil {
		t.Fatal(err)
	}
	return buf.Bytes()
}

func pngSizeHeader(w, h int) []byte {
	ihdr := make([]byte, 13)
	ihdr[0], ihdr[1], ihdr[2], ihdr[3] = byte(w>>24), byte(w>>16), byte(w>>8), byte(w)
	ihdr[4], ihdr[5], ihdr[6], ihdr[7] = byte(h>>24), byte(h>>16), byte(h>>8), byte(h)
	ihdr[8] = 8
	return append(append([]byte("\x89PNG\r\n\x1a\n"), pngChunk("IHDR", ihdr)...), pngChunk("IEND", nil)...)
}

func pngChunk(typ string, data []byte) []byte {
	buf := make([]byte, 4+4+len(data)+4)
	n := len(data)
	buf[0], buf[1], buf[2], buf[3] = byte(n>>24), byte(n>>16), byte(n>>8), byte(n)
	copy(buf[4:], typ)
	copy(buf[8:], data)
	sum := crc32.ChecksumIEEE(buf[4 : 8+len(data)])
	buf[8+len(data)] = byte(sum >> 24)
	buf[9+len(data)] = byte(sum >> 16)
	buf[10+len(data)] = byte(sum >> 8)
	buf[11+len(data)] = byte(sum)
	return buf
}

func TestToGrayNRGBA64UsesHighByte(t *testing.T) {
	// R16=0x7fff, A16=0x03fc is one of the pixels where NRGBAModel's
	// premultiply round-trip changes the high byte. Go 1.24.5:
	// high byte composites to 253, NRGBAModel to 252.
	example := color.NRGBA64{R: 0x7fff, G: 0x2aaa, B: 0x8000, A: 0x03fc}
	opaque := color.NRGBA64{R: 0x80ff, G: 0x01ff, B: 0xfe10, A: 0xffff}
	img := image.NewNRGBA64(image.Rect(0, 0, 3, 1))
	img.SetNRGBA64(1, 0, example)
	img.SetNRGBA64(2, 0, opaque)
	sub := img.SubImage(image.Rect(1, 0, 3, 1)).(*image.NRGBA64)
	got := toGray(sub)
	if y := got.GrayAt(0, 0).Y; y != 253 {
		t.Fatalf("partial 16-bit gray = %d, want 253", y)
	}
	via := color.NRGBAModel.Convert(example).(color.NRGBA)
	if compositeGray(int(via.R), int(via.G), int(via.B), int(via.A)) == got.GrayAt(0, 0).Y {
		t.Fatal("NRGBAModel round-trip matched the high byte; this sample no longer shows the difference")
	}
	wantOpaque := color.NRGBAModel.Convert(opaque).(color.NRGBA)
	if got.GrayAt(1, 0).Y != compositeGray(int(wantOpaque.R), int(wantOpaque.G), int(wantOpaque.B), int(wantOpaque.A)) {
		t.Fatalf("opaque 16-bit gray = %d", got.GrayAt(1, 0).Y)
	}
}

func quote(s string) string {
	b, err := json.Marshal(s)
	if err != nil {
		panic(err)
	}
	return string(b)
}
