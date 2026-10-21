//go:build !(darwin || linux)

package cupsprint

import (
	"context"
	"fmt"
	"runtime"

	"github.com/yzrzr/LabelPrintingDesigner/go/printer"
)

func unavailable() error {
	return fmt.Errorf("cupsprint: %s transport needs macOS or Linux (running on %s): %w", Name, runtime.GOOS, printer.ErrUnavailable)
}

func (Transport) Available() error { return unavailable() }

func (Transport) Send(context.Context, string, string, printer.Payload) (string, error) {
	return "", unavailable()
}

func (Transport) List(context.Context) ([]printer.PrinterInfo, error) { return nil, unavailable() }
