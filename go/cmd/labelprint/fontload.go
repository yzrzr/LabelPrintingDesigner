package main

import (
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"

	"github.com/yzrzr/LabelPrintingDesigner/go/fontreg"
)

// fontLocate is the font search input. Tests set the fields directly so a
// temporary directory can stand in for the system font folders.
type fontLocate struct {
	Flag       string
	Env        string
	ExeDir     string
	WD         string
	Embedded   fs.FS
	SystemDirs []string
}

// loadFonts finds a manifest, then embedded fonts, then system TTF/OTF files.
// --fonts, when set, is the only candidate: a missing path is an error and
// system fonts are not consulted. Otherwise the order is $LABELKIT_FONTS,
// fonts/ next to the executable, fonts/ in the working directory and its
// parents, fonts embedded with -tags embedfonts, then system fonts.
func loadFonts(flagVal string) (*fontreg.Registry, string, error) {
	exeDir := ""
	if exe, err := os.Executable(); err == nil {
		exeDir = filepath.Dir(exe)
	}
	wd, _ := os.Getwd()
	reg, source, notice, err := loadFontsAt(fontLocate{
		Flag:       flagVal,
		Env:        os.Getenv("LABELKIT_FONTS"),
		ExeDir:     exeDir,
		WD:         wd,
		Embedded:   embeddedFonts(),
		SystemDirs: fontreg.SystemFontDirs(),
	})
	if err != nil {
		return nil, "", err
	}
	if notice != "" {
		fmt.Fprintln(os.Stderr, notice)
	}
	return reg, source, nil
}

func loadFontsAt(loc fontLocate) (*fontreg.Registry, string, string, error) {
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
	if loc.Flag != "" {
		add(loc.Flag)
	} else {
		add(loc.Env)
		if loc.ExeDir != "" {
			add(filepath.Join(loc.ExeDir, "fonts"))
		}
		if loc.WD != "" {
			for d := loc.WD; ; d = filepath.Dir(d) {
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
			return nil, "", "", err
		}
		return r, c, "", nil
	}
	if loc.Flag != "" {
		return nil, "", "", fmt.Errorf("找不到字体清单 %s", loc.Flag)
	}
	if loc.Embedded != nil {
		r := fontreg.New()
		if err := r.LoadManifestFS(loc.Embedded, "fonts/manifest.json"); err != nil {
			return nil, "", "", err
		}
		return r, "内嵌字体", "", nil
	}
	found, err := fontreg.DiscoverSystemFonts(loc.SystemDirs, nil)
	if err != nil {
		return nil, "", "", err
	}
	if len(found) == 0 {
		return nil, "", "", errors.New("找不到字体：请把 fonts/ 目录放在程序旁边，或用 --fonts 指定 manifest.json（系统字体目录中也没有可用的 TTF/OTF）")
	}
	r := fontreg.New()
	if err := r.RegisterSystemFonts(found); err != nil {
		return nil, "", "", err
	}
	return r, "系统字体", fontreg.SystemFontNotice(found), nil
}
