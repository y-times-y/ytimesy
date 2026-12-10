// Package daemon holds the one DevTools connection of a helper run and answers
// the helpers over a private local socket. It runs inside the helper process
// (no separate process): when the helper ends, so does the connection.
package daemon

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net"
	"os"
	"strings"
	"sync"
	"time"

	"ytimesy-browser-tools/internal/browser"
	"ytimesy-browser-tools/internal/cdp"
	"ytimesy-browser-tools/internal/ipc"
	"ytimesy-browser-tools/internal/tabs"
)

const (
	bufSize         = 500
	sessionNotFound = "Session with given id not found"
)

// Target is the subset of Target.TargetInfo the daemon reads.
type Target struct {
	TargetID string `json:"targetId"`
	Type     string `json:"type"`
	URL      string `json:"url"`
	Title    string `json:"title"`
}

type event struct {
	Method    string          `json:"method"`
	Params    json.RawMessage `json:"params"`
	SessionID *string         `json:"session_id"`
}

type Daemon struct {
	name string
	logf func(string)
	cdp  *cdp.Client

	mu          sync.Mutex
	session     string
	targetID    string
	events      []event
	dialogs     map[string]json.RawMessage      // session -> its open native dialog
	dialogWatch map[chan json.RawMessage]string // calls waiting on a session
	shutting    bool
	attachMu    sync.Mutex
	stopOnce    sync.Once
	stop        chan struct{}
	ready       chan struct{} // closed once Serve listens (or has failed to)
	readyOnce   sync.Once
}

func New(name string, logf func(string)) *Daemon {
	return &Daemon{name: name, logf: logf, dialogs: map[string]json.RawMessage{}, dialogWatch: map[chan json.RawMessage]string{}, stop: make(chan struct{}), ready: make(chan struct{})}
}

// Ready is closed once Serve accepts connections, or has failed to: a caller
// that sends requests to its own daemon waits for it first.
func (d *Daemon) Ready() <-chan struct{} { return d.ready }

// Stop ends Serve.
func (d *Daemon) Stop() { d.stopOnce.Do(func() { close(d.stop) }) }

func (d *Daemon) send(ctx context.Context, method string, params any, sid string) (json.RawMessage, error) {
	return d.cdp.Send(ctx, method, params, sid)
}

func (d *Daemon) targets(ctx context.Context) ([]Target, error) {
	raw, err := d.send(ctx, "Target.getTargets", nil, "")
	if err != nil {
		return nil, err
	}
	var r struct {
		TargetInfos []Target `json:"targetInfos"`
	}
	return r.TargetInfos, json.Unmarshal(raw, &r)
}

// attachFirstPage attaches the page and makes it the daemon's session.
func (d *Daemon) attachFirstPage(ctx context.Context) error {
	d.attachMu.Lock()
	defer d.attachMu.Unlock()
	targets, err := d.targets(ctx)
	if err != nil {
		return err
	}
	var page *Target
	for i := range targets {
		if targets[i].Type == "page" && !tabs.Internal(targets[i].URL) || targets[i].Type == "page" && targets[i].URL == "about:blank" {
			page = &targets[i]
			break
		}
	}
	if page == nil {
		return errors.New("the browser page is not available")
	}
	raw, err := d.send(ctx, "Target.attachToTarget", map[string]any{"targetId": page.TargetID, "flatten": true}, "")
	if err != nil {
		return err
	}
	var r struct {
		SessionID string `json:"sessionId"`
	}
	if err := json.Unmarshal(raw, &r); err != nil {
		return err
	}
	d.mu.Lock()
	d.session, d.targetID = r.SessionID, page.TargetID
	d.mu.Unlock()
	d.enableDefaultDomains(ctx, r.SessionID)
	return nil
}

// enableDefaultDomains enables Page/DOM/Runtime/Network in parallel.
func (d *Daemon) enableDefaultDomains(ctx context.Context, sid string) {
	var wg sync.WaitGroup
	for _, dom := range []string{"Page", "DOM", "Runtime", "Network"} {
		wg.Add(1)
		go func(dom string) {
			defer wg.Done()
			c, cancel := context.WithTimeout(ctx, 4*time.Second)
			defer cancel()
			if _, err := d.send(c, dom+".enable", nil, sid); err != nil {
				d.logf(fmt.Sprintf("enable %s: %v", dom, err))
			}
		}(dom)
	}
	wg.Wait()
}

