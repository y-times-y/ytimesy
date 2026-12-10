// Package helpers is the browser API agents call from snippets and MCP tools.
// Each helper talks to the daemon over IPC; none of them hold browser state.
package helpers

import (
	"bytes"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"image"
	"image/png"
	"math"
	"math/big"
	"os"
	"path/filepath"
	"strings"
	"time"
	"unicode"

	"golang.org/x/image/draw"

	"ytimesy-browser-tools/internal/ipc"
	"ytimesy-browser-tools/internal/paths"
)

const (
	callTimeout           = 5 * time.Second
	screenshotTimeout     = 10 * time.Second
	fullScreenshotTimeout = 60 * time.Second // long pages take several seconds to capture
	wheelTimeout          = 3 * time.Second
	navigateTimeout       = 25 * time.Second // a slow server holds the navigation open
)

// M is a JSON object.
type M = map[string]any

// H drives the daemon of this process, on its attached page.
type H struct {
	Name      string
	session   string  // a pinned session; "" follows the daemon's attached page
	selectAll float64 // cached select-all modifier: 4 on macOS, else 2
	// Send is the IPC round trip; tests replace it.
	Send func(req M, timeout time.Duration) (M, error)
}

func New(name string) *H {
	h := &H{Name: name}
	h.Send = func(req M, timeout time.Duration) (M, error) {
		m, err := ipc.Call(name, timeout, req)
		if errors.Is(err, os.ErrDeadlineExceeded) {
			label := req["method"]
			if label == nil {
				label = req["meta"]
			}
			return nil, fmt.Errorf("%v timed out after %gs waiting for the page", label, timeout.Seconds())
		}
		return m, err
	}
	return h
}

// PinnedSession is the pinned tab's session, or "" for the attached tab.
func (h *H) PinnedSession() string { return h.session }

func (h *H) send(req M, timeout time.Duration) (M, error) {
	m, err := h.Send(req, timeout)
	if err != nil {
		return nil, err
	}
	if e, ok := m["error"]; ok {
		return nil, fmt.Errorf("%v", e)
	}
	return m, nil
}

// CDP sends a raw CDP command on the attached session (or session, when given).
func (h *H) CDP(method string, params M, session string) (M, error) {
	return h.cdpTimeout(method, params, session, callTimeout)
}

func (h *H) cdpTimeout(method string, params M, session string, timeout time.Duration) (M, error) {
	if params == nil {
		params = M{}
	}
	if session == "" && h.session != "" && !strings.HasPrefix(method, "Target.") {
		session = h.session
	}
	req := M{"method": method, "params": params, "session_id": nil}
	if session != "" {
		req["session_id"] = session
	}
	m, err := h.send(req, timeout)
	if err != nil {
		return nil, err
	}
	res, _ := m["result"].(M)
	if res == nil {
		res = M{}
	}
	return res, nil
}

func (h *H) DrainEvents() ([]any, error) { return h.drain("", "") }

// drain returns buffered events; with session, only that session's, leaving the rest.
func (h *H) drain(session, methodPrefix string) ([]any, error) {
	req := M{"meta": "drain_events"}
	if session != "" {
		req["session_id"] = session
	}
	if methodPrefix != "" {
		req["method_prefix"] = methodPrefix
	}
	m, err := h.send(req, callTimeout)
	if err != nil {
		return nil, err
	}
	ev, _ := m["events"].([]any)
	return ev, nil
}

// --- JavaScript in the page ---

func snippet(expr string) string {
	s := strings.ReplaceAll(strings.TrimSpace(expr), "\n", `\n`)
	if len(s) > 160 {
		s = s[:157] + "..."
	}
	return s
}

