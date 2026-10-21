package main

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"flag"
	"fmt"
	"image"
	"image/color"
	"image/png"
	"os"
	"path/filepath"

	"github.com/yzrzr/LabelPrintingDesigner/go/label"
	"github.com/yzrzr/LabelPrintingDesigner/go/printer"
	"github.com/yzrzr/LabelPrintingDesigner/go/tspl"
)

// calibTemplate is the 60×40mm origin/polarity label: a 1-dot frame on the
// label edge, a 4mm square in the top-left corner, mm rulers on all four
// edges, a large variant letter and 1-dot / 2-dot test patterns.
func calibTemplate() map[string]any {
	var els []any
	line := func(id string, x, y, x2, y2 float64) {
		els = append(els, map[string]any{
			"id": id, "type": "line", "x": x, "y": y, "width": abs(x2), "height": abs(y2),
			"props": map[string]any{"x2": x2, "y2": y2, "thickness": 0.125},
		})
	}
	text := func(id string, x, y, w, h, size float64, content, align string, weight int) {
		els = append(els, map[string]any{
			"id": id, "type": "text", "x": x, "y": y, "width": w, "height": h,
			"props": map[string]any{
				"content": content, "align": align, "vAlign": "middle", "overflow": "shrink", "minFontSize": 4,
				"font": map[string]any{"family": "SourceHanSansSC", "size": size, "weight": weight},
			},
		})
	}
	tick := func(k int) float64 {
		switch {
		case k%10 == 0:
			return 3
		case k%5 == 0:
			return 2
		}
		return 1
	}
	els = append(els,
		map[string]any{"id": "frame", "type": "rect", "x": 0, "y": 0, "width": 60, "height": 40, "props": map[string]any{"borderWidth": 0.125}},
		map[string]any{"id": "corner", "type": "rect", "x": 0, "y": 0, "width": 4, "height": 4, "props": map[string]any{"fill": "black", "borderWidth": 0}},
	)
	for k := 5; k < 60; k++ {
		line(fmt.Sprintf("top%d", k), float64(k), 0, 0, tick(k))
		if k%5 == 0 {
			line(fmt.Sprintf("bottom%d", k), float64(k), 40-tick(k), 0, tick(k))
		}
		if k%10 == 0 {
			text(fmt.Sprintf("topNum%d", k), float64(k)-3, 3.1, 6, 2.6, 5, fmt.Sprint(k), "center", 400)
		}
	}
	for k := 5; k < 40; k++ {
		line(fmt.Sprintf("left%d", k), 0, float64(k), tick(k), 0)
		if k%5 == 0 {
			line(fmt.Sprintf("right%d", k), 60-tick(k), float64(k), tick(k), 0)
		}
		if k%10 == 0 {
			text(fmt.Sprintf("leftNum%d", k), 3.2, float64(k)-1.3, 5, 2.6, 5, fmt.Sprint(k), "left", 400)
		}
	}
	text("variant", 14, 5, 32, 14, 30, "{{variant}}", "center", 700)
	text("note", 8, 19.5, 44, 3.6, 7, "{{note}}", "center", 700)
	text("hint", 8, 23.2, 44, 3.4, 6, "左上角方块应紧贴标签角，四周 1 点细框都应打出", "center", 400)
	for i, p := range []struct{ id, kind string }{{"checker1", "checker1"}, {"checker2", "checker2"}, {"lines1", "lines1"}} {
		els = append(els, map[string]any{
			"id": p.id, "type": "image", "x": 9 + float64(float64(i)*15), "y": 28, "width": 12, "height": 6,
			"props": map[string]any{"src": pattern(p.kind, 96, 48), "fit": "none", "dither": "none"},
		})
	}
	return map[string]any{
		"schemaVersion": "1.0",
		"meta": map[string]any{
			"id": "m0_calib_60x40", "name": "M0 校准 60×40", "version": "1.0.0",
			"description": "实机校准：1 点外框贴边、左上角 4mm 方块、四边毫米刻度、大字母（极性/序号）、1 点与 2 点测试图案。",
		},
		"unit":         "mm",
		"page":         map[string]any{"width": 60, "height": 40, "media": map[string]any{"type": "gap", "gap": 2}},
		"printProfile": map[string]any{"dpi": 203},
		"elements":     els,
	}
}

func abs(v float64) float64 {
	if v < 0 {
		return -v
	}
	return v
}

// pattern returns a data URL PNG: 1-dot checkerboard, 2-dot checkerboard or
// alternating 1-dot horizontal lines.
func pattern(kind string, w, h int) string {
	img := image.NewGray(image.Rect(0, 0, w, h))
	for y := 0; y < h; y++ {
		for x := 0; x < w; x++ {
			black := false
			switch kind {
			case "checker1":
				black = (x+y)%2 == 0
			case "checker2":
				black = (x/2+y/2)%2 == 0
			case "lines1":
				black = y%2 == 0
			}
			v := uint8(255)
			if black {
				v = 0
			}
			img.SetGray(x, y, color.Gray{Y: v})
		}
	}
	var buf bytes.Buffer
	_ = png.Encode(&buf, img)
	return "data:image/png;base64," + base64.StdEncoding.EncodeToString(buf.Bytes())
}

