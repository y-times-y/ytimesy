# Notice

The macOS helper in this folder is derived from the computer-use half of the
open-source project at https://github.com/browser-use/ui-harness
(directory `desktop/macos`), taken at commit
`b0e2ba7c0372904e563dde9f326f653304cda100`, under its MIT license (see
`LICENSE` in this folder).

What was changed from that source (details in `docs/computer-use-review.md`):

- renamed (app, bundle id, MCP server name, error domain) and a new build script;
- `press_key` refuses the system-wide key mode;
- typing into a password field is refused instead of being typed at the keyboard level;
- the Go module path and `go` directive.

Nothing else was added. The helper has no network code and no telemetry.
