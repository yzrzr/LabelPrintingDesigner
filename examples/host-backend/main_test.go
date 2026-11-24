package main

import (
	"strings"
	"testing"
)

func TestResolveToken(t *testing.T) {
	long := strings.Repeat("a", 32)
	short := strings.Repeat("b", 31)
	cjk30 := strings.Repeat("你", 10) // 30 bytes, 10 runes
	cjk33 := strings.Repeat("你", 11) // 33 bytes, 11 runes
	cases := []struct {
		name, flag, env, addr, want, errSub string
	}{
		{name: "loopback v4", addr: "127.0.0.1:8090", want: "dev-token"},
		{name: "loopback any", addr: "127.1.2.3:8090", want: "dev-token"},
		{name: "localhost", addr: "localhost:8090", want: "dev-token"},
		{name: "localhost case", addr: "LOCALHOST:8090", want: "dev-token"},
		{name: "ipv6 loopback", addr: "[::1]:8090", want: "dev-token"},
		{name: "explicit dev-token on loopback", flag: "dev-token", addr: "127.0.0.1:8090", want: "dev-token"},
		{name: "env dev-token on loopback", env: "dev-token", addr: "localhost:8090", want: "dev-token"},
		{name: "short explicit on loopback", flag: short, addr: "127.0.0.1:8090", want: short},
		{name: "all interfaces", addr: "0.0.0.0:8090", errSub: "non-loopback"},
		{name: "ipv6 any", addr: "[::]:8090", errSub: "non-loopback"},
		{name: "public", addr: "192.168.1.10:8090", errSub: "non-loopback"},
		{name: "missing host", addr: ":8090", errSub: "non-loopback"},
		{name: "explicit dev-token on public", flag: "dev-token", addr: "0.0.0.0:8090", errSub: "dev-token"},
		{name: "env dev-token on public", env: "dev-token", addr: "192.168.1.10:8090", errSub: "dev-token"},
		{name: "31 bytes", flag: short, addr: "0.0.0.0:8090", errSub: "31 bytes"},
		{name: "32 bytes", flag: long, addr: "0.0.0.0:8090", want: long},
		{name: "32 bytes from env", env: long, addr: "[::]:8090", want: long},
		{name: "30-byte runes", flag: cjk30, addr: "10.1.2.3:8090", errSub: "30 bytes"},
		{name: "33-byte runes", flag: cjk33, addr: "10.1.2.3:8090", want: cjk33},
		{name: "flag wins over env", flag: long, env: "dev-token", addr: "0.0.0.0:8090", want: long},
		{name: "short flag wins over long env", flag: "secret", env: long, addr: "10.0.0.8:8090", errSub: "-token is 6 bytes"},
		{name: "dev-token flag wins over long env", flag: "dev-token", env: long, addr: "10.0.0.8:8090", errSub: "refusing -token"},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			got, err := resolveToken(tc.flag, tc.env, tc.addr)
			if tc.errSub != "" {
				if err == nil {
					t.Fatalf("expected an error containing %q, got token %q", tc.errSub, got)
				}
				if got != "" {
					t.Fatalf("refused token was returned: %q (err %v)", got, err)
				}
				if !strings.Contains(err.Error(), tc.errSub) {
					t.Fatalf("error %q, want substring %q", err, tc.errSub)
				}
				return
			}
			if err != nil {
				t.Fatal(err)
			}
			if got != tc.want {
				t.Fatalf("token %q, want %q", got, tc.want)
			}
		})
	}
}
