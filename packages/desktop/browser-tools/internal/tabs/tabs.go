// Package tabs classifies browser pages by URL.
package tabs

import "strings"

// Internal is a browser page, such as chrome:// or about:.
func Internal(url string) bool {
	for _, p := range []string{"chrome://", "chrome-untrusted://", "devtools://", "chrome-extension://", "about:"} {
		if strings.HasPrefix(url, p) {
			return true
		}
	}
	return false
}