func (h *H) evaluate(expr, session string) (any, error) {
	r, err := h.CDP("Runtime.evaluate", M{"expression": expr, "returnByValue": true, "awaitPromise": true}, session)
	if err != nil {
		return nil, fmt.Errorf("%w; expression: %s", err, snippet(expr))
	}
	result, _ := r["result"].(M)
	details, _ := r["exceptionDetails"].(M)
	if details != nil || result["subtype"] == "error" {
		desc, _ := result["description"].(string)
		if exc, ok := details["exception"].(M); desc == "" && ok {
			desc, _ = exc["description"].(string)
			if v, ok := exc["value"]; desc == "" && ok {
				desc = fmt.Sprint(v)
			}
		}
		if desc == "" && details != nil {
			desc, _ = details["text"].(string)
		}
		if desc == "" {
			desc = "JavaScript evaluation failed"
		}
		loc := ""
		if l, ok := details["lineNumber"]; ok {
			loc = fmt.Sprintf(" at line %v, column %v", l, details["columnNumber"])
		}
		return nil, fmt.Errorf("JavaScript evaluation failed%s: %s; expression: %s", loc, desc, snippet(expr))
	}
	if v, ok := result["value"]; ok {
		return v, nil
	}
	if u, ok := result["unserializableValue"].(string); ok {
		switch u {
		case "NaN":
			return math.NaN(), nil
		case "Infinity":
			return math.Inf(1), nil
		case "-Infinity":
			return math.Inf(-1), nil
		case "-0":
			return math.Copysign(0, -1), nil
		}
		if n, ok := new(big.Int).SetString(strings.TrimSuffix(u, "n"), 10); ok {
			return n, nil // a BigInt
		}
		return u, nil
	}
	return nil, nil
}

// JS evaluates expr in the attached page. A top-level `return` is retried
// inside a function wrapper.
func (h *H) JS(expr string) (any, error) { return h.evalOrWrap(expr, "") }

func (h *H) evalOrWrap(expr, session string) (any, error) {
	v, err := h.evaluate(expr, session)
	if err != nil && strings.Contains(err.Error(), "Illegal return statement") {
		return h.evaluate("(function(){"+expr+"})()", session)
	}
	return v, err
}

func quote(s string) string {
	b, _ := json.Marshal(s) //nolint:errchkjson // Strings always encode to JSON.
	return string(b)
}

// --- navigation ---

func (h *H) GotoURL(url string) (M, error) { return h.gotoOn(url, "") }

// gotoOn navigates session ("" is the attached page).
func (h *H) gotoOn(url, session string) (M, error) {
	return h.cdpTimeout("Page.navigate", M{"url": url}, session, navigateTimeout)
}

// PageInfo is viewport, scroll and page size; or the open native dialog, which freezes the page.
func (h *H) PageInfo() (M, error) {
	m, err := h.send(M{"meta": "pending_dialog", "session_id": h.session}, callTimeout)
	if err != nil {
		return nil, err
	}
	if d := m["dialog"]; d != nil {
		return M{"dialog": d}, nil
	}
	v, err := h.evaluate("JSON.stringify({url:location.href,title:document.title,w:innerWidth,h:innerHeight,sx:scrollX,sy:scrollY,pw:document.documentElement.scrollWidth,ph:document.documentElement.scrollHeight})", "")
	if err != nil {
		return nil, err
	}
	var info M
	err = json.Unmarshal([]byte(fmt.Sprint(v)), &info)
	return info, err
}

// --- input ---

func (h *H) ClickAtXY(x, y float64, button string, clicks int) error {
	for _, t := range []string{"mousePressed", "mouseReleased"} {
		if _, err := h.CDP("Input.dispatchMouseEvent", M{"type": t, "x": x, "y": y, "button": button, "clickCount": clicks}, ""); err != nil {
			return err
		}
	}
	return nil
}

func (h *H) TypeText(text string) error {
	_, err := h.CDP("Input.insertText", M{"text": text}, "")
	return err
}

func (h *H) selectAllModifier() float64 {
	if h.selectAll == 0 {
		h.selectAll = 2
		if r, err := h.CDP("Browser.getVersion", nil, ""); err == nil {
			if ua, _ := r["userAgent"].(string); strings.Contains(ua, "Mac OS X") || strings.Contains(ua, "Macintosh") {
				h.selectAll = 4
			}
		}
	}
	return h.selectAll
}

