package browser

import "testing"

func TestOnlyLoopbackWebSocketsAreAccepted(t *testing.T) {
	for _, ok := range []string{"ws://127.0.0.1:9/abc/devtools/browser/x", "ws://[::1]:9/x", "ws://localhost:9/x"} {
		if _, err := CheckLoopback(ok); err != nil {
			t.Errorf("%s: %v", ok, err)
		}
	}
	for _, bad := range []string{"wss://127.0.0.1/x", "ws://10.0.0.1/x", "ws://example.com/x", "http://127.0.0.1/x", "ws://127.0.0.1.evil.com/x", "", "ws:///x"} {
		if _, err := CheckLoopback(bad); err == nil {
			t.Errorf("%q accepted", bad)
		}
	}
}

func TestMissingAddressIsAnError(t *testing.T) {
	t.Setenv("BU_CDP_WS", "")
	t.Setenv("BU_CDP_URL", "http://127.0.0.1:9222")
	if _, err := WSURL(); err == nil {
		t.Fatal("must not fall back to any other source")
	}
}