func (d *Daemon) recordEvent(method string, params json.RawMessage, sid string) {
	var sp *string
	if sid != "" {
		sp = &sid
	}
	if len(params) == 0 {
		params = json.RawMessage("{}")
	}
	d.mu.Lock()
	defer d.mu.Unlock()
	d.events = append(d.events, event{Method: method, Params: params, SessionID: sp})
	if len(d.events) > bufSize {
		d.events = d.events[len(d.events)-bufSize:]
	}
	switch method {
	case "Page.javascriptDialogOpening":
		d.dialogs[sid] = params
		for ch, watched := range d.dialogWatch {
			if watched == sid {
				select {
				case ch <- params:
				default:
				}
			}
		}
	case "Page.javascriptDialogClosed":
		delete(d.dialogs, sid)
	case "Target.detachedFromTarget":
		var v struct {
			SessionID string `json:"sessionId"`
		}
		if json.Unmarshal(params, &v) == nil {
			delete(d.dialogs, v.SessionID)
		}
	}
}

// Start connects to the loopback DevTools address and attaches the page.
func (d *Daemon) Start(ctx context.Context) error {
	wsURL, err := browser.WSURL()
	if err != nil {
		return err
	}
	c, err := cdp.Dial(ctx, wsURL, 10*time.Second, d.recordEvent)
	if err != nil {
		return fmt.Errorf("the browser connection failed: %w", err)
	}
	d.cdp = c
	return d.attachFirstPage(ctx)
}

func (d *Daemon) targetInfo(ctx context.Context, tid string) (*Target, error) {
	raw, err := d.send(ctx, "Target.getTargetInfo", map[string]any{"targetId": tid}, "")
	if err != nil {
		return nil, err
	}
	var r struct {
		TargetInfo Target `json:"targetInfo"`
	}
	return &r.TargetInfo, json.Unmarshal(raw, &r)
}

// Handle answers one request.
func (d *Daemon) Handle(ctx context.Context, req map[string]any, token string) any {
	if token != "" && req["token"] != token {
		return map[string]any{"error": "unauthorized"}
	}
	meta, _ := req["meta"].(string)
	switch meta {
	case "ping":
		return map[string]any{"pong": true, "pid": os.Getpid()}
	case "drain_events":
		only, _ := req["session_id"].(string)
		prefix, _ := req["method_prefix"].(string)
		d.mu.Lock()
		var out, kept []event
		for _, e := range d.events {
			if (only == "" || e.SessionID != nil && *e.SessionID == only) && strings.HasPrefix(e.Method, prefix) {
				out = append(out, e)
			} else {
				kept = append(kept, e)
			}
		}
		d.events = kept
		d.mu.Unlock()
		if out == nil {
			out = []event{}
		}
		return map[string]any{"events": out}
	case "session":
		d.mu.Lock()
		defer d.mu.Unlock()
		return map[string]any{"session_id": nullable(d.session)}
	case "pending_dialog":
		sid, _ := req["session_id"].(string)
		d.mu.Lock()
		defer d.mu.Unlock()
		if sid == "" {
			sid = d.session
		}
		if p := d.dialogs[sid]; p != nil {
			return map[string]any{"dialog": p}
		}
		return map[string]any{"dialog": nil}
	case "shutdown":
		d.Stop()
		return map[string]any{"ok": true}
	case "":
		return d.relay(ctx, req)
	}
	return map[string]any{"error": "unknown request"}
}

func nullable(s string) any {
	if s == "" {
		return nil
	}
	return s
}

func (d *Daemon) relay(ctx context.Context, req map[string]any) map[string]any {
	method, _ := req["method"].(string)
	if method == "" {
		return map[string]any{"error": "request needs a method"}
	}
	params := req["params"]
	if params == nil {
		params = map[string]any{}
	}
	explicit, _ := req["session_id"].(string)
	d.mu.Lock()
	cur := d.session
	d.mu.Unlock()
	// Browser-level Target.* calls carry no session.
	sid := ""
	if !strings.HasPrefix(method, "Target.") {
		sid = explicit
		if sid == "" {
			sid = cur
		}
	}
	res, dialog, err := d.sendWatchingDialog(ctx, method, params, sid)
	if dialog != nil {
		return dialog
	}
	if err == nil {
		return map[string]any{"result": res}
	}
	msg := err.Error()
	if !strings.Contains(msg, sessionNotFound) || sid == "" || explicit != "" || sid != cur {
		return map[string]any{"error": msg}
	}
	// The page's session went away: attach once more and retry.
	if aerr := d.attachFirstPage(ctx); aerr != nil {
		return map[string]any{"error": aerr.Error()}
	}
	d.mu.Lock()
	repl := d.session
	d.mu.Unlock()
	res, rerr := d.send(ctx, method, params, repl)
	if rerr != nil {
		return map[string]any{"error": rerr.Error()}
	}
	return map[string]any{"result": res}
}