// FillInput types into framework-managed inputs (React, Vue) with real key
// events, then fires input and change so the framework sees the value.
func (h *H) FillInput(selector, text string, clearFirst bool, timeout float64) error {
	if timeout > 0 {
		if ok, err := h.WaitForElement(selector, timeout, false); err != nil || !ok {
			return fmt.Errorf("fill_input: element not found: %s", selector)
		}
	}
	q := quote(selector)
	focused, err := h.JS("(()=>{const e=document.querySelector(" + q + ");if(!e)return false;e.focus();return true;})()")
	if err != nil {
		return err
	}
	if focused != true {
		return fmt.Errorf("fill_input: element not found: %s", selector)
	}
	if clearFirst {
		// Raw select-all with the editing command; press_key would also emit a char event.
		sel := M{"key": "a", "code": "KeyA", "modifiers": h.selectAllModifier(), "windowsVirtualKeyCode": 65, "nativeVirtualKeyCode": 65}
		down := M{"type": "rawKeyDown", "commands": []string{"SelectAll"}}
		up := M{"type": "keyUp"}
		for k, v := range sel {
			down[k], up[k] = v, v
		}
		for _, ev := range []M{down, up} {
			if _, err := h.CDP("Input.dispatchKeyEvent", ev, ""); err != nil {
				return err
			}
		}
		if err := h.PressKey("Backspace", 0); err != nil {
			return err
		}
	}
	for _, ch := range text {
		if err := h.PressKey(string(ch), 0); err != nil {
			return err
		}
	}
	_, err = h.JS("(()=>{const e=document.querySelector(" + q + ");if(!e)return;e.dispatchEvent(new Event('input',{bubbles:true}));e.dispatchEvent(new Event('change',{bubbles:true}));})();")
	return err
}

type namedKey struct {
	vk         int
	code, text string
}

var namedKeys = map[string]namedKey{
	"Enter": {13, "Enter", "\r"}, "Tab": {9, "Tab", "\t"}, "Backspace": {8, "Backspace", ""},
	"Escape": {27, "Escape", ""}, "Delete": {46, "Delete", ""}, " ": {32, "Space", " "},
	"ArrowLeft": {37, "ArrowLeft", ""}, "ArrowUp": {38, "ArrowUp", ""},
	"ArrowRight": {39, "ArrowRight", ""}, "ArrowDown": {40, "ArrowDown", ""},
	"Home": {36, "Home", ""}, "End": {35, "End", ""}, "PageUp": {33, "PageUp", ""}, "PageDown": {34, "PageDown", ""},
}

// US-layout physical keys for ASCII punctuation, and the shifted characters that share them.
var punctuation = map[rune]namedKey{
	'`': {192, "Backquote", ""}, '-': {189, "Minus", ""}, '=': {187, "Equal", ""}, '[': {219, "BracketLeft", ""},
	']': {221, "BracketRight", ""}, '\\': {220, "Backslash", ""}, ';': {186, "Semicolon", ""}, '\'': {222, "Quote", ""},
	',': {188, "Comma", ""}, '.': {190, "Period", ""}, '/': {191, "Slash", ""},
}
var shifted = map[rune]rune{
	'~': '`', '!': '1', '@': '2', '#': '3', '$': '4', '%': '5', '^': '6', '&': '7', '*': '8', '(': '9', ')': '0',
	'_': '-', '+': '=', '{': '[', '}': ']', '|': '\\', ':': ';', '"': '\'', '<': ',', '>': '.', '?': '/',
}

// printableKey is the US-layout code and virtual key for one ASCII character.
func printableKey(c rune) (code string, vk int, shift, ok bool) {
	if c > unicode.MaxASCII { // e.g. dotless ı upper-cases to I but has no US key
		return "", 0, false, false
	}
	base, isShifted := shifted[c]
	if !isShifted {
		base = c
	}
	shift = isShifted || unicode.IsUpper(c)
	switch u := unicode.ToUpper(base); {
	case u >= 'A' && u <= 'Z':
		return "Key" + string(u), int(u), shift, true
	case base >= '0' && base <= '9':
		return "Digit" + string(base), int(base), shift, true
	}
	if k, ok := punctuation[base]; ok {
		return k.code, k.vk, shift, true
	}
	return "", 0, false, false
}

// PressKey sends keyDown/char/keyUp with the code and keyCode a US keyboard
// would. Modifiers: 1 Alt, 2 Ctrl, 4 Meta, 8 Shift.
func (h *H) PressKey(key string, modifiers int) error {
	var code, text string
	var vk int
	runes := []rune(key)
	switch k, named := namedKeys[key]; {
	case named:
		vk, code, text = k.vk, k.code, k.text
	case len(runes) == 1:
		text = key
		if c, v, shift, ok := printableKey(runes[0]); ok {
			code, vk = c, v
			if shift && modifiers&7 == 0 {
				modifiers |= 8
			}
		}
	default:
		code = key
	}
	base := M{"key": key, "code": code, "modifiers": modifiers, "windowsVirtualKeyCode": vk, "nativeVirtualKeyCode": vk}
	with := func(extra M) M {
		out := M{}
		for k, v := range base {
			out[k] = v
		}
		for k, v := range extra {
			out[k] = v
		}
		return out
	}
	printable := len(runes) == 1 && text != "" && modifiers&7 == 0
	down := with(M{"type": "keyDown"})
	if !printable && text != "" {
		down["text"] = text
	}
	events := []M{down}
	if printable {
		events = append(events, with(M{"type": "char", "text": text}))
	}
	events = append(events, with(M{"type": "keyUp"}))
	for _, ev := range events {
		if _, err := h.CDP("Input.dispatchKeyEvent", ev, ""); err != nil {
			return err
		}
	}
	return nil
}

