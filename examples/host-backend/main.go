// Command host-backend is a minimal host (WMS) backend for the label designer:
// it stores templates, serves the shared template catalog and fonts, and
// renders / prints labels with the Go SDK.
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
//	GET    /fonts/...                   font manifest and files
package main

import (
	"errors"
	"flag"
	"log"
	"net/http"
	"os"
	"path/filepath"
	"time"

	"github.com/yzrzr/LabelPrintingDesigner/go/fontreg"
	"github.com/yzrzr/LabelPrintingDesigner/go/profile"
)

func main() {
	addr := flag.String("addr", "127.0.0.1:8090", "listen address")
	data := flag.String("data", "data", "directory for saved templates")
	fonts := flag.String("fonts", "", "font manifest.json or its directory (default: nearest fonts/ above the working directory)")
	prof := flag.String("profile", "4barcode-3b-t362u", "printer profile: built-in ID or JSON file")
	transport := flag.String("transport", "", "print transport winspool-raw | cups-lp (default: by platform)")
	printerName := flag.String("printer", "", "printer / CUPS queue name (default: from the profile)")
	labelprint := flag.String("labelprint", "", "send jobs with this labelprint binary (`labelprint raw`) instead of the in-process SDK")
	flag.Parse()

	p, err := profile.Resolve(*prof)
	if err != nil {
		log.Fatal(err)
	}
	manifest, err := findManifest(*fonts)
	if err != nil {
		log.Fatal(err)
	}
	reg := fontreg.New()
	if err := reg.LoadManifestFile(manifest); err != nil {
		log.Fatal(err)
	}
	for _, pr := range reg.Problems {
		log.Printf("font problem: %s", pr)
	}
	s, err := NewServer(Config{
		DataDir:       *data,
		Fonts:         reg,
		FontsDir:      filepath.Dir(manifest),
		Profile:       p,
		ProfileRef:    *prof,
		Transport:     *transport,
		PrinterName:   *printerName,
		LabelprintCLI: *labelprint,
	})
	if err != nil {
		log.Fatal(err)
	}
	log.Printf("host-backend listening on http://%s (templates in %s, fonts %s, profile %s)", *addr, *data, manifest, p.ID)
	srv := &http.Server{Addr: *addr, Handler: s, ReadHeaderTimeout: 10 * time.Second}
	log.Fatal(srv.ListenAndServe())
}

func findManifest(flagVal string) (string, error) {
	check := func(p string) (string, bool) {
		if st, err := os.Stat(p); err == nil && st.IsDir() {
			p = filepath.Join(p, "manifest.json")
		}
		if st, err := os.Stat(p); err == nil && !st.IsDir() {
			return p, true
		}
		return "", false
	}
	if flagVal != "" {
		if p, ok := check(flagVal); ok {
			return p, nil
		}
		return "", errors.New("font manifest not found: " + flagVal)
	}
	wd, err := os.Getwd()
	if err != nil {
		return "", err
	}
	for d := wd; ; d = filepath.Dir(d) {
		if p, ok := check(filepath.Join(d, "fonts", "manifest.json")); ok {
			return p, nil
		}
		if filepath.Dir(d) == d {
			break
		}
	}
	return "", errors.New("no fonts/manifest.json above " + wd + "; use -fonts")
}
