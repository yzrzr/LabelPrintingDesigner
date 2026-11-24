// Command labelprint renders label templates and prints them on a label
// printer: Windows → winspool RAW, macOS/Linux → CUPS `lp -o raw`.
//
//	labelprint printers
//	labelprint render --template t.json --data d.json --out out/ [--tspl]
//	labelprint print  --template t.json --data d.json [--printer NAME] [--copies n]
//	labelprint print  --bundle x.test-bundle.zip [--printer NAME]
//	labelprint raw    --file job.tspl [--printer NAME]
//	labelprint calib  --out dir
package main

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"os"
	"os/signal"
	"path/filepath"
	"runtime"
	"runtime/debug"
	"strings"
	"time"

	"github.com/yzrzr/LabelPrintingDesigner/go/cupsprint"
	"github.com/yzrzr/LabelPrintingDesigner/go/fontreg"
	"github.com/yzrzr/LabelPrintingDesigner/go/label"
	"github.com/yzrzr/LabelPrintingDesigner/go/printer"
	"github.com/yzrzr/LabelPrintingDesigner/go/profile"
	_ "github.com/yzrzr/LabelPrintingDesigner/go/tspl"
	_ "github.com/yzrzr/LabelPrintingDesigner/go/winprint"
)

const defaultProfile = "4barcode-3b-t362u"

var version = "dev"

const usage = `labelprint — 标签渲染与打印工具

用法：
  labelprint printers [--json]
      列出本机打印机（Windows：已安装打印机；macOS/Linux：CUPS 队列）。
  labelprint render --template t.json [--data d.json] --out 目录 [--tspl]
      渲染为 PNG（每张标签一个）与 ir.json；--tspl 同时写出 job.tspl。
  labelprint print --template t.json [--data d.json] [--printer 名称] [--copies n]
      渲染并打印。--printer 缺省取配置档中的打印机名（macOS 上自动匹配 CUPS 队列）。
  --template 也可以直接给设计器导出的测试包 x.test-bundle.zip（或用 --bundle），
      数据取包内 data.json，--data 可覆盖。
  labelprint raw --file job.tspl [--printer 名称]
      把现成的指令文件原样发送给打印机（--file - 表示标准输入）。
  labelprint calib --out 目录
      生成实机校准用的 TSPL 文件与模板。
  labelprint version

常用参数（print / raw / render）：
  --profile ID|文件      打印机配置档（缺省 4barcode-3b-t362u）
  --transport 名称       winspool-raw | cups-lp（缺省按平台自动选择）
  --invert true|false   覆盖配置档 bitmapInvert（位图极性）
  --offset-x/-y 点      覆盖配置档原点偏移
  --fonts 路径           字体清单 manifest.json 或其所在目录
运行 "labelprint <命令> -h" 查看全部参数。
`

func main() {
	if len(os.Args) < 2 {
		fmt.Fprint(os.Stderr, usage)
		os.Exit(2)
	}
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt)
	defer stop()
	cmd, args := os.Args[1], os.Args[2:]
	var err error
	switch cmd {
	case "printers":
		err = cmdPrinters(ctx, args)
	case "render":
		err = cmdRender(ctx, args)
	case "print":
		err = cmdPrint(ctx, args)
	case "raw":
		err = cmdRaw(ctx, args)
	case "calib":
		err = cmdCalib(ctx, args)
	case "version", "--version", "-v":
		printVersion()
	case "help", "-h", "--help":
		fmt.Print(usage)
	default:
		fmt.Fprintf(os.Stderr, "未知命令 %q\n\n%s", cmd, usage)
		os.Exit(2)
	}
	if err != nil {
		if !errors.Is(err, flag.ErrHelp) {
			fmt.Fprintln(os.Stderr, "错误:", err)
		}
		os.Exit(1)
	}
}

