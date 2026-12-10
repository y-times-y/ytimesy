package tools_test

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/coder/websocket"

	"ytimesy-browser-tools/internal/daemon"
	"ytimesy-browser-tools/internal/helpers"
	"ytimesy-browser-tools/internal/ipc"
	"ytimesy-browser-tools/internal/mcp"
	"ytimesy-browser-tools/internal/tools"
)

var allowed = []string{
	"browser_page_info", "browser_goto", "browser_click", "browser_type", "browser_fill", "browser_press",
	"browser_dispatch_key", "browser_scroll", "browser_screenshot", "browser_js", "browser_wait",
	"browser_wait_for_load", "browser_wait_for_element", "browser_wait_for_network_idle",
}

// fakeBrowser answers the few DevTools calls a page needs and records every method.
type fakeBrowser struct {
	mu          sync.Mutex
	methods     []string
	focusedType string
	// captureParams is the last Page.captureScreenshot request's params.
	captureParams map[string]any
}

func (f *fakeBrowser) handler(w http.ResponseWriter, r *http.Request) {
	c, err := websocket.Accept(w, r, nil)
	if err != nil {
		return
	}
	defer c.CloseNow()
	for {
		_, data, err := c.Read(r.Context())
		if err != nil {
			return
		}
		var req struct {
			ID     int64          `json:"id"`
			Method string         `json:"method"`
			Params map[string]any `json:"params"`
		}
		_ = json.Unmarshal(data, &req)
		f.mu.Lock()
		f.methods = append(f.methods, req.Method)
		f.mu.Unlock()
		result := map[string]any{}
		switch req.Method {
		case "Target.getTargets":
			result = map[string]any{"targetInfos": []any{map[string]any{"targetId": "T1", "type": "page", "url": "about:blank", "title": ""}}}
		case "Target.attachToTarget":
			result = map[string]any{"sessionId": "S1"}
		case "Runtime.evaluate":
			expr, _ := req.Params["expression"].(string)
			value := any("ok")
			if strings.Contains(expr, `type === "password"`) {
				value = f.focusedType == "password"
			}
			if strings.Contains(expr, "readyState") {
				value = "complete"
			}
			result = map[string]any{"result": map[string]any{"type": "string", "value": value}}
		case "Page.getLayoutMetrics":
			// A 2x display: the device viewport is twice the CSS one.
			result = map[string]any{
				"cssVisualViewport": map[string]any{"pageX": 0, "pageY": 40, "clientWidth": 824, "clientHeight": 750},
				"visualViewport":    map[string]any{"clientWidth": 1648, "clientHeight": 1500},
				"cssContentSize":    map[string]any{"width": 824, "height": 2000},
			}
		case "Page.captureScreenshot":
			f.mu.Lock()
			f.captureParams = req.Params
			f.mu.Unlock()
			result = map[string]any{"data": "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg=="}
		}
		b, _ := json.Marshal(map[string]any{"id": req.ID, "result": result})
		_ = c.Write(r.Context(), websocket.MessageText, b)
	}
}

func start(t *testing.T, f *fakeBrowser) []mcp.Tool {
	t.Helper()
	dir, err := os.MkdirTemp("", "ybt")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = os.RemoveAll(dir) })
	t.Setenv("BH_HOME", dir)
	srv := httptest.NewServer(http.HandlerFunc(f.handler))
	t.Cleanup(srv.Close)
	t.Setenv("BU_CDP_WS", "ws"+strings.TrimPrefix(srv.URL, "http")+"/x")
	d := daemon.New(ipc.Name(), func(string) {})
	ctx, cancel := context.WithCancel(context.Background())
	t.Cleanup(cancel)
	if err := d.Start(ctx); err != nil {
		t.Fatal(err)
	}
	go func() { _ = d.Serve(ctx) }()
	// The helper's own first call can come at once: once Ready closes, the socket answers.
	select {
	case <-d.Ready():
	case <-time.After(5 * time.Second):
		t.Fatal("the daemon never became ready")
	}
	if !ipc.Ping(ipc.Name(), 200*time.Millisecond) {
		t.Fatal("the socket did not answer right after Ready")
	}
	for i := 0; i < 100 && !ipc.Ping(ipc.Name(), 200*time.Millisecond); i++ {
		time.Sleep(20 * time.Millisecond)
	}
	return tools.Build(helpers.New(ipc.Name()))
}

