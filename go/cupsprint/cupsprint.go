// Package cupsprint is the "cups-lp" transport for macOS and Linux: it pipes
// instruction bytes to `lp -d <queue> -o raw` so CUPS forwards them to the
// device unchanged, and lists queues with lpstat/lpoptions. It is meant for
// testing from a Mac that has the (Windows-shared) label printer added as a
// CUPS queue; production printing on Windows uses winprint.
//
// Importing the package registers the transport in printer.DefaultRegistry.
// Register a configured value to pass extra `lp -o` options:
//
//	printer.DefaultRegistry.RegisterTransport(cupsprint.Transport{Options: []string{"job-priority=80"}})
package cupsprint

import (
	"strings"

	"github.com/yzrzr/LabelPrintingDesigner/go/printer"
)

// Name is the transport name used in printer profiles.
const Name = "cups-lp"

// Transport implements printer.Transport.
type Transport struct {
	// Options are extra `lp -o` options added after "-o raw".
	Options []string
}

func init() { printer.DefaultRegistry.RegisterTransport(Transport{}) }

func (Transport) Name() string       { return Name }
func (Transport) NeedsEncoder() bool { return true }

// IsRawDriver reports whether a queue's make-and-model denotes a raw queue
// (no driver filters); other drivers may convert jobs not sent with -o raw.
func IsRawDriver(makeAndModel string) bool {
	m := strings.ToLower(makeAndModel)
	return m == "" || strings.Contains(m, "raw") || strings.Contains(m, "generic text")
}