func printVersion() {
	rev := ""
	if bi, ok := debug.ReadBuildInfo(); ok {
		for _, s := range bi.Settings {
			if s.Key == "vcs.revision" && len(s.Value) >= 7 {
				rev = " " + s.Value[:7]
			}
		}
	}
	fonts := "外部字体"
	if embeddedFonts() != nil {
		fonts = "内嵌字体"
	}
	fmt.Printf("labelprint %s%s (%s/%s, %s, %s)\n", version, rev, runtime.GOOS, runtime.GOARCH, runtime.Version(), fonts)
}

// printerFlags are shared by print, raw and render.
type printerFlags struct {
	profile, transport, printer, invert string
	offsetX, offsetY                    int
	lpOptions                           multiFlag
}

type multiFlag []string

func (m *multiFlag) String() string     { return strings.Join(*m, ",") }
func (m *multiFlag) Set(v string) error { *m = append(*m, v); return nil }

func (pf *printerFlags) register(fs *flag.FlagSet, withPrinter bool) {
	fs.StringVar(&pf.profile, "profile", defaultProfile, "打印机配置档：内置 ID 或 JSON 文件路径")
	fs.StringVar(&pf.invert, "invert", "", "覆盖 bitmapInvert：true 或 false")
	fs.IntVar(&pf.offsetX, "offset-x", 0, "覆盖原点偏移 X（点，8 点 = 1mm）")
	fs.IntVar(&pf.offsetY, "offset-y", 0, "覆盖原点偏移 Y（点）")
	if withPrinter {
		fs.StringVar(&pf.printer, "printer", "", "打印机名 / CUPS 队列名（缺省取配置档）")
		fs.StringVar(&pf.transport, "transport", "", "发送通道 winspool-raw | cups-lp（缺省按平台）")
		fs.Var(&pf.lpOptions, "lp-option", "附加的 lp -o 选项（CUPS，可重复）")
	}
}

func (pf *printerFlags) loadProfile(fs *flag.FlagSet) (*profile.Profile, error) {
	prof, err := profile.Resolve(pf.profile)
	if err != nil {
		return nil, err
	}
	set := map[string]bool{}
	fs.Visit(func(f *flag.Flag) { set[f.Name] = true })
	switch pf.invert {
	case "":
	case "true", "1", "on":
		v := true
		prof.BitmapInvert = &v
	case "false", "0", "off":
		v := false
		prof.BitmapInvert = &v
	default:
		return nil, fmt.Errorf("--invert 只能是 true 或 false，收到 %q", pf.invert)
	}
	if set["offset-x"] {
		prof.OriginOffsetDots.X = pf.offsetX
	}
	if set["offset-y"] {
		prof.OriginOffsetDots.Y = pf.offsetY
	}
	return prof, nil
}

func (pf *printerFlags) open(prof *profile.Profile, logFile string, maxLabels int) (*printer.Printer, error) {
	if len(pf.lpOptions) > 0 {
		printer.DefaultRegistry.RegisterTransport(cupsprint.Transport{Options: pf.lpOptions})
	}
	opt := printer.Options{Transport: pf.transport, PrinterName: pf.printer, MaxLabels: maxLabels}
	if logFile != "" {
		opt.Log = func(e printer.LogEntry) {
			f, err := os.OpenFile(logFile, os.O_CREATE|os.O_APPEND|os.O_WRONLY, 0o644)
			if err != nil {
				fmt.Fprintln(os.Stderr, "写日志失败:", err)
				return
			}
			defer f.Close()
			b, _ := json.Marshal(e)
			f.Write(append(b, '\n'))
		}
	}
	p, err := printer.Open(prof, opt)
	if err != nil {
		return nil, err
	}
	if p.PrinterName == "" {
		return nil, fmt.Errorf("没有打印机名：请用 --printer 指定（运行 labelprint printers 查看）")
	}
	return p, nil
}

