// Package mcp is a small MCP server over stdio (newline-delimited JSON-RPC):
// initialize, ping, tools/list and tools/call. It has no network code.
package mcp

import (
	"bufio"
	"context"
	"encoding/json"
	"io"
	"sync"
)

// Content is one piece of a tool answer: text, or a base64 image.
type Content struct {
	Type     string `json:"type"`
	Text     string `json:"text,omitempty"`
	Data     string `json:"data,omitempty"`
	MimeType string `json:"mimeType,omitempty"`
}

// Result is a tool answer.
type Result struct {
	Content []Content `json:"content"`
	IsError bool      `json:"isError,omitempty"`
}

// Tool is one tool: its schema and its handler.
type Tool struct {
	Name        string
	Description string
	Schema      map[string]any // JSON Schema of the arguments
	Handler     func(ctx context.Context, args json.RawMessage) Result
}

// Text and Error make plain answers.
func Text(s string) Result { return Result{Content: []Content{{Type: "text", Text: s}}} }
func Error(s string) Result {
	return Result{Content: []Content{{Type: "text", Text: s}}, IsError: true}
}

type request struct {
	JSONRPC string          `json:"jsonrpc"`
	ID      json.RawMessage `json:"id,omitempty"`
	Method  string          `json:"method"`
	Params  json.RawMessage `json:"params,omitempty"`
}

type rpcError struct {
	Code    int    `json:"code"`
	Message string `json:"message"`
}

// Serve reads requests from r and writes answers to w until r ends or ctx is
// done. Tool calls run one at a time (they drive one page).
func Serve(ctx context.Context, r io.Reader, w io.Writer, name, version, instructions string, tools []Tool) error {
	byName := map[string]Tool{}
	for _, t := range tools {
		byName[t.Name] = t
	}
	var wmu sync.Mutex
	write := func(v any) {
		b, err := json.Marshal(v)
		if err != nil {
			return
		}
		wmu.Lock()
		defer wmu.Unlock()
		_, _ = w.Write(append(b, '\n'))
	}
	reply := func(id json.RawMessage, result any) {
		write(map[string]any{"jsonrpc": "2.0", "id": id, "result": result})
	}
	fail := func(id json.RawMessage, code int, msg string) {
		write(map[string]any{"jsonrpc": "2.0", "id": id, "error": rpcError{code, msg}})
	}
	var callMu sync.Mutex
	sc := bufio.NewScanner(r)
	sc.Buffer(make([]byte, 1<<20), 16<<20)
	var wg sync.WaitGroup
	defer wg.Wait()
	for sc.Scan() {
		if ctx.Err() != nil {
			return ctx.Err()
		}
		line := sc.Bytes()
		if len(line) == 0 {
			continue
		}
		var req request
		if err := json.Unmarshal(line, &req); err != nil {
			fail(nil, -32700, "parse error")
			continue
		}
		isNote := len(req.ID) == 0
		switch req.Method {
		case "initialize":
			var p struct {
				ProtocolVersion string `json:"protocolVersion"`
			}
			_ = json.Unmarshal(req.Params, &p)
			if p.ProtocolVersion == "" {
				p.ProtocolVersion = "2025-03-26"
			}
			reply(req.ID, map[string]any{
				"protocolVersion": p.ProtocolVersion,
				"capabilities":    map[string]any{"tools": map[string]any{}},
				"serverInfo":      map[string]any{"name": name, "version": version},
				"instructions":    instructions,
			})
		case "ping":
			reply(req.ID, map[string]any{})
		case "tools/list":
			list := make([]map[string]any, 0, len(tools))
			for _, t := range tools {
				list = append(list, map[string]any{"name": t.Name, "description": t.Description, "inputSchema": t.Schema})
			}
			reply(req.ID, map[string]any{"tools": list})
		case "tools/call":
			var p struct {
				Name      string          `json:"name"`
				Arguments json.RawMessage `json:"arguments"`
			}
			if err := json.Unmarshal(req.Params, &p); err != nil {
				fail(req.ID, -32602, "bad params")
				continue
			}
			t, ok := byName[p.Name]
			if !ok {
				fail(req.ID, -32602, "unknown tool")
				continue
			}
			wg.Add(1)
			go func() {
				defer wg.Done()
				callMu.Lock()
				defer callMu.Unlock()
				reply(req.ID, t.Handler(ctx, p.Arguments))
			}()
		default:
			if !isNote {
				fail(req.ID, -32601, "method not found")
			}
		}
	}
	return sc.Err()
}
