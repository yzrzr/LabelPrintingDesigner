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
	"errors"
	"flag"
	"fmt"
	"log"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"time"

	"github.com/yzrzr/LabelPrintingDesigner/go/profile"
)

type multiFlag []string

func (m *multiFlag) String() string     { return strings.Join(*m, ",") }
func (m *multiFlag) Set(v string) error { *m = append(*m, v); return nil }

func main() {
	addr := flag.String("addr", "127.0.0.1:8090", "listen address")
	data := flag.String("data", "data", "directory for saved templates")
	var fonts multiFlag
	flag.Var(&fonts, "fonts", "font manifest.json or its directory, repeatable; the first one sets the default family (default: the repository fonts/ plus ./fonts)")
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
	if len(fonts) == 0 {
		repo, err := findRepoFonts()
		if err != nil {
			log.Fatal(err)
		}
		fonts = append(fonts, repo)
		if _, err := os.Stat(filepath.Join("fonts", "manifest.json")); err == nil {
			fonts = append(fonts, "fonts")
		}
	}
	reg, sets, err := LoadFonts(fonts)
	if err != nil {
		log.Fatal(err)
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
	log.Printf("host-backend listening on http://%s (templates in %s, fonts %s, profile %s)", *addr, *data, fonts.String(), p.ID)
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

// findRepoFonts returns the nearest fonts/manifest.json above the working directory that is
// not this example's own fonts/ (the repository's built-in fonts).
func findRepoFonts() (string, error) {
	wd, err := os.Getwd()
	if err != nil {
		return "", err
	}
	for d := filepath.Dir(wd); ; d = filepath.Dir(d) {
		p := filepath.Join(d, "fonts", "manifest.json")
		if _, err := os.Stat(p); err == nil {
			return p, nil
		}
		if filepath.Dir(d) == d {
			break
		}
	}
	return "", errors.New("no fonts/manifest.json above " + wd + "; use -fonts")
}
