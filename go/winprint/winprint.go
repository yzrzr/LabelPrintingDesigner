// Package winprint is the "winspool-raw" transport: it submits instruction
// bytes as a RAW spooler job (OpenPrinter → StartDocPrinter(RAW) →
// StartPagePrinter → WritePrinter → EndPagePrinter → EndDocPrinter), so the
// driver passes them to the port unchanged, and enumerates installed
// printers. On other platforms the transport is registered but reports
// ErrUnavailable.
//
// Importing the package registers the transport in printer.DefaultRegistry.
package winprint

import "github.com/yzrzr/LabelPrintingDesigner/go/printer"

// Name is the transport name used in printer profiles.
const Name = "winspool-raw"

// Transport implements printer.Transport.
type Transport struct{}

func init() { printer.DefaultRegistry.RegisterTransport(Transport{}) }

func (Transport) Name() string       { return Name }
func (Transport) NeedsEncoder() bool { return true }
