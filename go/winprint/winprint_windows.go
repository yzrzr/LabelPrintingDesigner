//go:build windows

package winprint

import (
	"context"
	"errors"
	"fmt"
	"strconv"
	"strings"
	"syscall"
	"unsafe"

	"github.com/yzrzr/LabelPrintingDesigner/go/printer"
)

var (
	winspool              = syscall.NewLazyDLL("winspool.drv")
	procOpenPrinterW      = winspool.NewProc("OpenPrinterW")
	procClosePrinter      = winspool.NewProc("ClosePrinter")
	procStartDocPrinterW  = winspool.NewProc("StartDocPrinterW")
	procEndDocPrinter     = winspool.NewProc("EndDocPrinter")
	procStartPagePrinter  = winspool.NewProc("StartPagePrinter")
	procEndPagePrinter    = winspool.NewProc("EndPagePrinter")
	procWritePrinter      = winspool.NewProc("WritePrinter")
	procEnumPrintersW     = winspool.NewProc("EnumPrintersW")
	procGetDefaultPrinter = winspool.NewProc("GetDefaultPrinterW")
)

const (
	printerEnumLocal       = 0x2
	printerEnumConnections = 0x4

	printerStatusOffline         = 0x80
	printerStatusError           = 0x2
	printerStatusPaperOut        = 0x10
	printerStatusPaused          = 0x1
	printerAttributeWorkOffline  = 0x400
	errorInvalidPrinterName      = 1801
	errorInsufficientBuffer      = 122
	maxWriteChunk                = 1 << 20
	defaultPrinterNameBufferSize = 512
)

type docInfo1 struct {
	docName    *uint16
	outputFile *uint16
	datatype   *uint16
}

type printerInfo2 struct {
	serverName         *uint16
	printerName        *uint16
	shareName          *uint16
	portName           *uint16
	driverName         *uint16
	comment            *uint16
	location           *uint16
	devMode            uintptr
	sepFile            *uint16
	printProcessor     *uint16
	datatype           *uint16
	parameters         *uint16
	securityDescriptor uintptr
	attributes         uint32
	priority           uint32
	defaultPriority    uint32
	startTime          uint32
	untilTime          uint32
	status             uint32
	jobs               uint32
	averagePPM         uint32
}

func (Transport) Available() error {
	if err := winspool.Load(); err != nil {
		return fmt.Errorf("winprint: load winspool.drv: %v: %w", err, printer.ErrUnavailable)
	}
	return nil
}

func utf16Ptr(s string) (*uint16, error) {
	p, err := syscall.UTF16PtrFromString(s)
	if err != nil {
		return nil, fmt.Errorf("winprint: invalid string %q: %w", s, err)
	}
	return p, nil
}

func goString(p *uint16) string {
	if p == nil {
		return ""
	}
	var s []uint16
	for ptr := unsafe.Pointer(p); ; ptr = unsafe.Add(ptr, 2) {
		c := *(*uint16)(ptr)
		if c == 0 {
			break
		}
		s = append(s, c)
	}
	return syscall.UTF16ToString(s)
}

func lastErr(op string, err error) error {
	var en syscall.Errno
	if errors.As(err, &en) && en == errorInvalidPrinterName {
		return fmt.Errorf("winprint: %s: %w (%v)", op, printer.ErrPrinterNotFound, err)
	}
	return fmt.Errorf("winprint: %s: %w", op, err)
}

// Send writes data as one RAW job and returns the spooler job ID.
func (t Transport) Send(ctx context.Context, printerName, jobName string, p printer.Payload) (string, error) {
	if len(p.Data) == 0 {
		return "", errors.New("winprint: nothing to send")
	}
	if printerName == "" {
		return "", fmt.Errorf("winprint: no printer name: %w", printer.ErrPrinterNotFound)
	}
	if err := t.Available(); err != nil {
		return "", err
	}
	if info, err := t.find(printerName); err == nil {
		// Only the explicit "Use Printer Offline" setting blocks a job; the
		// offline status bit of USB printers is often stale.
		if info.attributes&printerAttributeWorkOffline != 0 {
			return "", fmt.Errorf("winprint: %q: %w (untick \"Use Printer Offline\" in the print queue window)", printerName, printer.ErrPrinterOffline)
		}
	} else if errors.Is(err, printer.ErrPrinterNotFound) {
		return "", err
	}
	if err := ctx.Err(); err != nil {
		return "", err
	}
	name, err := utf16Ptr(printerName)
	if err != nil {
		return "", err
	}
	var h syscall.Handle
	if r, _, e := procOpenPrinterW.Call(uintptr(unsafe.Pointer(name)), uintptr(unsafe.Pointer(&h)), 0); r == 0 {
		return "", lastErr(fmt.Sprintf("OpenPrinter %q", printerName), e)
	}
	defer procClosePrinter.Call(uintptr(h))

	if jobName == "" {
		jobName = "label"
	}
	docName, err := utf16Ptr(jobName)
	if err != nil {
		return "", err
	}
	raw, _ := utf16Ptr("RAW")
	di := docInfo1{docName: docName, datatype: raw}
	r, _, e := procStartDocPrinterW.Call(uintptr(h), 1, uintptr(unsafe.Pointer(&di)))
	if r == 0 {
		return "", lastErr("StartDocPrinter(RAW)", e)
	}
	jobID := strconv.FormatUint(uint64(r), 10)
	if r, _, e := procStartPagePrinter.Call(uintptr(h)); r == 0 {
		procEndDocPrinter.Call(uintptr(h))
		return jobID, lastErr("StartPagePrinter", e)
	}
	for data := p.Data; len(data) > 0; {
		n := min(len(data), maxWriteChunk)
		var written uint32
		r, _, e := procWritePrinter.Call(uintptr(h), uintptr(unsafe.Pointer(&data[0])), uintptr(n), uintptr(unsafe.Pointer(&written)))
		if r == 0 || written == 0 {
			procEndPagePrinter.Call(uintptr(h))
			procEndDocPrinter.Call(uintptr(h))
			return jobID, lastErr("WritePrinter", e)
		}
		data = data[written:]
	}
	if r, _, e := procEndPagePrinter.Call(uintptr(h)); r == 0 {
		procEndDocPrinter.Call(uintptr(h))
		return jobID, lastErr("EndPagePrinter", e)
	}
	if r, _, e := procEndDocPrinter.Call(uintptr(h)); r == 0 {
		return jobID, lastErr("EndDocPrinter", e)
	}
	return jobID, nil
}

