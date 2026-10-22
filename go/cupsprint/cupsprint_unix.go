//go:build darwin || linux

package cupsprint

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"regexp"
	"strings"

	"github.com/yzrzr/LabelPrintingDesigner/go/printer"
)

func (Transport) Available() error {
	for _, tool := range []string{"lp", "lpstat"} {
		if _, err := exec.LookPath(tool); err != nil {
			return fmt.Errorf("cupsprint: %s not found (install CUPS client tools): %w", tool, printer.ErrUnavailable)
		}
	}
	return nil
}

// run executes a CUPS client tool with the C locale so messages stay parseable.
func run(ctx context.Context, stdin []byte, name string, args ...string) (string, error) {
	cmd := exec.CommandContext(ctx, name, args...)
	cmd.Env = append(os.Environ(), "LC_ALL=C", "LANG=C")
	if stdin != nil {
		cmd.Stdin = bytes.NewReader(stdin)
	}
	var out, errb bytes.Buffer
	cmd.Stdout, cmd.Stderr = &out, &errb
	err := cmd.Run()
	if err != nil {
		msg := strings.TrimSpace(errb.String())
		if msg == "" {
			msg = strings.TrimSpace(out.String())
		}
		return out.String(), fmt.Errorf("%s %s: %v: %s", name, strings.Join(args, " "), err, msg)
	}
	return out.String(), nil
}

// queues returns the destination names (`lpstat -e`).
func queues(ctx context.Context) ([]string, error) {
	out, err := run(ctx, nil, "lpstat", "-e")
	if err != nil {
		// "lpstat -e" fails when there are no destinations at all.
		if strings.Contains(strings.ToLower(err.Error()), "no destinations") {
			return nil, nil
		}
		return nil, fmt.Errorf("cupsprint: %w", err)
	}
	var names []string
	for _, l := range strings.Split(out, "\n") {
		if l = strings.TrimSpace(l); l != "" {
			names = append(names, l)
		}
	}
	return names, nil
}

// parseOptions parses `lpoptions -p` output: name=value pairs separated by
// spaces, values optionally quoted with ' or " and backslash escapes.
func parseOptions(s string) map[string]string {
	opts := map[string]string{}
	s = strings.TrimSpace(s)
	for len(s) > 0 {
		eq := strings.IndexAny(s, "= ")
		if eq < 0 {
			opts[s] = ""
			break
		}
		key := s[:eq]
		if s[eq] == ' ' {
			opts[key] = ""
			s = strings.TrimLeft(s[eq:], " ")
			continue
		}
		s = s[eq+1:]
		var val strings.Builder
		var quote byte
		i := 0
		for ; i < len(s); i++ {
			c := s[i]
			switch {
			case c == '\\' && i+1 < len(s):
				i++
				val.WriteByte(s[i])
			case quote != 0 && c == quote:
				quote = 0
			case quote == 0 && (c == '\'' || c == '"'):
				quote = c
			case quote == 0 && c == ' ':
				goto done
			default:
				val.WriteByte(c)
			}
		}
	done:
		opts[key] = val.String()
		s = strings.TrimLeft(s[i:], " ")
	}
	return opts
}

func defaultQueue(ctx context.Context, names []string) string {
	out, err := run(ctx, nil, "lpstat", "-d")
	if err != nil {
		return ""
	}
	// "system default destination: NAME" (or a localized equivalent).
	out = strings.TrimSpace(out)
	best := ""
	for _, n := range names {
		if strings.HasSuffix(out, n) && len(n) > len(best) {
			before := strings.TrimSuffix(out, n)
			if before == "" || strings.HasSuffix(before, " ") || strings.HasSuffix(before, ":") || strings.HasSuffix(before, "：") {
				best = n
			}
		}
	}
	return best
}

func stateName(s string) string {
	switch s {
	case "3":
		return "idle"
	case "4":
		return "processing"
	case "5":
		return "stopped"
	}
	return s
}

func info(ctx context.Context, name string) printer.PrinterInfo {
	pi := printer.PrinterInfo{Name: name}
	if out, err := run(ctx, nil, "lpoptions", "-p", name); err == nil {
		o := parseOptions(out)
		pi.Device = o["device-uri"]
		pi.Driver = o["printer-make-and-model"]
		pi.Status = stateName(o["printer-state"])
		if o["printer-is-accepting-jobs"] == "false" {
			pi.Status += ",rejecting"
		}
		if pi.Device != "" {
			if i := strings.Index(pi.Device, ":"); i > 0 {
				pi.Port = pi.Device[:i]
			}
		}
	}
	return pi
}

// List returns the CUPS destinations with device URI, driver and state.
func (t Transport) List(ctx context.Context) ([]printer.PrinterInfo, error) {
	if err := t.Available(); err != nil {
		return nil, err
	}
	names, err := queues(ctx)
	if err != nil {
		return nil, err
	}
	def := defaultQueue(ctx, names)
	out := make([]printer.PrinterInfo, 0, len(names))
	for _, n := range names {
		pi := info(ctx, n)
		pi.Default = n == def
		out = append(out, pi)
	}
	return out, nil
}

var requestID = regexp.MustCompile(`request id is (\S+)`)

// Send pipes data to `lp -d queue -o raw -t jobName`.
func (t Transport) Send(ctx context.Context, queue, jobName string, p printer.Payload) (string, error) {
	if len(p.Data) == 0 {
		return "", errors.New("cupsprint: nothing to send")
	}
	if err := t.Available(); err != nil {
		return "", err
	}
	if queue == "" {
		return "", fmt.Errorf("cupsprint: no queue name (pass --printer, see `lpstat -e`): %w", printer.ErrPrinterNotFound)
	}
	names, err := queues(ctx)
	if err != nil {
		return "", err
	}
	found := false
	for _, n := range names {
		if n == queue {
			found = true
		}
	}
	if !found {
		return "", fmt.Errorf("cupsprint: queue %q: %w (queues: %s)", queue, printer.ErrPrinterNotFound, strings.Join(names, ", "))
	}
	if pi := info(ctx, queue); strings.HasPrefix(pi.Status, "stopped") || strings.Contains(pi.Status, "rejecting") {
		return "", fmt.Errorf("cupsprint: queue %q is %s: %w (resume it with `cupsenable %s` and `cupsaccept %s`, or in System Settings → Printers)",
			queue, pi.Status, printer.ErrPrinterOffline, queue, queue)
	}
	if jobName == "" {
		jobName = "label"
	}
	args := []string{"-d", queue, "-o", "raw", "-t", jobName}
	for _, o := range t.Options {
		args = append(args, "-o", o)
	}
	out, err := run(ctx, p.Data, "lp", args...)
	if err != nil {
		return "", fmt.Errorf("cupsprint: %w", err)
	}
	if m := requestID.FindStringSubmatch(out); m != nil {
		return m[1], nil
	}
	return strings.TrimSpace(out), nil
}
