// Package tools is the allow-listed set of page tools the helper serves.
// Every tool is one call of a page helper; nothing else is reachable.
package tools

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"os"
	"strings"
	"time"

	"ytimesy-browser-tools/internal/helpers"
	"ytimesy-browser-tools/internal/mcp"
)

const (
	maxText       = 4000  // typed text
	maxExpression = 20000 // page script
	maxResult     = 20000 // characters of a script result
	maxSeconds    = 25.0  // a wait
	maxImage      = 8 << 20
	defaultMaxDim = 1280
)

type props = map[string]any

func schema(required []string, p props) map[string]any {
	if required == nil {
		required = []string{}
	}
	return map[string]any{"type": "object", "properties": p, "required": required, "additionalProperties": false}
}

var (
	str  = func(desc string) props { return props{"type": "string", "description": desc} }
	num  = func(desc string) props { return props{"type": "number", "description": desc} }
	intg = func(desc string) props { return props{"type": "integer", "description": desc} }
	flag = func(desc string) props { return props{"type": "boolean", "description": desc} }
)

func clip(s string, n int) string {
	r := []rune(s)
	if len(r) <= n {
		return s
	}
	return string(r[:n]) + fmt.Sprintf("... (%d more characters)", len(r)-n)
}

func jsonText(v any) mcp.Result {
	b, err := json.Marshal(v)
	if err != nil {
		return mcp.Error(err.Error())
	}
	return mcp.Text(clip(string(b), maxResult))
}

func ok() mcp.Result { return mcp.Text(`{"ok":true}`) }

func parse(raw json.RawMessage, into any) error {
	if len(raw) == 0 || string(raw) == "null" {
		raw = []byte("{}")
	}
	return json.Unmarshal(raw, into)
}

// A password field is never typed into: the person types those.
func passwordFocused(h *helpers.H) bool {
	v, err := h.JS(`(() => { let e = document.activeElement; while (e?.shadowRoot?.activeElement) e = e.shadowRoot.activeElement; return e?.type === "password"; })()`)
	return err == nil && v == true
}

func passwordSelector(h *helpers.H, selector string) bool {
	b, _ := json.Marshal(selector)
	v, err := h.JS(`document.querySelector(` + string(b) + `)?.type === "password"`)
	return err == nil && v == true
}

const passwordRefused = "Typing into a password field is not allowed. Ask the person to type it."

