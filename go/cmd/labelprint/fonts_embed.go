//go:build embedfonts

package main

import (
	"embed"
	"io/fs"
)

// Populated by scripts/build-labelprint (copies the repository fonts/ here).
//
//go:embed fonts
var fontFS embed.FS

func embeddedFonts() fs.FS { return fontFS }
