//go:build windows

package winprint

import (
	"context"
	"errors"
	"testing"
	"unsafe"

	"github.com/yzrzr/LabelPrintingDesigner/go/printer"
)

func TestPrinterInfo2Size(t *testing.T) {
	if bits := 8 * unsafe.Sizeof(uintptr(0)); bits == 64 && unsafe.Sizeof(printerInfo2{}) != 136 {
		t.Fatalf("printerInfo2 is %d bytes on %d-bit", unsafe.Sizeof(printerInfo2{}), bits)
	}
}

func TestMissingPrinter(t *testing.T) {
	_, err := (Transport{}).Send(context.Background(), "labelkit-no-such-printer-10d7", "job", printer.Payload{Data: []byte("SIZE")})
	if !errors.Is(err, printer.ErrPrinterNotFound) {
		t.Fatalf("err = %v", err)
	}
}