// Build returns the tools, driving the page through h.
func Build(h *helpers.H) []mcp.Tool {
	wrap := func(name, desc string, sc map[string]any, fn func(args json.RawMessage) mcp.Result) mcp.Tool {
		return mcp.Tool{Name: name, Description: desc, Schema: sc, Handler: func(_ context.Context, args json.RawMessage) mcp.Result {
			defer func() { _ = recover() }()
			return fn(args)
		}}
	}
	fail := func(err error) mcp.Result { return mcp.Error(clip(err.Error(), 600)) }

	return []mcp.Tool{
		wrap("browser_page_info", "Url, title, viewport and scroll size of the page.", schema(nil, props{}),
			func(json.RawMessage) mcp.Result {
				v, err := h.PageInfo()
				if err != nil {
					return fail(err)
				}
				return jsonText(v)
			}),
		wrap("browser_goto", "Open a web address in the page.", schema([]string{"url"}, props{"url": str("Address to open.")}),
			func(raw json.RawMessage) mcp.Result {
				var a struct {
					URL string `json:"url"`
				}
				if err := parse(raw, &a); err != nil || a.URL == "" {
					return mcp.Error("url is required")
				}
				v, err := h.GotoURL(a.URL)
				if err != nil {
					return fail(err)
				}
				return jsonText(v)
			}),
		wrap("browser_click", "Click at page coordinates (x, y).", schema([]string{"x", "y"}, props{
			"x": intg("Horizontal position."), "y": intg("Vertical position."),
			"button": str("left, right or middle. Default left."), "clicks": intg("Click count. Default 1."),
		}), func(raw json.RawMessage) mcp.Result {
			var a struct {
				X, Y   float64
				Button string
				Clicks int
			}
			if err := parse(raw, &a); err != nil {
				return fail(err)
			}
			if a.Button == "" {
				a.Button = "left"
			}
			if a.Clicks == 0 {
				a.Clicks = 1
			}
			if err := h.ClickAtXY(a.X, a.Y, a.Button, a.Clicks); err != nil {
				return fail(err)
			}
			return ok()
		}),
		wrap("browser_type", "Type text into the focused element.", schema([]string{"text"}, props{"text": str("Text to type.")}),
			func(raw json.RawMessage) mcp.Result {
				var a struct {
					Text string `json:"text"`
				}
				if err := parse(raw, &a); err != nil {
					return fail(err)
				}
				if len([]rune(a.Text)) > maxText {
					return mcp.Error("The text is too long.")
				}
				if passwordFocused(h) {
					return mcp.Error(passwordRefused)
				}
				if err := h.TypeText(a.Text); err != nil {
					return fail(err)
				}
				return ok()
			}),
		wrap("browser_fill", "Put text into the input that matches a CSS selector.", schema([]string{"selector", "text"}, props{
			"selector": str("CSS selector."), "text": str("Text to put in."), "clear_first": flag("Clear the field first. Default true."),
		}), func(raw json.RawMessage) mcp.Result {
			a := struct {
				Selector   string `json:"selector"`
				Text       string `json:"text"`
				ClearFirst *bool  `json:"clear_first"`
			}{}
			if err := parse(raw, &a); err != nil || a.Selector == "" {
				return mcp.Error("selector is required")
			}
			if len([]rune(a.Text)) > maxText {
				return mcp.Error("The text is too long.")
			}
			if passwordSelector(h, a.Selector) {
				return mcp.Error(passwordRefused)
			}
			clear := a.ClearFirst == nil || *a.ClearFirst
			if err := h.FillInput(a.Selector, a.Text, clear, 0); err != nil {
				return fail(err)
			}
			return ok()
		}),
		wrap("browser_press", "Press a key, such as Enter, Tab, Escape or ArrowDown.", schema([]string{"key"}, props{
			"key": str("Key name or one character."), "modifiers": intg("Add: 1 Alt, 2 Ctrl, 4 Meta, 8 Shift."),
		}), func(raw json.RawMessage) mcp.Result {
			var a struct {
				Key       string `json:"key"`
				Modifiers int    `json:"modifiers"`
			}
			if err := parse(raw, &a); err != nil || a.Key == "" {
				return mcp.Error("key is required")
			}
			if len([]rune(a.Key)) == 1 && passwordFocused(h) {
				return mcp.Error(passwordRefused)
			}
			if err := h.PressKey(a.Key, a.Modifiers); err != nil {
				return fail(err)
			}
			return ok()
		}),
		wrap("browser_dispatch_key", "Send a key event to the element that matches a selector.", schema([]string{"selector", "key"}, props{
			"selector": str("CSS selector."), "key": str("Key, such as Enter."), "event": str("keypress, keydown or keyup. Default keypress."),
		}), func(raw json.RawMessage) mcp.Result {
			a := struct{ Selector, Key, Event string }{Event: "keypress"}
			var in struct {
				Selector string `json:"selector"`
				Key      string `json:"key"`
				Event    string `json:"event"`
			}
			if err := parse(raw, &in); err != nil || in.Selector == "" || in.Key == "" {
				return mcp.Error("selector and key are required")
			}
			a.Selector, a.Key = in.Selector, in.Key
			if in.Event != "" {
				a.Event = in.Event
			}
			if len([]rune(a.Key)) == 1 && passwordSelector(h, a.Selector) {
				return mcp.Error(passwordRefused)
			}
			if err := h.DispatchKey(a.Selector, a.Key, a.Event); err != nil {
				return fail(err)
			}
			return ok()
		}),
		wrap("browser_scroll", "Scroll the page at (x, y) by dy and dx pixels.", schema([]string{"x", "y"}, props{
			"x": intg("Horizontal position."), "y": intg("Vertical position."),
			"dy": intg("Vertical pixels; positive scrolls down. Default 300."), "dx": intg("Horizontal pixels. Default 0."),
		}), func(raw json.RawMessage) mcp.Result {
			a := struct {
				X, Y float64
				DY   *float64 `json:"dy"`
				DX   float64  `json:"dx"`
			}{}
			var in struct {
				X  float64  `json:"x"`
				Y  float64  `json:"y"`
				DY *float64 `json:"dy"`
				DX float64  `json:"dx"`
			}
			if err := parse(raw, &in); err != nil {
				return fail(err)
			}
			a.X, a.Y, a.DY, a.DX = in.X, in.Y, in.DY, in.DX
			dy := 300.0
			if a.DY != nil {
				dy = *a.DY
			}
			if err := h.Scroll(a.X, a.Y, dy, a.DX); err != nil {
				return fail(err)
			}
			return ok()
		}),
		wrap("browser_screenshot", "Picture of the page.", schema(nil, props{
			"full": flag("The whole page, not only what shows. Default false."), "max_dim": intg("Longest side in pixels. Default 1280."),
		}), func(raw json.RawMessage) mcp.Result {
			var a struct {
				Full   bool `json:"full"`
				MaxDim int  `json:"max_dim"`
			}
			if err := parse(raw, &a); err != nil {
				return fail(err)
			}
			if a.MaxDim <= 0 || a.MaxDim > defaultMaxDim {
				a.MaxDim = defaultMaxDim
			}
			path, err := h.CaptureScreenshot("", a.Full, a.MaxDim)
			if err != nil {
				return fail(err)
			}
			defer func() { _ = os.Remove(path) }()
			data, err := os.ReadFile(path)
			if err != nil {
				return fail(err)
			}
			if len(data) > maxImage {
				return mcp.Error("The picture is too large. Try a smaller max_dim.")
			}
			return mcp.Result{Content: []mcp.Content{
				{Type: "text", Text: fmt.Sprintf(`{"bytes":%d}`, len(data))},
				{Type: "image", Data: base64.StdEncoding.EncodeToString(data), MimeType: "image/png"},
			}}
		}),
		wrap("browser_js", "Run a JavaScript expression in the page and return its value.", schema([]string{"expression"}, props{
			"expression": str("JavaScript expression. A top-level return is allowed."),
		}), func(raw json.RawMessage) mcp.Result {
			var a struct {
				Expression string `json:"expression"`
			}
			if err := parse(raw, &a); err != nil || strings.TrimSpace(a.Expression) == "" {
				return mcp.Error("expression is required")
			}
			if len([]rune(a.Expression)) > maxExpression {
				return mcp.Error("The script is too long.")
			}
			v, err := h.JS(a.Expression)
			if err != nil {
				return fail(err)
			}
			return jsonText(v)
		}),
		wrap("browser_wait", "Wait a few seconds (at most 25).", schema(nil, props{"seconds": num("Seconds. Default 1.")}),
			func(raw json.RawMessage) mcp.Result {
				var a struct {
					Seconds *float64 `json:"seconds"`
				}
				if err := parse(raw, &a); err != nil {
					return fail(err)
				}
				s := 1.0
				if a.Seconds != nil {
					s = *a.Seconds
				}
				if s < 0 || s > maxSeconds {
					return mcp.Error("seconds must be between 0 and 25")
				}
				time.Sleep(time.Duration(s * float64(time.Second)))
				return ok()
			}),
		wrap("browser_wait_for_load", "Wait until the page has finished loading.", schema(nil, props{"timeout": num("Seconds. Default 15, at most 25.")}),
			func(raw json.RawMessage) mcp.Result {
				var a struct {
					Timeout float64 `json:"timeout"`
				}
				if err := parse(raw, &a); err != nil {
					return fail(err)
				}
				done, err := h.WaitForLoad(limit(a.Timeout, 15))
				if err != nil {
					return fail(err)
				}
				return jsonText(map[string]any{"ok": done})
			}),
		wrap("browser_wait_for_element", "Wait for an element that matches a selector.", schema([]string{"selector"}, props{
			"selector": str("CSS selector."), "timeout": num("Seconds. Default 10, at most 25."), "visible": flag("Also require it to be shown."),
		}), func(raw json.RawMessage) mcp.Result {
			var a struct {
				Selector string  `json:"selector"`
				Timeout  float64 `json:"timeout"`
				Visible  bool    `json:"visible"`
			}
			if err := parse(raw, &a); err != nil || a.Selector == "" {
				return mcp.Error("selector is required")
			}
			done, err := h.WaitForElement(a.Selector, limit(a.Timeout, 10), a.Visible)
			if err != nil {
				return fail(err)
			}
			return jsonText(map[string]any{"ok": done})
		}),
		wrap("browser_wait_for_network_idle", "Wait until the page has no requests in flight.", schema(nil, props{
			"timeout": num("Seconds. Default 10, at most 25."), "idle_ms": intg("Quiet time in ms. Default 500."),
		}), func(raw json.RawMessage) mcp.Result {
			var a struct {
				Timeout float64 `json:"timeout"`
				IdleMs  int     `json:"idle_ms"`
			}
			if err := parse(raw, &a); err != nil {
				return fail(err)
			}
			if a.IdleMs <= 0 || a.IdleMs > 10000 {
				a.IdleMs = 500
			}
			done, err := h.WaitForNetworkIdle(limit(a.Timeout, 10), a.IdleMs)
			if err != nil {
				return fail(err)
			}
			return jsonText(map[string]any{"ok": done})
		}),
	}
}

func limit(v, def float64) float64 {
	if v <= 0 {
		return def
	}
	return min(v, maxSeconds)
}

// Names lists the tool names, for the allow-list check in tests.
func Names(tools []mcp.Tool) []string {
	out := make([]string, len(tools))
	for i, t := range tools {
		out[i] = t.Name
	}
	return out
}
