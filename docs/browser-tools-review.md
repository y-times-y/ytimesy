# Browser tools: the helper review and the safety design

Local chats drive the built-in browser through a small helper program, started
per turn. This is what it is, what was taken out of it, how the network surface
was checked, and what the app around it enforces.

## What the helper is

`packages/desktop/browser-tools/` is the browser half of an MIT-licensed
open-source project (commit `52ecaa20db8b87310342b0357f1c79fde1b79677`; see
`NOTICE.md` and `LICENSE` there; this is the only place the project is named).
It is renamed "ytimesy Browser Tools" (binary `ytimesy-browser-tools`), a
separate Go module built with `CGO_ENABLED=0` by `browser-tools/build.sh`
(universal with `lipo`, ad-hoc signed, or hardened runtime when
`CODE_SIGN_IDENTITY` is set). It speaks MCP on standard input and output and
drives one page over one loopback DevTools WebSocket. macOS builds carry it
(`electron-builder.yml`, `mac.extraResources`); the code is portable but Windows
and Linux are not built.

## What was kept, removed and changed

Kept: the DevTools protocol client, the page helpers (click, type, fill, key
presses, scroll, screenshot, script evaluation, waits), and the logic that
holds a page's connection, keeps its events and recovers a stale session.

Removed, not hidden: telemetry and its detached sender process; sign-in, cloud
and remote browsers, profile listing and cookie sync, the hosted-service
client; the plain HTTP fetch tool; the recorder and video renderer; the
computer-use part, the screen lease and the account acknowledgement and native
approval flows; tab tools, daemon lifecycle tools, file upload; the JavaScript
engine and script runner (each tool is one helper call, so none is needed); the
command line; the search of local browser profiles and ports for a browser; the
multi-worker bookkeeping (tab ownership, claims, per-agent tabs).

Changed: the browser address is only the loopback WebSocket the app hands over
(`BU_CDP_WS`), checked again in the helper (`ws://` on 127.0.0.1, ::1 or
localhost); the connection holder runs inside the helper process, so there is
no detached daemon that could outlive a turn; the MCP server is about 150 lines
of our own, with no network transport; typing into a password field is refused;
text, script, result and wait limits are enforced.

Size: 6.6 MB for one architecture, 13.8 MB universal, as built here.

## The network surface check

The module depends on a WebSocket library and an image-scaling library only
(`go.mod`; `browser-tools-sources.test.ts` pins it).

1. Source: no file imports `net/http` except the vendored DevTools client
   (`internal/cdp/cdp.go`, which uses it for the WebSocket handshake and header
   type); no `http.Get`, `http.Client`, `NewRequest`, `net.Dial`, `os/exec`; no
   analytics, cloud or account endpoint names; no profile folders or default
   debugging ports. The lint test fails on any of these.
2. Binary: `strings` finds no analytics or cloud host names, and the only URL
   text in it is the Go runtime's own.
3. Run, sampled: `scripts/browser-tools-proof/proof.mjs` runs the real helper
   against the real bridge in a hidden throwaway Electron app and samples
   `lsof -i` on the helper every 100 ms for the whole run. The only socket seen
   was `127.0.0.1:<port> -> 127.0.0.1:<bridge port>`.
4. Run, enforced: the same proof with `SANDBOX_LOOPBACK_ONLY=1` runs the helper
   under a `sandbox-exec` profile that denies every connection except to
   localhost; every tool still passes.

## The allow-list

Fourteen helper tools, and nothing else is reachable: `browser_page_info`,
`browser_goto` (used by `browser_open`, not offered), `browser_click`,
`browser_type`, `browser_fill`, `browser_press`, `browser_dispatch_key`,
`browser_scroll`, `browser_screenshot`, `browser_js`, `browser_wait`,
`browser_wait_for_load`, `browser_wait_for_element`,
`browser_wait_for_network_idle`. A raw DevTools call tool is not offered (script
in the page covers it). The app filters again: `service.ts` forwards only the
page tools it lists, by name. The model sees the names in
`local-browser-tools.ts`, the cloud's `browser_open`, `browser_screenshot` and
`browser_inspect` among them.

## The bridge's security rules (`browser/cdp-bridge.ts`)

- `127.0.0.1` only; the path holds a random 32-byte token; the `Host` header
  must be that exact address (no DNS rebinding); any `Origin` header is refused
  (a web page cannot connect); one connection at a time.
- Made for one chat's turn, over that page's debugger only; closed with the
  turn. It cannot reach the app's window.
- Every address a client asks to open goes through the same address policy as
  the agent's own open and the address bar (`service.checkAddress`: schemes,
  blocked networks, private hosts asked once). Calls that would get around it or
  read more than the page are refused: cookies, request interception, header and
  network conditions, downloads, file choosers and uploads, drag, user agent,
  geolocation, content security policy bypass, closing the page.