// Scroll sends a wheel event. A hidden tab in a local Chrome may never answer
// it (the daemon only brings automation browsers' tabs forward), so a timeout
// is retried once with focus emulation, which does not move the user's tabs.
func (h *H) Scroll(x, y, dy, dx float64) error {
	wheel := M{"type": "mouseWheel", "x": x, "y": y, "deltaX": dx, "deltaY": dy}
	_, err := h.cdpTimeout("Input.dispatchMouseEvent", wheel, "", wheelTimeout)
	if err == nil || !strings.Contains(err.Error(), "timed out") {
		return err
	}
	// Disable even if enabling failed: Chrome may have applied it before its reply was lost.
	defer func() { _, _ = h.CDP("Emulation.setFocusEmulationEnabled", M{"enabled": false}, "") }()
	if _, ferr := h.CDP("Emulation.setFocusEmulationEnabled", M{"enabled": true}, ""); ferr != nil {
		return err
	}
	_, err = h.CDP("Input.dispatchMouseEvent", wheel, "")
	return err
}

func (h *H) DispatchKey(selector, key, event string) error {
	kc := map[string]int{"Enter": 13, "Tab": 9, "Escape": 27, "Backspace": 8, " ": 32, "ArrowLeft": 37, "ArrowUp": 38, "ArrowRight": 39, "ArrowDown": 40}[key]
	if r := []rune(key); kc == 0 && len(r) == 1 {
		kc = int(r[0])
	}
	dispatched, err := h.JS(fmt.Sprintf("(()=>{const e=document.querySelector(%s);if(!e)return false;e.focus();e.dispatchEvent(new KeyboardEvent(%s,{key:%s,code:%s,keyCode:%d,which:%d,bubbles:true}));return true;})()",
		quote(selector), quote(event), quote(key), quote(key), kc, kc))
	if err != nil {
		return err
	}
	if dispatched != true {
		return fmt.Errorf("no element for %s", selector)
	}
	return nil
}

// --- screenshots ---

// CaptureScreenshot saves a PNG; maxDim > 0 downscales so neither side exceeds it.
func (h *H) CaptureScreenshot(path string, full bool, maxDim int) (string, error) {
	if path == "" {
		path = filepath.Join(paths.TmpDir(), "shot.png")
	}
	timeout := screenshotTimeout
	if full {
		timeout = fullScreenshotTimeout
	}
	params := M{"format": "png", "captureBeyondViewport": full}
	// The picture is in page (CSS) pixels at scale 1, so a position read off it is the position
	// browser_click takes. Without a clip a 2x display gives a picture twice as wide as the page.
	if clip := h.captureClip(full); clip != nil {
		params["clip"] = clip
	}
	r, err := h.cdpTimeout("Page.captureScreenshot", params, "", timeout)
	if err != nil {
		if strings.Contains(err.Error(), "timed out") {
			return "", fmt.Errorf("Page.captureScreenshot timed out after %gs", timeout.Seconds())
		}
		return "", err
	}
	raw, err := base64.StdEncoding.DecodeString(fmt.Sprint(r["data"]))
	if err != nil {
		return "", err
	}
	if maxDim > 0 {
		if raw, err = downscale(raw, maxDim); err != nil {
			return "", err
		}
	}
	return path, os.WriteFile(path, raw, 0o644)
}

