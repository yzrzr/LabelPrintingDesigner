//go:build !windows

package winprint

import (
	"context"
	"fmt"
	"runtime"

	"github.com/yzrzr/LabelPrintingDesigner/go/printer"
)

func unavailable() error {
	return fmt.Errorf("winprint: %s transport needs Windows (running on %s): %w", Name, runtime.GOOS, printer.ErrUnavailable)
}

func (Transport) Available() error { return unavailable() }

func (Transport) Send(context.Context, string, string, printer.Payload) (string, error) {
	return "", unavailable()
}

func (Transport) List(context.Context) ([]printer.PrinterInfo, error) { return nil, unavailable() }