// entry is a PRINTER_INFO_2 with its strings copied out of the enum buffer.
type entry struct {
	name, port, driver, share, server string
	attributes, status                uint32
}

func enum() ([]entry, error) {
	flags := uintptr(printerEnumLocal | printerEnumConnections)
	var needed, returned uint32
	procEnumPrintersW.Call(flags, 0, 2, 0, 0, uintptr(unsafe.Pointer(&needed)), uintptr(unsafe.Pointer(&returned)))
	if needed == 0 {
		return nil, nil
	}
	for attempt := 0; attempt < 3; attempt++ {
		buf := make([]byte, needed)
		r, _, e := procEnumPrintersW.Call(flags, 0, 2, uintptr(unsafe.Pointer(&buf[0])), uintptr(needed),
			uintptr(unsafe.Pointer(&needed)), uintptr(unsafe.Pointer(&returned)))
		if r == 0 {
			var en syscall.Errno
			if errors.As(e, &en) && en == errorInsufficientBuffer {
				continue
			}
			return nil, fmt.Errorf("winprint: EnumPrinters: %w", e)
		}
		infos := unsafe.Slice((*printerInfo2)(unsafe.Pointer(&buf[0])), returned)
		out := make([]entry, 0, returned)
		for i := range infos {
			in := &infos[i]
			out = append(out, entry{
				name: goString(in.printerName), port: goString(in.portName), driver: goString(in.driverName),
				share: goString(in.shareName), server: goString(in.serverName),
				attributes: in.attributes, status: in.status,
			})
		}
		return out, nil
	}
	return nil, errors.New("winprint: EnumPrinters: buffer keeps growing")
}

func (Transport) find(name string) (*entry, error) {
	entries, err := enum()
	if err != nil {
		return nil, err
	}
	var names []string
	for i := range entries {
		if strings.EqualFold(entries[i].name, name) {
			return &entries[i], nil
		}
		names = append(names, entries[i].name)
	}
	return nil, fmt.Errorf("winprint: %q: %w (installed: %s)", name, printer.ErrPrinterNotFound, strings.Join(names, ", "))
}

func defaultPrinter() string {
	n := uint32(defaultPrinterNameBufferSize)
	buf := make([]uint16, n)
	if r, _, _ := procGetDefaultPrinter.Call(uintptr(unsafe.Pointer(&buf[0])), uintptr(unsafe.Pointer(&n))); r == 0 {
		return ""
	}
	return syscall.UTF16ToString(buf)
}

func (p *entry) offline() bool {
	return p.attributes&printerAttributeWorkOffline != 0 || p.status&printerStatusOffline != 0
}

func status(p *entry) string {
	switch {
	case p.offline():
		return "offline"
	case p.status&printerStatusPaperOut != 0:
		return "paper-out"
	case p.status&printerStatusError != 0:
		return "error"
	case p.status&printerStatusPaused != 0:
		return "paused"
	}
	return "ready"
}

// List enumerates local and connected printers.
func (t Transport) List(ctx context.Context) ([]printer.PrinterInfo, error) {
	if err := t.Available(); err != nil {
		return nil, err
	}
	entries, err := enum()
	if err != nil {
		return nil, err
	}
	def := defaultPrinter()
	out := make([]printer.PrinterInfo, 0, len(entries))
	for i := range entries {
		e := &entries[i]
		device := e.share
		if e.server != "" && e.share != "" {
			device = e.server + `\` + e.share
		}
		out = append(out, printer.PrinterInfo{
			Name: e.name, Default: strings.EqualFold(e.name, def), Port: e.port,
			Driver: e.driver, Device: device, Status: status(e),
		})
	}
	return out, nil
}
