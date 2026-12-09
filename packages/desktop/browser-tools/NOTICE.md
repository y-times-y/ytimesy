# Notice

The browser helper in this folder is derived from the browser half of the
open-source project at https://github.com/browser-use/ui-harness (directory
`go`), taken at commit `52ecaa20db8b87310342b0357f1c79fde1b79677`, under its
MIT license (see `LICENSE` in this folder; "Copyright (c) 2026 Browser Use").

What was kept: the DevTools protocol client, the page helpers (click, type,
fill, key presses, scroll, screenshot, script evaluation, waits), and the
daemon logic that holds one page's connection and relays its events.

What was removed (details in `docs/browser-tools-review.md`):

- telemetry, and the detached process that sent it;
- sign-in, cloud and remote browsers, profile listing and cookie sync, the
  hosted-service client and its HTTP calls;
- the plain HTTP fetch tool, and every other network client;
- the recorder and video renderer;
- the computer-use part and the screen lease, account acknowledgement and
  native approval flows;
- tab tools (list, open, switch, name, close), daemon lifecycle tools, file
  upload, the script runner and its JavaScript engine, the command line;
- searching local browser profiles and ports for a browser to connect to;
- the multi-worker bookkeeping (tab ownership, claims, per-agent tabs).

What was changed:

- renamed (module, binary, server name, tool descriptions);
- the browser address is only the loopback WebSocket the app hands over
  (`BU_CDP_WS`); any other address is refused;
- the connection holder runs inside the helper process, so ending the helper
  ends the connection (no detached process);
- the MCP server is a small in-tree implementation (no network transports);
- typing into a password field is refused;
- limits on text, script size, result size and wait time.

Nothing else was added. The helper has no network code except the loopback
WebSocket to the app, and no telemetry.
