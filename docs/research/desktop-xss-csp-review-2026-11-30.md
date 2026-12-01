# Desktop XSS and CSP review, 2026-11-30

Follows finding M2 of `desktop-security-review-2026-11-30.md`: script in the ytimesy origin reaches the user's computer through `window.ytimesyDesktop`. Method: grep every DOM sink, read each, run hostile input through the real renderer in vitest, probe CSP behaviour in Chromium (agent-browser against a local probe page). Not run: a packaged app, the live edge, the production build.

Verdict: no exploitable script injection found. Model/tool/repo text reaches the DOM through React text nodes, a sanitised markdown pipeline, or a sandboxed opaque-origin frame. One latent bridge exposure (X1), one third-party link gap (fixed), and the page has no script CSP (explained below).

## 1. Sink inventory

| Sink | Input | Sanitiser / containment | Exploitable |
|---|---|---|---|
| `dangerouslySetInnerHTML` `__root.tsx` (FIRST_PAINT, DESKTOP_MARK, DIAGNOSTIC_BOOT, SPECULATION_RULES), `project-sidebar.tsx`, `virtual-transcript.tsx`, `task-input.tsx` | Constants in the repo | none needed | No |
| `blog-pages.tsx` PostHtml | `src/content/blog` constants | none needed | No |
| `model-provider-logo.tsx` | bundled icon JSON | none needed | No |
| `landing-page.tsx` | `PREVIEW[...]` generated at build from demo data | none needed | No |
| `settled-markdown.tsx` `dangerouslySetInnerHTML` + `innerHTML` read | Server render of a reply, read back from the DOM | already passed Streamdown + rehype-sanitize; element found by `data-md-key` with `CSS.escape`; model HTML cannot carry `data-md-*` (sanitiser) | No (tests below) |
| Agent markdown (`agent-markdown-renderer.tsx`, Streamdown 2.6.0) used for chat replies, file preview, MCP text, GitHub comments | Model, repo, GitHub, MCP | `skipHtml`, `defaultRehypePlugins.raw` then `sanitize` (only the reference schemes `thread:`, `pr:`, issue, number added), `urlTransform`, link component allows only `https?:`, `mailto:`, `#`, `rel="noopener noreferrer" target=_blank`; images become links or text, never `<img>` from model URL; code blocks via shiki tokens (React text) | No |
| File preview (`file-preview.tsx`) markdown images | Repo files | `markdownImageSource`: `http(s)` or workspace-relative only; workspace image data URLs must match `data:image/(png\|jpeg\|gif\|webp\|x-icon\|avif);base64,[A-Za-z0-9+/=]+` (server, `workspace-explorer.ts`); SVG shown as `<img src=data:image/svg+xml>` (scripts never run in `<img>`) | No. Privacy only: a repo README can load an external `https` image (no referrer sent) |
| MCP tool results (`mcp-call-view.ts`) | MCP server | image/audio only for allow-listed MIME with base64-only data; links only `https?://`; text via React or the markdown above | No |
| `tool-value.tsx` link | tool JSON string | `^https?://` and length < 2048 | No |
| Canvas / artifact HTML (`canvas-frame.tsx`, `domain/canvas.ts`) | Model HTML | `<iframe sandbox="allow-scripts" srcDoc>`: opaque origin, no `allow-same-origin`, CSP meta first (`default-src 'none'`, `connect-src 'none'`, `form-action 'none'`, `base-uri 'none'`, `frame-src 'none'`, remote images/fonts/scripts blocked). Parent listens only for messages whose `source` is that frame's `contentWindow` and requires user activation (`canvasMessageFromFrame`); messages become annotation text, never bridge calls. "Open in new tab": scriptless blob page holding the same sandboxed frame, title attribute-escaped | No |
| `window.open` (`y-overview`, `workspace-home`, `canvas-inspector`, `score-cost-chart`, `open-email-button`, local-devices) | GitHub URLs we build, fixed URLs, blob we create | `noopener,noreferrer` everywhere except `preview-inspector` (`about:blank` then `tab.opener = null` then URL from our server) | No |
| `href` from data (about 60 sites) | Mostly GitHub `html_url`, our own paths, verification URLs from our server | GitHub `html_url` is GitHub-controlled. Exception: commit status `target_url` is set by any CI service | Low, fixed (F2) |
| `<iframe>` | Only the canvas frame | see canvas | No |
| `eval`, `new Function`, `document.write`, `insertAdjacentHTML`, `<object>`, `<embed>` | none in `src/` (only matches are `WeakMap<object>` and a prompt string) | | No |
| Mermaid, KaTeX | Not present as dependencies of the renderer (Streamdown's mermaid path only draws when the fence is `mermaid`; settled adoption is skipped for it) | Streamdown's own mermaid config | Not tested, see residual R3 |
| Chat titles, branch names, folder and computer names, project/memory text, error text, subagent reports | many | rendered as React text children | No |
| Evidence media (`pr-evidence-media.ts`) | agent screenshots/videos | served with `content-security-policy: default-src 'none'; sandbox` | No |
| Previews | user's dev server on `ytimesy-pv-*` host (EC2 preview domain, or Freestyle) | opened in a new tab or the browser, not an iframe; host-only session cookie (no `crossSubDomain` set in `auth.ts`), own host so the app origin is not shared | No |

## 2. Exploit attempts (tests)

`src/features/sessions/markdown-xss.test.tsx`: 57 cases through the real `AgentMarkdown`, settled and streaming. Inputs: `<img onerror>`, `<script>`, `javascript:` (plain, mixed case, entity-encoded), `data:text/html` link, `javascript:`/`data:image/svg+xml` image, inline `<svg>` with script or onload, `<iframe srcdoc>`, `<object>`/`<embed>`, `<form formaction>`, `<base>`, `<meta refresh>`, `<style @import>`, `<details ontoggle>`, MathML `xlink:href`, fenced html, `</script>` in code, event-marker and status-marker lines with HTML, table cells, malformed `thread:`/`pr:` references with attribute breakout, `__proto__`/`constructor` words, and a 500 KB plus 5000-tag input. Assertion: no `<script`, no event attribute, no script-scheme URL, no iframe/object/embed/form/base/meta/link/style/svg/math in the output except the app's own aria-hidden icons. Result: all pass (nothing to fix). Also: model links keep `rel="noopener noreferrer"`; a model image never becomes an `<img>`.

Existing coverage I relied on: `domain/canvas.test.ts` (policy first, sandbox, escaping), `mcp-call-view.test.ts`, `markdown-image.test.ts`, `pr-evidence-media.test.ts`.

`src/domain/web-url.test.ts`: `javascript:`, mixed case, newline-split, `data:`, `vbscript:`, `blob:`, `file:`, protocol-relative, empty, over-long all return null.

## 3. CSP

Today (`src/server/web/security-headers.ts`, applied by `server.ts`): `frame-ancestors 'self'` only, plus HSTS, nosniff, `X-Frame-Options`, Referrer-Policy, Permissions-Policy. Canvas, evidence and desktop sign-in pages carry their own stricter policies. No script policy.

Shipped now (all clients): `frame-ancestors 'self'; object-src 'none'; base-uri 'none'`. Desktop only (User-Agent contains `ytimesy-desktop/`): plus `form-action 'self'`. A route's own policy still wins. Probed in Chromium: a canvas `srcdoc` frame under these (and under `frame-src 'none'`) still runs its inline script and posts to the parent, so the canvas keeps working. No `<object>`, `<embed>` or `<base>` exists in `src/`.

Not shipped, with reasons:
- `script-src` without `unsafe-inline`: TanStack Start's hydration data and our four head scripts are inline, so it needs a per-request nonce. Probed: a page with `script-src 'nonce-…'` makes its `srcdoc` canvas frame's inline scripts stop running (a srcdoc frame inherits the embedder's policy). So the nonce policy has to wait until the canvas document is served as its own response (an app route with its own CSP, framed with `sandbox`), or from a blob frame with its own policy checked in Chromium. Then: `script-src 'self' 'nonce-N' 'wasm-unsafe-eval'` (shiki's oniguruma wasm; confirm), `script-src-attr 'none'`, and the nonce to TanStack through `router.options.ssr.nonce` and to our four scripts. `script-src-attr 'none'` alone has the same canvas problem (inherited; mockups use `onclick`).
- `frame-src`: the only frames are `about:srcdoc` canvases, which `frame-src` does not govern, so `frame-src 'none'` would work (probed) but adds little; preview origins are opened as tabs, not framed. Left out to avoid breaking a future preview-in-iframe.
- `form-action 'self'` for browsers: the sign-in flows use fetch, but I could not drive the live auth forms, so only the desktop app gets it.
- `img-src`/`connect-src`: the app loads user and GitHub avatars and external README images, and `connect-src` needs the analytics proxy, sockets and Freestyle hosts; a wrong list breaks the product. A Report-Only policy with a reporting endpoint is the safe way to learn the list; there is no endpoint yet.

## 4. The bridge from page script

Anything running in the app origin can call (preload.ts, host.ts, main.ts): `listLocalSessions` (titles, folders of local agent sessions); `planHandoff`/`runHandoff` (uploads a local session and may push untracked files to a new GitHub repository, for a `code` the page supplies); `cancelHandoff`; `signIn` (opens the sign-in flow); `local.pair`/`unpair` (pairs this computer to the identity the page supplies); `local.setModelKey` (stores keys); `local.useLogin` (adopts the Codex/Claude login on disk into the app's store, state only returned); `local.codexSignIn/Out`; `local.addFolder` (native dialog, needs the user); `local.removeFolder`; `local.pushApproved` (git push with the user's credentials of a commit in a picked folder: the page supplies repo, branch, old and new ids); `local.pushChatBranch`; `focusWindow`; `onAppEvent`/`onStatus`/`onHandoffProgress` (read). Bounded only by the main process's per-call origin check, so a script in the origin reaches all of them (finding M1 of the first review, still open: native confirmation for push, hand-off and pairing).

Page-side check: every call site is a user-click handler or a server-driven effect, none driven by model, tool or repo content.
- `pushApproved`: `session-launcher.tsx pushLocally`, from the push card's Push button; the arguments come from `claimLocalPush` on the server, not from the card's text.
- `pushChatBranch`: Move-to-cloud button. `listLocalSessions`/`planHandoff`/`runHandoff`: only inside `DesktopHandoff`, opened by a click on the Continue card. `signIn`: welcome buttons. `pair`, `setModelKey`, `addFolder`, `unpair`: Settings buttons.
- Implicit calls: `local.pair(renew)` after a server `renew` and `local.unpair` for a stale pairing (`use-computers.ts`), both driven by our own server's answers, not by content. A compromised edge could therefore also pair or unpair; that is the same trust as M4 of the first review.
- No markdown link scheme, chip or button built from content calls the bridge: reference chips go to in-app navigation; file mentions call `onOpenFile` (opens a file pane); `thread:`/`pr:` links are chips.

## 5. Navigation and bridge exposure

The preload exposes the bridge only when `window.location.origin === appOrigin` (exact string compare), and runs only in top-level pages (`nodeIntegrationInSubFrames` is not set, pinned by `window-security-lint.test.ts`), so an iframe of any origin gets nothing regardless of its origin. `src/domain/desktop-bridge-exposure.test.ts` runs the real preload with mocked Electron against: the app (gets it), a preview host, an EC2 preview host name, `evil.example`, `ytimesy.com.evil.example`, `http://ytimesy.com`, another port, `accounts.google.com`, and `"null"` (data: pages, sandboxed frames, file: pages): none get it.

**X1 (Low, latent, not fixed here: `packages/desktop/src` is another engineer's).** `new URL("blob:https://ytimesy.com/<id>").origin` is `https://ytimesy.com`, in Node and Chromium. `classifyNavigation` therefore returns `"app"` for a blob URL of the app and the window opens it, and the preload, which compares only the origin string, exposes the bridge to that blob page. Today the only blob top-level page is the canvas "Open in new tab" page, which has no script and holds the canvas in a sandboxed frame, so nothing exploits it, and a blob can only be minted by script already in the origin. Fix: in `classifyNavigation` return `"block"` for `blob:` (check `url.protocol` before the origin compare), and in the preload also require `window.location.protocol` to be `https:` (or `http:` for loopback). Two `it.fails` tests in `desktop-bridge-exposure.test.ts` pin the current behaviour; after the fix they fail and should be turned into plain tests. The canvas new-tab feature then needs a different route (an app page that renders the canvas) in the desktop app.

## 6. Fixes

| Id | What | Files |
|---|---|---|
| F1 | CSP: `object-src 'none'`, `base-uri 'none'` for all clients, `form-action 'self'` for the desktop app; tests | `src/server/web/security-headers.ts` and `.test.ts` |
| F2 | Commit status `target_url` (set by any CI service) went to `<a href>` unfiltered; now `webUrlOrNull` (http(s) only) | `src/domain/web-url.ts` (+test), `src/server/adapters/github.ts` |
| T1 | Hostile-markdown and bridge-exposure tests | `src/features/sessions/markdown-xss.test.tsx`, `src/domain/desktop-bridge-exposure.test.ts` |

Not edited, to report: X1 in `packages/desktop/src/navigation.ts` and `preload.ts`.

## 7. Residual risks

- R1 No script CSP. A DOM XSS would run. The renderer pipeline is the main defence; the nonce rollout needs the canvas to be served separately first (section 3).
- R2 The bridge has no native confirmation (M1): any XSS reaches push, hand-off and pairing.
- R3 Mermaid/KaTeX rendering inside Streamdown was not exercised with hostile diagram text (settled adoption already skips mermaid replies). Test a diagram with `click` callbacks and HTML labels before relying on it (mermaid's default `securityLevel` is strict, but the app's config was not read in full).
- R4 `href`s built from GitHub `html_url` and our own server's verification URLs are trusted; if GitHub's API or our server returned a `javascript:` URL they would run. Route them through `webUrlOrNull` when touching those components (`github-ui.tsx Time`, `agent-reference-chips.tsx`, `issues-inspector.tsx`, `pull-request-collaboration.tsx`, `evidence-view.tsx`).
- R5 External images in README previews are fetched from the user's machine (no referrer): a tracking pixel in a repo shows the user's IP. Consider routing through an image proxy or asking first.
- R6 `local-devices` and `onboarding` UI (being rebuilt by another engineer) call the bridge from Settings buttons; keep every bridge call behind a click or a server answer.