type calibOutput struct {
	name, desc string
	data       any
	copies     int
	invert     *bool
}

func cmdCalib(ctx context.Context, args []string) error {
	fs := flag.NewFlagSet("calib", flag.ContinueOnError)
	var pf printerFlags
	pf.register(fs, false)
	out := fs.String("out", "calib", "输出目录")
	fonts := fs.String("fonts", "", "字体清单 manifest.json 或其所在目录")
	if err := fs.Parse(args); err != nil {
		return err
	}
	prof, err := pf.loadProfile(fs)
	if err != nil {
		return err
	}
	reg, _, err := loadFonts(*fonts)
	if err != nil {
		return err
	}
	if err := os.MkdirAll(filepath.Join(*out, "templates"), 0o755); err != nil {
		return err
	}
	if err := os.MkdirAll(filepath.Join(*out, "preview"), 0o755); err != nil {
		return err
	}
	tplJSON, _ := json.MarshalIndent(calibTemplate(), "", "  ")
	tpl, err := label.LoadTemplate(tplJSON)
	if err != nil {
		return fmt.Errorf("calib template: %w", err)
	}
	write := func(rel string, b []byte) error {
		fmt.Println("  ", rel)
		return os.WriteFile(filepath.Join(*out, rel), b, 0o644)
	}
	fmt.Printf("生成校准文件 → %s（配置档 %s，bitmapInvert=%v，原点偏移 %d,%d）\n",
		*out, prof.ID, prof.Invert(), prof.OriginOffsetDots.X, prof.OriginOffsetDots.Y)

	if err := write("01-selftest.tspl", []byte("SELFTEST\r\n")); err != nil {
		return err
	}
	gap := tspl.AppendSetup(nil, tspl.Setup{WidthMm: 60, HeightMm: 40, Media: printer.Media{Type: "gap", GapMm: 2}, Speed: 4, Density: 8})
	if err := write("02-gapdetect.tspl", tspl.AppendCommand(gap, "GAPDETECT")); err != nil {
		return err
	}
	native := tspl.AppendSetup(nil, tspl.Setup{WidthMm: 60, HeightMm: 40, Media: printer.Media{Type: "gap", GapMm: 2}, Speed: 4, Density: 8})
	for _, c := range []string{"CLS", "BOX 8,8,472,312,2", "BAR 0,0,480,4", `TEXT 40,40,"3",0,1,1,"TSPL OK"`, `TEXT 40,90,"2",0,1,1,"60x40mm 203dpi"`, "PRINT 1,1"} {
		native = tspl.AppendCommand(native, c)
	}
	if err := write("03-tspl-native.tspl", native); err != nil {
		return err
	}

	on, off := true, false
	series := make([]any, 10)
	for i := range series {
		series[i] = map[string]any{"variant": fmt.Sprint(i + 1), "note": fmt.Sprintf("连续打印 %d / 10", i+1)}
	}
	outputs := []calibOutput{
		{name: "04-polarity-A", data: map[string]any{"variant": "A", "note": "极性 A：bitmapInvert = true"}, invert: &on},
		{name: "05-polarity-B", data: map[string]any{"variant": "B", "note": "极性 B：bitmapInvert = false"}, invert: &off},
		{name: "06-series-10", data: series},
		{name: "07-copies-3", data: map[string]any{"variant": "C", "note": "份数测试：同一张打 3 份"}, copies: 3},
	}
	for _, o := range outputs {
		res, err := label.Render(tpl, o.data, label.Options{Fonts: reg, Copies: o.copies, Context: ctx})
		if err != nil {
			return fmt.Errorf("%s: %w", o.name, err)
		}
		p := prof.Clone()
		if o.invert != nil {
			p.BitmapInvert = o.invert
		}
		data, warnings, err := encode(p, res.Job(o.name), 0)
		if err != nil {
			return err
		}
		printWarnings(warnings)
		if err := write(o.name+".tspl", data); err != nil {
			return err
		}
		if len(res.Pages) > 0 {
			var buf bytes.Buffer
			if err := res.Pages[0].Bitmap.WritePNG(&buf); err != nil {
				return err
			}
			if err := write(filepath.Join("preview", o.name+".png"), buf.Bytes()); err != nil {
				return err
			}
		}
	}
	if err := write(filepath.Join("templates", "calib-60x40.json"), append(tplJSON, '\n')); err != nil {
		return err
	}
	for name, d := range map[string]any{"calib-60x40.data-A.json": outputs[0].data, "calib-60x40.data-series.json": series} {
		b, _ := json.MarshalIndent(d, "", "  ")
		if err := write(filepath.Join("templates", name), append(b, '\n')); err != nil {
			return err
		}
	}
	return nil
}
