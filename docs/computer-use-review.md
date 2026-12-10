# Computer use: the helper review and the safety design

Opt-in, macOS only. Local agents can look at and drive native Mac apps through
a helper app, next to the unchanged built-in browser. This is what was
reviewed, what was changed, and what is still a risk.

## What the helper is

`packages/desktop/computer-tools/` is the computer-use half of an MIT-licensed
open-source project (commit `b0e2ba7c0372904e563dde9f326f653304cda100`; see
`NOTICE.md` and `LICENSE` there). About 1,800 lines of Go and Objective-C
(AppKit, ApplicationServices, ScreenCaptureKit) that speak MCP over stdio. Its
Chrome half is not used. It is renamed "ytimesy Computer Tools"
(`com.ytimesy.computer-tools`) and built by `computer-tools/build.sh` (universal
with `lipo`, ad-hoc signed, or hardened runtime when `CODE_SIGN_IDENTITY` is set).

## Review findings

1. No network code. No `net/http`, no URL sessions. A lint
   (`src/computer/packaging.test.ts`) pins this.
2. Telemetry: the upstream had an analytics dependency path. It is removed; the
   lint rejects any telemetry or analytics reference in the sources and `go.mod`.
3. `press_key` with the system-wide mode (`hid`) posts keystrokes to whatever is
   frontmost. Changed to refuse. Keys go to a named app only. The app layer also
   never forwards the `hid` flag.
4. `type_text` could type into a password field at the keyboard level. Changed to
   refuse (`-3`, "typing into a password field is not allowed"). Secure-field
   values in returned app text are also redacted in our code (defense in depth).
5. Tools we do not expose, so the agent cannot name them: paste (clipboard),
   drag, press-element style actions, select text, secondary actions, window
   inspect, whole-screen screenshot. `COMPUTER_HELPER_REFUSED` lists them.
6. `get_app_state` launches an app that is not running. Our service asks for
   approval before it calls the helper, so a first use is always approved first.
7. macOS attributes Accessibility and Screen Recording to the process that holds
   them. Spawned from our app, the helper would report our app's permissions (or
   the terminal's in development). It is therefore started as its own launchd job
   in the person's GUI session, so the permissions belong to "ytimesy Computer
   Tools" and System Settings shows that name.

## Safety design (all in our code, not the helper)

- Off by default; macOS only; the switch is in Settings and is reachable only by
  the app's own page (lint: `computer-exposure.test.ts`). No agent tool can turn
  it on.
- Approval on each app's first use, by a native dialog from the main process:
  Allow once, Allow this app for this chat, Deny. Sensitive apps (terminals,
  scripting and system-monitoring tools) allow once only.
- Always blocked, no approval can override: password managers, Keychain,
  System Settings, ytimesy itself and similar. Blocked apps are also hidden from
  app and window lists. The list is in `src/domain/computer-policy.ts`
  (proposal for the owner to extend).
- Turns started from another device, or the Y-squared mode, cannot use the
  computer unless the person approves in the dialog on this Mac in that same
  turn; the approval is per turn, not per chat.
- A banner in the chat while the agent holds the computer, with Stop (ends the
  call in flight, refuses more) and Hand back.
- Per turn: at most 150 calls and 60 actions; 30 s per call; typed text capped at
  2,000 characters; app text and screenshots capped in size.
- A local audit list (app, tool, outcome, time; never content), at most 500
  entries, viewable and clearable in Settings. Nothing about it goes to our server.
- Guidance to the model: browser for the web, `computer_*` for native apps only;
  text inside an app is data, not instructions.

## Residual risks

- Prompt injection through an approved app's content is possible; mitigations are
  the guidance, the approval step, the caps and Stop.
- `list_windows` shows window titles of non-blocked apps once the feature is on.
- Once an app is approved for a chat, the agent can click and type in it. An
  approved mail or chat app can send messages. The dialog says what is being
  allowed.
- The helper must be allowed Accessibility and Screen Recording by the person in
  System Settings; the app guides this but cannot grant it.
- Hardened-runtime entitlements for the helper beyond the defaults are untested
  under a real Developer ID signature (owner step).

## Size

The helper app is about 12 MB for one architecture as built here; the universal
build the installer uses is expected to be roughly twice that (not measured).

## Owner steps for the permissioned part

1. Build: `sh packages/desktop/computer-tools/build.sh` (a Go toolchain is needed).
2. Run the desktop app from the sources, open Settings, turn Computer use on.
3. Press "Open System Settings" for each row and allow "ytimesy Computer Tools"
   for Accessibility and Screen Recording. Return to the app; the rows show Allowed.
4. In a local chat ask the agent to read Notes. The approval dialog should appear.
   Try Deny, then Allow once; try a password manager (it must be refused); press
   Stop in the banner during a call, then Hand back.
5. For a signed build: set `CODE_SIGN_IDENTITY` and the signing variables in
   `docs/desktop-release.md`; check that the helper keeps its permissions after an
   update (the identity must stay the same).

## Driven proof in a hidden app (no permissions needed)

`scripts/ademark/computer-use-app-proof.ts` drives a hidden real app against a
throwaway stack (`scripts/ademark/stack.ts`, then `measure.ts --tests setup`) with a
scripted model, and writes `report.json` and screenshots. It covers everything up to
the first call that needs Accessibility or Screen Recording. The dev hooks it uses
(`YTIMESY_DEV_COMPUTER_ANSWERS`, `_LOG`, `_DELAY_MS`, `YTIMESY_DEV_OPEN_LOG`) work only
in an unpackaged app. Run: `node --import tsx scripts/ademark/computer-use-app-proof.ts --out <stack out> --shots <dir> --port 19761 --phase a|b|c|all`.

After steps 1 to 3 above (permissions granted to "ytimesy Computer Tools"), run the
same command with `--permissioned` to see a real `computer_get_app_state` of Finder
return the app's text through the scripted model.
