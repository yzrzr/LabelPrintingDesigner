// Command host-backend is a minimal host (WMS) backend for the label designer:
// it stores templates, serves the shared template catalog and the registered
// fonts, and renders / prints labels with the Go SDK.
//
//	go run . -addr 127.0.0.1:8090 -data ./data
//
// API (JSON):
//
//	GET    /api/health
//	GET    /api/catalog                 shared template catalog(s) for the designer
//	GET    /api/library/{file}          catalog template content
//	GET    /api/templates               "我的模板" list
//	GET    /api/templates/{id}
//	PUT    /api/templates/{id}          save (validated with label.LoadTemplate)
//	DELETE /api/templates/{id}
//	GET    /api/records                 sample business records
//	POST   /api/print                   render + TSPL; "send": true prints
//	GET    /api/fonts/manifest.json              fonts the Go registry actually loaded
//	GET    /api/fonts/{set}/{sha256}/{file}      font file (immutable)
package main

import (
	"flag"
	"fmt"
	"log"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"time"

	"github.com/yzrzr/LabelPrintingDesigner/go/fontreg"
	"github.com/yzrzr/LabelPrintingDesigner/go/profile"
)

type multiFlag []string

func (m *multiFlag) String() string     { return strings.Join(*m, ",") }
func (m *multiFlag) Set(v string) error { *m = append(*m, v); return nil }

func main() {
	addr := flag.String("addr", "127.0.0.1:8090", "listen address")
	data := flag.String("data", "data", "directory for saved templates")
	var fonts multiFlag
	flag.Var(&fonts, "fonts", "font manifest.json or its directory, repeatable; the first one sets the default family (default: repository fonts/ and ./fonts, otherwise system TTF/OTF fonts)")
	prof := flag.String("profile", "4barcode-3b-t362u", "printer profile: built-in ID or JSON file")
	transport := flag.String("transport", "", "print transport winspool-raw | cups-lp (default: by platform)")
	printerName := flag.String("printer", "", "printer / CUPS queue name (default: from the profile)")
	var printers multiFlag
	flag.Var(&printers, "printers", "printer name a request may select (repeatable). When omitted, a client-supplied printer is ignored")
	tokenFlag := flag.String("token", "", "bearer token (default: HOST_TOKEN, or dev-token on a loopback address). A non-loopback address rejects dev-token and any token shorter than 32 bytes")
	var origins multiFlag
	flag.Var(&origins, "allow-origin", "allowed Origin (repeatable); defaults include the listen origin and http://127.0.0.1:5174")
	var extraHosts multiFlag
	flag.Var(&extraHosts, "allow-host", "extra allowed Host header (repeatable)")
	labelprint := flag.String("labelprint", "", "send jobs with this labelprint binary (`labelprint raw`) instead of the in-process SDK")
	flag.Parse()

	token, err := resolveToken(*tokenFlag, os.Getenv("HOST_TOKEN"), *addr)
	if err != nil {
		log.Fatal(err)
	}
	if *tokenFlag == "" && os.Getenv("HOST_TOKEN") == "" {
		log.Printf("host-backend: using example token %q because -token and HOST_TOKEN are unset; this value is accepted only on a loopback address", token)
	}

	p, err := profile.Resolve(*prof)
	if err != nil {
		log.Fatal(err)
	}
	exeDir := ""
	if exe, e := os.Executable(); e == nil {
		exeDir = filepath.Dir(exe)
	}
	wd, e := os.Getwd()
	if e != nil {
		log.Fatal(e)
	}
	reg, sets, fontDesc, notice, err := loadConfiguredFonts([]string(fonts), wd, exeDir, os.Getenv("LABELKIT_FONTS"), fontreg.SystemFontDirs())
	if err != nil {
		log.Fatal(err)
	}
	if notice != "" {
		log.Println(notice)
	}
	for _, pr := range reg.Problems {
		log.Printf("font problem: %s: %s", pr.Code, pr.Message)
	}
	s, err := NewServer(Config{
		DataDir:       *data,
		Fonts:         reg,
		FontSets:      sets,
		Profile:       p,
		ProfileRef:    *prof,
		Transport:     *transport,
		PrinterName:   *printerName,
		LabelprintCLI: *labelprint,
		Token:         token,
		AllowedHosts:  allowedHosts(*addr, []string(extraHosts)),
		AllowOrigins:  allowedOrigins(*addr, []string(origins)),
		Printers:      []string(printers),
	})
	if err != nil {
		log.Fatal(err)
	}
	log.Printf("host-backend listening on http://%s (templates in %s, fonts %s, profile %s)", *addr, *data, fontDesc, p.ID)
	srv := &http.Server{
		Addr:              *addr,
		Handler:           s,
		ReadHeaderTimeout: 10 * time.Second,
		ReadTimeout:       2 * time.Minute,
		WriteTimeout:      2 * time.Minute,
		IdleTimeout:       2 * time.Minute,
	}
	log.Fatal(srv.ListenAndServe())
}