func cmdPrinters(ctx context.Context, args []string) error {
	fs := flag.NewFlagSet("printers", flag.ContinueOnError)
	transport := fs.String("transport", "", "发送通道 winspool-raw | cups-lp（缺省按平台）")
	asJSON := fs.Bool("json", false, "输出 JSON")
	if err := fs.Parse(args); err != nil {
		return err
	}
	t, err := printer.DefaultRegistry.PickTransport(*transport)
	if err != nil {
		return err
	}
	list, err := t.List(ctx)
	if err != nil {
		return err
	}
	if *asJSON {
		enc := json.NewEncoder(os.Stdout)
		enc.SetIndent("", "  ")
		return enc.Encode(map[string]any{"transport": t.Name(), "printers": list})
	}
	fmt.Printf("发送通道：%s，共 %d 台\n", t.Name(), len(list))
	prof, _ := profile.Builtin(defaultProfile)
	match, _ := printer.MatchPrinter(list, prof.WindowsPrinterName)
	for _, p := range list {
		mark := " "
		if p.Default {
			mark = "*"
		}
		fmt.Printf("%s %s\n", mark, p.Name)
		for _, kv := range [][2]string{{"端口", p.Port}, {"驱动", p.Driver}, {"设备", p.Device}, {"状态", p.Status}} {
			if kv[1] != "" {
				fmt.Printf("    %s：%s\n", kv[0], kv[1])
			}
		}
		if p.Name == match {
			fmt.Printf("    ← 配置档 %s 将使用这台打印机\n", defaultProfile)
		}
		if t.Name() == cupsprint.Name && !cupsprint.IsRawDriver(p.Driver) && p.Name == match {
			fmt.Println("    注意：该队列使用的驱动不是 Raw/通用驱动；如打印出乱码或空白，见说明「CUPS 驱动转换」一节。")
		}
	}
	if match == "" && len(list) > 0 {
		fmt.Printf("没有找到与「%s」对应的打印机，打印时请用 --printer 指定。\n", prof.WindowsPrinterName)
	}
	return nil
}

// renderFlags are shared by render and print.
type renderFlags struct {
	template, bundle, data, fonts, now, imageHosts string
	copies, maxLabels, maxRows                     int
	strictFonts                                    bool
}

func (rf *renderFlags) register(fs *flag.FlagSet) {
	fs.StringVar(&rf.template, "template", "", "模板 JSON 文件，或设计器导出的测试包 .zip")
	fs.StringVar(&rf.bundle, "bundle", "", "设计器导出的测试包 .zip（模板 + 测试数据；--data 可覆盖数据）")
	fs.StringVar(&rf.data, "data", "", "数据 JSON 文件（- 表示标准输入；缺省为空对象）")
	fs.StringVar(&rf.fonts, "fonts", "", "字体清单 manifest.json 或其所在目录")
	fs.StringVar(&rf.now, "now", "", "$now 的值（RFC 3339，缺省为当前时间）")
	fs.IntVar(&rf.copies, "copies", 0, "每张标签的份数（覆盖模板 printProfile.copies）")
	fs.IntVar(&rf.maxLabels, "max-labels", label.DefaultMaxLabels, "每个作业的最大标签数（含份数，渲染和编码都生效）")
	fs.IntVar(&rf.maxRows, "max-rows", 200, "每个列表的最大行数")
	fs.StringVar(&rf.imageHosts, "allow-image-host", "", "允许下载图片的主机名，逗号分隔；缺省不访问 http(s)")
	fs.BoolVar(&rf.strictFonts, "strict-fonts", false, "字体缺失或模板指纹不一致时报错而不是回退")
}