- `browser-security-lint.test.ts` pins that the bridge listens on loopback only
  behind a token, is started only from the controller, and that the helper
  process is started in one place with a fixed argument and an environment of
  exactly the bridge address and a private folder.

## Safety design in the app (not in the helper)

- Calls only while the chat has a running turn; a call fails with a plain
  message while the person holds the page (*Stop*, then *Hand back*), and no
  helper is started for it. Stop ends the call in flight and the helper.
- Per turn: at most 400 calls and 200 page-changing actions; 30 s per call; the
  helper limits typed text (4,000 characters), scripts (20,000) and results.
- One helper per chat, with a private temporary folder removed at the end. The
  helper gets no secrets: its environment is the two variables above.
- Page text and script results are data for the model; the tool descriptions
  say so.

## Residual risks

- `browser_js` runs model-chosen JavaScript in a page that may be logged in.
  The page's own origin rules apply; the helper cannot reach other pages or the
  app, but the script can act as the signed-in person on that site. Mitigations:
  the person watches and can take over, the caps, and that sign-ins are done by
  the person.
- A hostile page could try to confuse the model (prompt injection through page
  text or script results). The tool descriptions and the system prompt say page
  text is data.
- The helper's ad-hoc signature is not a release signature: the Developer ID
  signing and notarization of the release build are an owner step.

## Proof runs

Hidden throwaway instances only (own ports, own profile, own database; page
screenshots over the DevTools protocol only).

- `scripts/browser-tools-proof/proof.mjs`: the helper against the real bridge,
  all 14 tools on a real page, the address policy (`file:` and metadata
  addresses refused), the removed tools absent, sampled `lsof` (only the
  loopback socket to the bridge), the same run under a loopback-only sandbox
  profile, and the helper exiting by itself 0.2 s after the bridge closes.
- `scripts/browser-tools-proof/real-turns.ts`: a real local Claude Code turn
  (this Mac's `claude` login) asked to open a throwaway page, type a name, click
  Submit and report the result text. It answered correctly in 19 s; the page
  server received the typed name; the chat showed Opened, Ran page script,
  Filled, Clicked in the browser; one helper process (child of the app, private
  folder) ran during the turn and none after it or after the app quit. A second
  real turn opened a page that holds the request open and the person pressed
  Stop in the panel: the helper ended 72 ms later, a follow-up in the same chat
  was refused with the plain take-over message (the model relayed it), and no
  helper was started for it.
- `scripts/browser-tools-proof/harness-turns.ts`: real turns on the lean harness with this Mac's
  ChatGPT-plan login (the app adopts it itself; model GPT-6 Luna chosen in the Codex provider tab of the
  picker). Form turn: answered correctly (the page server received the typed name; tools used:
  browser_open, browser_fill, browser_click, browser_js, browser_screenshot and others). Two chats at once:
  two helpers with two different private folders, each chat read its own marker, none left. Stop mid-call:
  the helper ended 137 ms later and a follow-up was refused with the plain take-over message.
- Fixed from these runs: the helper answered its first call before its own socket existed (the first call
  of a turn could fail with "no such file"); a Stop on a page still loading kept the page busy so the next
  helper could not start (the page now stops loading when the person takes control, and the MCP handshake no
  longer waits for the page).

## Final-build real turns (merged with the send fix, 22247124e)

Hidden throwaway instance (stack with hub, wake, sweep and local-only; unpackaged app; this Mac's plan logins), 16 real turns:

- Codex route (GPT-6 Luna): form, type, click and read turns all passed (22 to 24 s); two chats at once passed (two helpers, two private folders, no cross-talk); Stop mid-call passed (helper ended in 125 ms; the follow-up was refused with the plain take-over message).
- Claude Code route (Sonnet): form and read passed; two chats at once passed; Stop mid-call passed (helper ended in 149 ms). The type and click turns did every browser call correctly (the field held the text; the page server recorded the click) but the page showed the thread the app reopened at start-up (`/thread/<Y² chat>`) with "Sending..." while the computer held the chat under another id: a send/render fault outside the browser layer.
- No `ytimesy-browser-tools` process was left after any run or after quitting the app.
- A chat in a local folder is never a Y chat (Y applies to a project's chats): the Y-on rule is pinned by `y-tools.test.ts` (no browser tool for Y) and the scripted run (the builder it starts has all 15 page tools).
- `harness-turns.ts` waits for the page address to settle before a new chat, offers the folder list again until it loads, and records the page address and the computer's chat ids when a turn stalls.
