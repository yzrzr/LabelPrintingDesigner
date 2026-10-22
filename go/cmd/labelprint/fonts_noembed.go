//go:build !embedfonts

package main

import "io/fs"

func embeddedFonts() fs.FS { return nil }
