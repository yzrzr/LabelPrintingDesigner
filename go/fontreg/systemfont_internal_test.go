package fontreg

import (
	"path/filepath"
	"reflect"
	"testing"
)

func TestFontDirs(t *testing.T) {
	win := fontDirs("windows", `C:\Windows`, "", "", "", "")
	if len(win) != 1 || win[0] != filepath.Join(`C:\Windows`, "Fonts") {
		t.Fatalf("windir: %#v", win)
	}
	win = fontDirs("windows", "", `D:\Win`, "", "", `D:\Local`)
	wantUser := filepath.Join(`D:\Local`, "Microsoft", "Windows", "Fonts")
	if win[0] != filepath.Join(`D:\Win`, "Fonts") || win[1] != wantUser {
		t.Fatalf("systemroot: %#v", win)
	}
	win = fontDirs("windows", "", "", "", "", "")
	if win[0] != filepath.Join(`C:\Windows`, "Fonts") || len(win) != 1 {
		t.Fatalf("default: %#v", win)
	}

	linux := fontDirs("linux", "", "", "/home/me", "", "")
	want := []string{"/home/me/.local/share/fonts", "/home/me/.fonts", "/usr/local/share/fonts", "/usr/share/fonts"}
	if !reflect.DeepEqual(linux, want) {
		t.Fatalf("linux: %#v", linux)
	}
	linux = fontDirs("linux", "", "", "/home/me", "/xdg", "")
	if linux[0] != "/xdg/fonts" || linux[1] != "/home/me/.fonts" {
		t.Fatalf("xdg: %#v", linux)
	}
	linux = fontDirs("linux", "", "", "", "", "")
	if !reflect.DeepEqual(linux, []string{"/usr/local/share/fonts", "/usr/share/fonts"}) {
		t.Fatalf("no home: %#v", linux)
	}

	mac := fontDirs("darwin", "", "", "/Users/me", "/ignored", "")
	if mac[0] != "/System/Library/Fonts" || mac[1] != "/System/Library/Fonts/Supplemental" || mac[len(mac)-1] != "/Users/me/Library/Fonts" {
		t.Fatalf("darwin: %#v", mac)
	}
	if mac = fontDirs("darwin", "", "", "", "", ""); mac[len(mac)-1] != "/Network/Library/Fonts" {
		t.Fatalf("darwin no home: %#v", mac)
	}
}
