package main

import "testing"

func TestResolveToken(t *testing.T) {
	cases := []struct {
		name, flag, env, addr, want string
		err                         bool
	}{
		{name: "loopback v4", addr: "127.0.0.1:8090", want: "dev-token"},
		{name: "loopback any", addr: "127.1.2.3:8090", want: "dev-token"},
		{name: "localhost", addr: "localhost:8090", want: "dev-token"},
		{name: "localhost case", addr: "LOCALHOST:8090", want: "dev-token"},
		{name: "ipv6 loopback", addr: "[::1]:8090", want: "dev-token"},
		{name: "all interfaces", addr: "0.0.0.0:8090", err: true},
		{name: "ipv6 any", addr: "[::]:8090", err: true},
		{name: "public", addr: "192.168.1.10:8090", err: true},
		{name: "missing host", addr: ":8090", err: true},
		{name: "explicit flag", flag: "secret", addr: "0.0.0.0:8090", want: "secret"},
		{name: "explicit example value", flag: "dev-token", addr: "0.0.0.0:8090", want: "dev-token"},
		{name: "env", env: "from-env", addr: "0.0.0.0:8090", want: "from-env"},
		{name: "flag wins over env", flag: "flag", env: "env", addr: "0.0.0.0:8090", want: "flag"},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			got, err := resolveToken(tc.flag, tc.env, tc.addr)
			if tc.err {
				if err == nil {
					t.Fatalf("expected an error, got %q", got)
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
