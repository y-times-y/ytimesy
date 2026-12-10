// Package browser resolves the one DevTools endpoint this helper may use.
//
// There is no discovery: the helper never reads browser profile folders or
// scans ports. The app that starts it hands over a loopback WebSocket address.
package browser

import (
	"errors"
	"fmt"
	"net"
	"net/url"
	"os"
)

// WSURL is the BU_CDP_WS address. It must be a ws:// URL on a loopback address.
func WSURL() (string, error) {
	raw := os.Getenv("BU_CDP_WS")
	if raw == "" {
		return "", errors.New("the browser address is missing (BU_CDP_WS)")
	}
	return CheckLoopback(raw)
}

// CheckLoopback accepts only ws://127.0.0.1, ws://[::1] or ws://localhost.
func CheckLoopback(raw string) (string, error) {
	u, err := url.Parse(raw)
	if err != nil || u.Scheme != "ws" || u.Hostname() == "" {
		return "", errors.New("the browser address must be a ws:// URL")
	}
	host := u.Hostname()
	if host != "localhost" {
		ip := net.ParseIP(host)
		if ip == nil || !ip.IsLoopback() {
			return "", fmt.Errorf("the browser address must be on this computer (got %s)", host)
		}
	}
	return raw, nil
}