// dialogError reports a native dialog that blocks a call on its page.
func dialogError(params json.RawMessage) map[string]any {
	var p struct {
		Type    string `json:"type"`
		Message string `json:"message"`
	}
	_ = json.Unmarshal(params, &p)
	return map[string]any{"error": fmt.Sprintf("dialog_open: the page opened a JavaScript %s dialog (%q) and is frozen until it is answered", p.Type, p.Message), "dialog": params}
}

func (d *Daemon) watchDialog(sid string) (chan json.RawMessage, func()) {
	ch := make(chan json.RawMessage, 1)
	d.mu.Lock()
	d.dialogWatch[ch] = sid
	d.mu.Unlock()
	return ch, func() {
		d.mu.Lock()
		delete(d.dialogWatch, ch)
		d.mu.Unlock()
	}
}

// sendWatchingDialog sends a page call, returning early with a report when a
// native dialog opens on (or already blocks) its page.
func (d *Daemon) sendWatchingDialog(ctx context.Context, method string, params any, sid string) (json.RawMessage, map[string]any, error) {
	if sid == "" || method == "Page.handleJavaScriptDialog" {
		res, err := d.send(ctx, method, params, sid)
		return res, nil, err
	}
	dialog, stop := d.watchDialog(sid)
	defer stop()
	d.mu.Lock()
	open := d.dialogs[sid]
	d.mu.Unlock()
	if open != nil {
		return nil, dialogError(open), nil
	}
	cctx, cancel := context.WithCancel(ctx)
	defer cancel()
	type result struct {
		res json.RawMessage
		err error
	}
	done := make(chan result, 1)
	go func() {
		res, err := d.send(cctx, method, params, sid)
		done <- result{res, err}
	}()
	select {
	case r := <-done:
		return r.res, nil, r.err
	case p := <-dialog:
		return nil, dialogError(p), nil
	}
}

// Serve accepts requests on the private socket until Stop, the browser
// connection closes, or ctx ends.
func (d *Daemon) Serve(ctx context.Context) error {
	l, token, err := ipc.Listen(ctx, d.name)
	d.readyOnce.Do(func() { close(d.ready) })
	if err != nil {
		return err
	}
	reqCtx, cancelReqs := context.WithCancel(ctx)
	defer cancelReqs()
	go func() {
		select {
		case <-d.stop:
		case <-ctx.Done():
		case <-d.cdp.Done():
			d.logf("the browser connection closed")
		}
		_ = l.Close()
	}()
	var conns sync.WaitGroup
	for {
		conn, err := l.Accept()
		if err != nil {
			break
		}
		conns.Add(1)
		go func() {
			defer conns.Done()
			d.serveConn(reqCtx, conn, token)
		}()
	}
	cancelReqs()
	conns.Wait()
	_ = d.cdp.Close()
	ipc.CleanupEndpoint(d.name)
	return nil
}

// Done closes when the browser connection is gone.
func (d *Daemon) Done() <-chan struct{} { return d.cdp.Done() }

func (d *Daemon) serveConn(ctx context.Context, conn net.Conn, token string) {
	defer func() { _ = conn.Close() }()
	line, _ := bufio.NewReaderSize(conn, 1<<16).ReadBytes('\n')
	if len(line) == 0 {
		return
	}
	var resp any
	var req map[string]any
	dec := json.NewDecoder(bytes.NewReader(line))
	dec.UseNumber()
	if jerr := dec.Decode(&req); jerr != nil {
		resp = map[string]any{"error": jerr.Error()}
	} else {
		cctx, cancel := context.WithCancel(ctx)
		defer cancel()
		go func() { _, _ = conn.Read(make([]byte, 1)); cancel() }()
		resp = d.Handle(cctx, req, token)
	}
	b, merr := json.Marshal(resp)
	if merr != nil {
		b, _ = json.Marshal(map[string]string{"error": merr.Error()})
	}
	_, _ = conn.Write(append(b, '\n'))
}