func (rf *renderFlags) render(ctx context.Context) (*label.Result, error) {
	if rf.bundle != "" {
		if rf.template != "" {
			return nil, errors.New("--template 与 --bundle 只能给一个")
		}
		rf.template = rf.bundle
	}
	if rf.template == "" {
		return nil, errors.New("缺少 --template 或 --bundle")
	}
	raw, err := os.ReadFile(rf.template)
	if err != nil {
		return nil, err
	}
	var (
		tpl    *label.Template
		bundle *label.Bundle
		data   any = map[string]any{}
	)
	if label.IsBundle(raw) {
		if bundle, err = label.LoadBundle(raw); err != nil {
			return nil, err
		}
		tpl = bundle.Template
		if bundle.Data != nil {
			data = bundle.Data
		}
		fmt.Fprintf(os.Stderr, "测试包：%s（%d 个文件", filepath.Base(rf.template), len(bundle.Files()))
		if bundle.Data == nil {
			fmt.Fprint(os.Stderr, "，无 data.json")
		}
		fmt.Fprintln(os.Stderr, "）")
	} else if tpl, err = label.LoadTemplate(raw); err != nil {
		return nil, fmt.Errorf("%s: %w", rf.template, err)
	}
	if rf.data != "" {
		var b []byte
		if rf.data == "-" {
			b, err = io.ReadAll(os.Stdin)
		} else {
			b, err = os.ReadFile(rf.data)
		}
		if err != nil {
			return nil, err
		}
		if data, err = label.DecodeData(b); err != nil {
			return nil, err
		}
	}
	fonts, src, err := loadFonts(rf.fonts)
	if err != nil {
		return nil, err
	}
	for _, p := range fonts.Problems {
		fmt.Fprintf(os.Stderr, "字体警告（%s）：%s\n", src, p)
	}
	opt := label.Options{
		Fonts: fonts, Copies: rf.copies, Context: ctx,
		Images: imageLoader(filepath.Dir(rf.template), bundle, splitHosts(rf.imageHosts)),
		Limits: label.Limits{MaxLabels: rf.maxLabels, MaxRowsPerList: rf.maxRows},
	}
	if rf.strictFonts {
		opt.FontMode = label.FontStrict
	}
	if rf.now != "" {
		if opt.Now, err = time.Parse(time.RFC3339, rf.now); err != nil {
			return nil, fmt.Errorf("--now: %w", err)
		}
	}
	res, err := label.Render(tpl, data, opt)
	if err != nil {
		return nil, err
	}
	for _, w := range res.Warnings {
		el := ""
		if w.ElementID != "" {
			el = " [" + w.ElementID + "]"
		}
		fmt.Fprintf(os.Stderr, "警告%s：%s（%s）\n", el, w.Message, w.Code)
	}
	return res, nil
}

func cmdRender(ctx context.Context, args []string) error {
	fs := flag.NewFlagSet("render", flag.ContinueOnError)
	var rf renderFlags
	var pf printerFlags
	rf.register(fs)
	pf.register(fs, false)
	out := fs.String("out", "out", "输出目录")
	withTSPL := fs.Bool("tspl", false, "同时按配置档写出 job.tspl")
	if err := fs.Parse(args); err != nil {
		return err
	}
	res, err := rf.render(ctx)
	if err != nil {
		return err
	}
	if err := os.MkdirAll(*out, 0o755); err != nil {
		return err
	}
	irJSON, _ := json.MarshalIndent(res.IR, "", "  ")
	if err := os.WriteFile(filepath.Join(*out, "ir.json"), append(irJSON, '\n'), 0o644); err != nil {
		return err
	}
	for i, p := range res.Pages {
		name := "label.png"
		if len(res.Pages) > 1 {
			name = fmt.Sprintf("label-%d.png", i+1)
		}
		var buf bytes.Buffer
		if err := p.Bitmap.WritePNG(&buf); err != nil {
			return err
		}
		if err := os.WriteFile(filepath.Join(*out, name), buf.Bytes(), 0o644); err != nil {
			return err
		}
	}
	job := res.Job("")
	labels, err := job.Labels()
	if err != nil {
		return err
	}
	fmt.Printf("已渲染 %d 张（共 %d 份）%d×%d 点 → %s\n", len(res.Pages), labels, res.IR.WidthDots, res.IR.HeightDots, *out)
	if *withTSPL {
		prof, err := pf.loadProfile(fs)
		if err != nil {
			return err
		}
		data, warnings, err := encode(prof, job, 0)
		if err != nil {
			return err
		}
		printWarnings(warnings)
		if err := os.WriteFile(filepath.Join(*out, "job.tspl"), data, 0o644); err != nil {
			return err
		}
		fmt.Printf("已写出 job.tspl（%d 字节，配置档 %s，bitmapInvert=%v）\n", len(data), prof.ID, prof.Invert())
	}
	return nil
}

