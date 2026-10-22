package label

import (
	"context"
	"fmt"
	"io"
	"net"
	"net/http"
	"syscall"
	"time"
)

// ImageFetchOptions restricts HTTP image downloads (requirements 4.5).
// AllowedHosts is required; an empty list denies every request.
type ImageFetchOptions struct {
	AllowedHosts []string
	MaxBytes     int64
	Timeout      time.Duration
}

// HTTPImageLoader downloads http(s) images. It checks the host name against
// AllowedHosts and refuses loopback, private and link-local addresses at
// dial time, including after a redirect.
func HTTPImageLoader(opt ImageFetchOptions) ImageLoader {
	maxBytes := opt.MaxBytes
	if maxBytes <= 0 {
		maxBytes = 10 << 20
	}
	timeout := opt.Timeout
	if timeout <= 0 {
		timeout = 10 * time.Second
	}
	dialer := &net.Dialer{Timeout: timeout, Control: rejectNonPublic}
	client := &http.Client{
		Timeout: timeout,
		Transport: &http.Transport{
			DialContext: dialer.DialContext,
		},
	}
	client.CheckRedirect = func(req *http.Request, via []*http.Request) error {
		if len(via) >= 3 {
			return fmt.Errorf("label: too many image redirects")
		}
		if !hostAllowed(req.URL.Hostname(), opt.AllowedHosts) {
			return fmt.Errorf("label: image host %q is not allowed", req.URL.Hostname())
		}
		return nil
	}
	return func(ctx context.Context, src string) ([]byte, error) {
		if !hostAllowed(hostOf(src), opt.AllowedHosts) {
			return nil, fmt.Errorf("label: image host %q is not allowed", hostOf(src))
		}
		if ctx == nil {
			ctx = context.Background()
		}
		req, err := http.NewRequestWithContext(ctx, http.MethodGet, src, nil)
		if err != nil {
			return nil, err
		}
		resp, err := client.Do(req)
		if err != nil {
			return nil, err
		}
		defer resp.Body.Close()
		if resp.StatusCode != http.StatusOK {
			return nil, fmt.Errorf("label: GET %s: %s", src, resp.Status)
		}
		b, err := io.ReadAll(io.LimitReader(resp.Body, maxBytes+1))
		if err != nil {
			return nil, err
		}
		if int64(len(b)) > maxBytes {
			return nil, fmt.Errorf("label: image larger than %d bytes", maxBytes)
		}
		return b, nil
	}
}

func hostOf(raw string) string {
	u, err := http.NewRequest(http.MethodGet, raw, nil)
	if err != nil || u.URL == nil {
		return ""
	}
	return u.URL.Hostname()
}

func hostAllowed(host string, allowed []string) bool {
	if host == "" {
		return false
	}
	for _, a := range allowed {
		if len(a) == len(host) && equalFold(a, host) {
			return true
		}
	}
	return false
}

func equalFold(a, b string) bool {
	if len(a) != len(b) {
		return false
	}
	for i := 0; i < len(a); i++ {
		ca, cb := a[i], b[i]
		if ca >= 'A' && ca <= 'Z' {
			ca += 'a' - 'A'
		}
		if cb >= 'A' && cb <= 'Z' {
			cb += 'a' - 'A'
		}
		if ca != cb {
			return false
		}
	}
	return true
}

func rejectNonPublic(network, address string, _ syscall.RawConn) error {
	host, _, err := net.SplitHostPort(address)
	if err != nil {
		return err
	}
	ip := net.ParseIP(host)
	if ip == nil {
		return fmt.Errorf("label: image address %s is not an IP", address)
	}
	if ip.IsLoopback() || ip.IsPrivate() || ip.IsLinkLocalUnicast() || ip.IsLinkLocalMulticast() || ip.IsUnspecified() || ip.IsMulticast() {
		return fmt.Errorf("label: image address %s is not public", ip)
	}
	return nil
}