func call(t *testing.T, list []mcp.Tool, name, args string) mcp.Result {
	t.Helper()
	for _, tl := range list {
		if tl.Name == name {
			return tl.Handler(context.Background(), json.RawMessage(args))
		}
	}
	t.Fatalf("no tool %s", name)
	return mcp.Result{}
}

func TestToolListIsTheAllowList(t *testing.T) {
	got := tools.Names(tools.Build(helpers.New("x")))
	if strings.Join(got, ",") != strings.Join(allowed, ",") {
		t.Fatalf("tool list changed:\n got %v\nwant %v", got, allowed)
	}
}

func TestGotoPageInfoAndJS(t *testing.T) {
	f := &fakeBrowser{}
	list := start(t, f)
	if r := call(t, list, "browser_goto", `{"url":"http://127.0.0.1:1/"}`); r.IsError {
		t.Fatal(r.Content[0].Text)
	}
	if r := call(t, list, "browser_js", `{"expression":"1+1"}`); r.IsError || r.Content[0].Text != `"ok"` {
		t.Fatalf("%+v", r)
	}
	if r := call(t, list, "browser_wait_for_load", `{}`); r.IsError || r.Content[0].Text != `{"ok":true}` {
		t.Fatalf("%+v", r)
	}
	r := call(t, list, "browser_screenshot", `{}`)
	if r.IsError || len(r.Content) != 2 || r.Content[1].Type != "image" {
		t.Fatalf("%+v", r)
	}
	if r := call(t, list, "browser_js", `{"expression":""}`); !r.IsError {
		t.Fatal("empty script must fail")
	}
}

// A screenshot is in page (CSS) pixels, so the coordinates a model reads off it are the ones browser_click takes.
func TestScreenshotIsInPageCoordinates(t *testing.T) {
	f := &fakeBrowser{}
	list := start(t, f)
	if r := call(t, list, "browser_screenshot", `{}`); r.IsError {
		t.Fatalf("%+v", r)
	}
	f.mu.Lock()
	clip, _ := f.captureParams["clip"].(map[string]any)
	f.mu.Unlock()
	if clip == nil || clip["scale"] != float64(0.5) || clip["width"] != float64(824) || clip["height"] != float64(750) || clip["y"] != float64(40) {
		t.Fatalf("the capture must be the CSS viewport at 1/devicePixelRatio: %+v", clip)
	}
	if r := call(t, list, "browser_screenshot", `{"full":true}`); r.IsError {
		t.Fatalf("%+v", r)
	}
	f.mu.Lock()
	clip, _ = f.captureParams["clip"].(map[string]any)
	f.mu.Unlock()
	if clip == nil || clip["scale"] != float64(0.5) || clip["height"] != float64(2000) || clip["y"] != float64(0) {
		t.Fatalf("a full capture is the whole content at 1/devicePixelRatio: %+v", clip)
	}
}

func TestPasswordFieldIsNeverTyped(t *testing.T) {
	f := &fakeBrowser{focusedType: "password"}
	list := start(t, f)
	for name, args := range map[string]string{
		"browser_type":  `{"text":"secret"}`,
		"browser_fill":  `{"selector":"#p","text":"secret"}`,
		"browser_press": `{"key":"a"}`,
	} {
		r := call(t, list, name, args)
		if !r.IsError || !strings.Contains(r.Content[0].Text, "password") {
			t.Fatalf("%s: %+v", name, r)
		}
	}
	f.mu.Lock()
	defer f.mu.Unlock()
	for _, m := range f.methods {
		if m == "Input.insertText" || m == "Input.dispatchKeyEvent" {
			t.Fatalf("a key reached the page: %s", m)
		}
	}
}

func TestLimits(t *testing.T) {
	list := tools.Build(helpers.New("x"))
	if r := call(t, list, "browser_wait", `{"seconds":26}`); !r.IsError {
		t.Fatal("wait over 25 s must fail")
	}
	if r := call(t, list, "browser_type", `{"text":"`+strings.Repeat("a", 4001)+`"}`); !r.IsError {
		t.Fatal("long text must fail")
	}
}