// captureClip is the capture area in CSS pixels, scaled so the picture is one pixel per CSS pixel
// (a clip is cut in CSS pixels, but the picture comes out in device pixels: on a 2x display scale 0.5
// gives the page's own size). Nil when the page cannot say.
func (h *H) captureClip(full bool) M {
	m, err := h.cdpTimeout("Page.getLayoutMetrics", M{}, "", callTimeout)
	if err != nil {
		return nil
	}
	num := func(v M, key string) (float64, bool) {
		f, ok := v[key].(float64)
		return f, ok
	}
	vv, _ := m["cssVisualViewport"].(M)
	cw, okW := num(vv, "clientWidth")
	ch, okH := num(vv, "clientHeight")
	if !okW || !okH || cw <= 0 || ch <= 0 {
		return nil
	}
	scale := 1.0
	if dev, _ := m["visualViewport"].(M); dev != nil {
		if dw, ok := num(dev, "clientWidth"); ok && dw > cw {
			scale = cw / dw
		}
	}
	if full {
		content, _ := m["cssContentSize"].(M)
		w, okW := num(content, "width")
		hh, okH := num(content, "height")
		if !okW || !okH || w <= 0 || hh <= 0 {
			return nil
		}
		return M{"x": 0, "y": 0, "width": w, "height": hh, "scale": scale}
	}
	x, _ := num(vv, "pageX")
	y, _ := num(vv, "pageY")
	return M{"x": x, "y": y, "width": cw, "height": ch, "scale": scale}
}

func downscale(raw []byte, maxDim int) ([]byte, error) {
	img, err := png.Decode(bytes.NewReader(raw))
	if err != nil {
		return nil, err
	}
	b := img.Bounds()
	long := max(b.Dx(), b.Dy())
	if long <= maxDim {
		return raw, nil
	}
	s := float64(maxDim) / float64(long)
	dst := image.NewRGBA(image.Rect(0, 0, max(1, int(math.Round(float64(b.Dx())*s))), max(1, int(math.Round(float64(b.Dy())*s)))))
	draw.CatmullRom.Scale(dst, dst.Bounds(), img, b, draw.Src, nil)
	var buf bytes.Buffer
	err = png.Encode(&buf, dst)
	return buf.Bytes(), err
}

// --- tabs ---

// --- waiting ---

func Wait(seconds float64) { time.Sleep(time.Duration(seconds * float64(time.Second))) }

func (h *H) poll(timeout float64, interval time.Duration, check func() (bool, error)) (bool, error) {
	deadline := time.Now().Add(time.Duration(timeout * float64(time.Second)))
	for time.Now().Before(deadline) {
		ok, err := check()
		if err != nil || ok {
			return ok, err
		}
		time.Sleep(interval)
	}
	return false, nil
}

func (h *H) WaitForLoad(timeout float64) (bool, error) {
	return h.poll(timeout, 300*time.Millisecond, func() (bool, error) {
		v, err := h.JS("document.readyState")
		return v == "complete", err
	})
}

// WaitForElement polls for selector; visible also requires it to be rendered.
func (h *H) WaitForElement(selector string, timeout float64, visible bool) (bool, error) {
	q := quote(selector)
	check := "!!document.querySelector(" + q + ")"
	if visible {
		check = "(()=>{const e=document.querySelector(" + q + ");if(!e)return false;" +
			"if(typeof e.checkVisibility==='function')return e.checkVisibility({checkOpacity:true,checkVisibilityCSS:true});" +
			"const s=getComputedStyle(e);return s.display!=='none'&&s.visibility!=='hidden'&&s.opacity!=='0'})()"
	}
	return h.poll(timeout, 300*time.Millisecond, func() (bool, error) {
		v, err := h.JS(check)
		return v == true, err
	})
}

// WaitForNetworkIdle waits until no requests are in flight on the attached
// session and no Network events arrived for idleMs.
func (h *H) WaitForNetworkIdle(timeout float64, idleMs int) (bool, error) {
	var active any = h.session
	if h.session == "" {
		s, err := h.send(M{"meta": "session"}, callTimeout)
		if err != nil {
			return false, err
		}
		active = s["session_id"]
	}
	inflight := map[any]bool{}
	last := time.Now()
	return h.poll(timeout, 100*time.Millisecond, func() (bool, error) {
		events, err := h.drain(fmt.Sprint(active), "Network.")
		if err != nil {
			return false, err
		}
		for _, ev := range events {
			e, _ := ev.(M)
			if e["session_id"] != active {
				continue
			}
			method, _ := e["method"].(string)
			params, _ := e["params"].(M)
			switch {
			case method == "Network.requestWillBeSent":
				inflight[params["requestId"]] = true
				last = time.Now()
			case method == "Network.loadingFinished" || method == "Network.loadingFailed":
				delete(inflight, params["requestId"])
				last = time.Now()
			case strings.HasPrefix(method, "Network."):
				last = time.Now()
			}
		}
		return len(inflight) == 0 && time.Since(last) >= time.Duration(idleMs)*time.Millisecond, nil
	})
}