// resolveToken returns the bearer token. On a loopback address the example
// value dev-token is used when neither -token nor HOST_TOKEN is set, and an
// explicit dev-token or a shorter token is still accepted. On any other
// address the process refuses to start unless the chosen token (the flag
// wins over HOST_TOKEN) is not the example value and is at least 32 bytes.
func resolveToken(flagValue, envValue, addr string) (string, error) {
	const example = "dev-token"
	const minBytes = 32
	token, source := flagValue, "-token"
	if token == "" {
		token, source = envValue, "HOST_TOKEN"
	}
	if token == "" {
		if loopbackListen(addr) {
			return example, nil
		}
		return "", fmt.Errorf("host-backend: listening on non-loopback address %s requires -token or HOST_TOKEN (dev-token is accepted only on a loopback address)", addr)
	}
	if loopbackListen(addr) {
		return token, nil
	}
	if token == example {
		return "", fmt.Errorf("host-backend: refusing %s %q on non-loopback address %s; set a different token of at least %d bytes", source, example, addr, minBytes)
	}
	if len(token) < minBytes {
		return "", fmt.Errorf("host-backend: %s is %d bytes; non-loopback address %s requires a token of at least %d bytes", source, len(token), addr, minBytes)
	}
	return token, nil
}

func loopbackListen(addr string) bool {
	host, _, err := net.SplitHostPort(addr)
	if err != nil {
		host = addr
	}
	host = strings.Trim(host, "[]")
	if strings.EqualFold(host, "localhost") {
		return true
	}
	ip := net.ParseIP(host)
	return ip != nil && ip.IsLoopback()
}

func allowedHosts(addr string, extra []string) []string {
	host, port, err := net.SplitHostPort(addr)
	out := append([]string{}, extra...)
	if err != nil {
		return append(out, addr)
	}
	add := func(h string) { out = append(out, net.JoinHostPort(h, port)) }
	switch host {
	case "", "0.0.0.0", "::", "[::]":
		add("127.0.0.1")
		add("localhost")
	default:
		add(host)
		if host == "127.0.0.1" {
			add("localhost")
		}
		if strings.EqualFold(host, "localhost") {
			add("127.0.0.1")
		}
	}
	return out
}

func allowedOrigins(addr string, extra []string) []string {
	_, port, err := net.SplitHostPort(addr)
	out := append([]string{}, extra...)
	if err == nil {
		out = append(out, "http://"+net.JoinHostPort("127.0.0.1", port), "http://"+net.JoinHostPort("localhost", port))
	}
	return append(out, "http://127.0.0.1:5174", "http://localhost:5174")
}

// findRepoFonts returns the nearest fonts/manifest.json above wd, or "" when
// there is none. The walk starts at the parent, so a fonts/ directory in wd
// itself is not treated as the repository fonts.
func findRepoFonts(wd string) (string, error) {
	if wd == "" {
		return "", nil
	}
	abs, err := filepath.Abs(wd)
	if err != nil {
		return "", err
	}
	for d := filepath.Dir(abs); ; d = filepath.Dir(d) {
		p := filepath.Join(d, "fonts", "manifest.json")
		if st, err := os.Stat(p); err == nil && !st.IsDir() {
			return p, nil
		}
		if filepath.Dir(d) == d {
			break
		}
	}
	return "", nil
}

// defaultFontPaths is the host-backend search before system fonts.
// A repository manifest above wd and wd/fonts/manifest.json are both used
// (repository first). Only when neither exists does it look at env
// (LABELKIT_FONTS, file or directory) and then fonts/ next to the executable.
func defaultFontPaths(wd, exeDir, env string) ([]string, error) {
	var out []string
	if wd != "" {
		repo, err := findRepoFonts(wd)
		if err != nil {
			return nil, err
		}
		if repo != "" {
			out = append(out, repo)
		}
		if m, ok := manifestFile(filepath.Join(wd, "fonts", "manifest.json")); ok {
			out = append(out, m)
		}
	}
	if len(out) > 0 {
		return out, nil
	}
	if m, ok := manifestFile(env); ok {
		return []string{m}, nil
	}
	if exeDir != "" {
		if m, ok := manifestFile(filepath.Join(exeDir, "fonts", "manifest.json")); ok {
			return []string{m}, nil
		}
	}
	return nil, nil
}

func manifestFile(p string) (string, bool) {
	if p == "" {
		return "", false
	}
	st, err := os.Stat(p)
	if err != nil {
		return "", false
	}
	if st.IsDir() {
		p = filepath.Join(p, "manifest.json")
		st, err = os.Stat(p)
		if err != nil || st.IsDir() {
			return "", false
		}
	}
	return p, true
}

// loadConfiguredFonts loads -fonts exactly when explicit is non-empty.
// A missing explicit path is an error; system fonts are not consulted.
// An empty explicit list uses openDefaultFonts.
func loadConfiguredFonts(explicit []string, wd, exeDir, env string, systemDirs []string) (*fontreg.Registry, []FontSet, string, string, error) {
	if len(explicit) > 0 {
		reg, sets, err := LoadFonts(explicit)
		if err != nil {
			return nil, nil, "", "", err
		}
		return reg, sets, strings.Join(explicit, ","), "", nil
	}
	return openDefaultFonts(wd, exeDir, env, systemDirs)
}

// openDefaultFonts loads repository and local manifests when they exist.
// System fonts are used only when every directory search misses. systemDirs
// is passed to fontreg.DiscoverSystemFonts; nil means the OS default.
func openDefaultFonts(wd, exeDir, env string, systemDirs []string) (*fontreg.Registry, []FontSet, string, string, error) {
	paths, err := defaultFontPaths(wd, exeDir, env)
	if err != nil {
		return nil, nil, "", "", err
	}
	if len(paths) > 0 {
		reg, sets, err := LoadFonts(paths)
		if err != nil {
			return nil, nil, "", "", err
		}
		return reg, sets, strings.Join(paths, ","), "", nil
	}
	reg, sets, notice, err := loadSystemFonts(systemDirs)
	if err != nil {
		return nil, nil, "", "", err
	}
	return reg, sets, "系统字体", notice, nil
}