// jobName derives the spooler document name from the template or bundle file name.
func jobName(file string) string {
	n := filepath.Base(file)
	n = strings.TrimSuffix(n, filepath.Ext(n))
	n = strings.TrimSuffix(n, ".test-bundle")
	return strings.TrimSuffix(n, ".label")
}

func encode(prof *profile.Profile, job *printer.Job, maxLabels int) ([]byte, []string, error) {
	return printer.EncodeJob(prof, job, printer.EncodeOptions{MaxLabels: maxLabels})
}

func printWarnings(ws []string) {
	for _, w := range ws {
		fmt.Fprintln(os.Stderr, "警告：", w)
	}
}

func cmdPrint(ctx context.Context, args []string) error {
	fs := flag.NewFlagSet("print", flag.ContinueOnError)
	var rf renderFlags
	var pf printerFlags
	rf.register(fs)
	pf.register(fs, true)
	density := fs.Int("density", -1, "浓度（覆盖模板与配置档）")
	speed := fs.Float64("speed", 0, "速度（覆盖模板与配置档）")
	saveTSPL := fs.String("save-tspl", "", "把发送的指令另存为文件")
	dryRun := fs.Bool("dry-run", false, "只渲染和编码，不发送")
	logFile := fs.String("log", "", "追加打印日志（JSON 行）到文件")
	if err := fs.Parse(args); err != nil {
		return err
	}
	prof, err := pf.loadProfile(fs)
	if err != nil {
		return err
	}
	res, err := rf.render(ctx)
	if err != nil {
		return err
	}
	job := res.Job(jobName(rf.template))
	if *density >= 0 {
		job.Density = density
	}
	if *speed > 0 {
		job.Speed = speed
	}
	if *dryRun {
		data, warnings, err := encode(prof, job, rf.maxLabels)
		if err != nil {
			return err
		}
		printWarnings(warnings)
		if *saveTSPL != "" {
			if err := os.WriteFile(*saveTSPL, data, 0o644); err != nil {
				return err
			}
		}
		labels, err := job.Labels()
		if err != nil {
			return err
		}
		fmt.Printf("dry-run：%d 张标签，%d 字节，未发送\n", labels, len(data))
		return nil
	}
	p, err := pf.open(prof, *logFile, rf.maxLabels)
	if err != nil {
		return err
	}
	if *saveTSPL != "" {
		data, _, err := p.Encode(job)
		if err != nil {
			return err
		}
		if err := os.WriteFile(*saveTSPL, data, 0o644); err != nil {
			return err
		}
	}
	r, err := p.Print(ctx, job)
	if r != nil {
		printWarnings(r.Warnings)
	}
	if err != nil {
		return err
	}
	fmt.Printf("已发送：%d 张标签，%d 字节 → %s（%s，作业 %s，%s，bitmapInvert=%v，原点偏移 %d,%d）\n",
		r.Labels, r.Bytes, r.Printer, r.Transport, r.JobID, r.Duration.Round(time.Millisecond),
		prof.Invert(), prof.OriginOffsetDots.X, prof.OriginOffsetDots.Y)
	return nil
}

func cmdRaw(ctx context.Context, args []string) error {
	fs := flag.NewFlagSet("raw", flag.ContinueOnError)
	var pf printerFlags
	pf.register(fs, true)
	file := fs.String("file", "", "指令文件（- 表示标准输入）")
	logFile := fs.String("log", "", "追加打印日志（JSON 行）到文件")
	if err := fs.Parse(args); err != nil {
		return err
	}
	if *file == "" && fs.NArg() == 1 {
		*file = fs.Arg(0)
	}
	if *file == "" {
		return errors.New("缺少 --file")
	}
	var data []byte
	var err error
	if *file == "-" {
		data, err = io.ReadAll(os.Stdin)
	} else {
		data, err = os.ReadFile(*file)
	}
	if err != nil {
		return err
	}
	prof, err := pf.loadProfile(fs)
	if err != nil {
		return err
	}
	p, err := pf.open(prof, *logFile, 0)
	if err != nil {
		return err
	}
	r, err := p.SendRaw(ctx, filepath.Base(*file), data)
	if err != nil {
		return err
	}
	fmt.Printf("已发送 %s：%d 字节 → %s（%s，作业 %s）\n", filepath.Base(*file), r.Bytes, r.Printer, r.Transport, r.JobID)
	return nil
}

// loadFonts finds the font manifest: --fonts, $LABELKIT_FONTS, fonts/ next to
// the executable, fonts/ in the working directory or its parents, then the
// fonts embedded with -tags embedfonts.
func loadFonts(flagVal string) (*fontreg.Registry, string, error) {
	var candidates []string
	add := func(p string) {
		if p == "" {
			return
		}
		if st, err := os.Stat(p); err == nil && st.IsDir() {
			p = filepath.Join(p, "manifest.json")
		}
		candidates = append(candidates, p)
	}
	if flagVal != "" {
		add(flagVal)
	} else {
		add(os.Getenv("LABELKIT_FONTS"))
		if exe, err := os.Executable(); err == nil {
			add(filepath.Join(filepath.Dir(exe), "fonts"))
		}
		if wd, err := os.Getwd(); err == nil {
			for d := wd; ; d = filepath.Dir(d) {
				add(filepath.Join(d, "fonts"))
				if filepath.Dir(d) == d {
					break
				}
			}
		}
	}
	for _, c := range candidates {
		if _, err := os.Stat(c); err != nil {
			continue
		}
		r := fontreg.New()
		if err := r.LoadManifestFile(c); err != nil {
			return nil, "", err
		}
		return r, c, nil
	}
	if flagVal != "" {
		return nil, "", fmt.Errorf("找不到字体清单 %s", flagVal)
	}
	if fsys := embeddedFonts(); fsys != nil {
		r := fontreg.New()
		if err := r.LoadManifestFS(fsys, "fonts/manifest.json"); err != nil {
			return nil, "", err
		}
		return r, "内嵌字体", nil
	}
	return nil, "", errors.New("找不到字体：请把 fonts/ 目录放在程序旁边，或用 --fonts 指定 manifest.json")
}

// imageLoader resolves http(s) URLs only when hosts is non-empty, then
// relative paths inside the test bundle, then paths inside the template directory.
func imageLoader(baseDir string, bundle *label.Bundle, hosts []string) label.ImageLoader {
	var httpLoad label.ImageLoader
	if len(hosts) > 0 {
		httpLoad = label.HTTPImageLoader(label.ImageFetchOptions{AllowedHosts: hosts, MaxBytes: 10 << 20, Timeout: 10 * time.Second})
	}
	return func(ctx context.Context, src string) ([]byte, error) {
		if strings.HasPrefix(src, "http://") || strings.HasPrefix(src, "https://") {
			if httpLoad == nil {
				return nil, fmt.Errorf("下载图片需要 --allow-image-host")
			}
			return httpLoad(ctx, src)
		}
		p := strings.TrimPrefix(src, "file://")
		if filepath.IsAbs(p) || !filepath.IsLocal(p) {
			return nil, fmt.Errorf("图片路径必须在模板目录内：%s", src)
		}
		if bundle != nil {
			if b, ok := bundle.File(p); ok {
				return b, nil
			}
		}
		full := filepath.Join(baseDir, p)
		rel, err := filepath.Rel(baseDir, full)
		if err != nil || !filepath.IsLocal(rel) {
			return nil, fmt.Errorf("图片路径必须在模板目录内：%s", src)
		}
		return os.ReadFile(full)
	}
}

func splitHosts(s string) []string {
	if strings.TrimSpace(s) == "" {
		return nil
	}
	var out []string
	for _, h := range strings.Split(s, ",") {
		h = strings.TrimSpace(h)
		if h != "" {
			out = append(out, h)
		}
	}
	return out
}
