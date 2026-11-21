# Reaching your computer from the cloud: terminal and previews (design, for review)

Status: **proposal only.** Nothing here is built or exposed. It needs the
owner's go-ahead before any of it ships.

## What it is

A person with the desktop app paired (docs/local-execution.md) can already
run and follow local chats from ytimesy on the web or a phone: the computer
claims its chats' turns over its own outbound connection. This adds two
things, from any signed-in browser of the same account:

1. **Terminal:** a shell on the computer, in a local chat's worktree.
2. **Previews:** a dev server the agent (or the person) started on the
   computer, e.g. `localhost:3000`, opened in the browser.

## Principles

- **Off unless the person turns it on, on that computer.** Not for the
  account: each computer opts in, in its own desktop app, and the app shows
  it is on. A computer that never opted in cannot be reached, whatever the
  account or the server says.
- **No open ports.** The computer only ever dials out (as it does for chats).
  Nothing listens on its network; nothing is exposed to the internet.
- **Scoped.** A terminal opens only in a folder the person picked for local
  chats; a preview reaches only a port the person or the agent named for that
  chat, on that computer's loopback. Never the rest of the network.
- **Seen and revocable.** Every session is recorded, shown in the app while it
  is open, and can be closed from either side. Removing the computer, or
  turning the switch off, ends every session at once.

## How it works (recommended: through ytimesy's edge)

```
browser ──wss──▶ edge (relay, per session) ◀──wss── desktop app (dials out)
```

1. **Opt-in (per computer).** Settings › This computer gets "Allow terminal
   and previews from ytimesy on the web", off by default. Turning it on asks
   for the computer's own confirmation (the OS's user prompt: Touch ID /
   Windows Hello / password via the app), and the app tells the server so
   (`local_device.remote_access_since`). Turning it off (or removing the
   computer) clears it and closes sessions.
2. **Asking.** In a local chat on the web, "Open terminal" / "Open preview"
   asks the server for a session. The server checks: the user owns the chat,
   the chat runs on that computer, the computer opted in and was seen in the
   last minute. It records the session (`remote_session`: user, device, chat,
   kind, target, browser session, IP, started_at) and signs a short-lived
   session grant (a few minutes to connect, tied to that browser session).
3. **Consent on the computer, per session (optional setting, on by
   default).** The app shows "ytimesy on the web wants a terminal in
   ~/code/app" with Allow / Deny and the requesting browser's place and
   device. "Allow for this chat until I quit" is offered. A request nobody
   answers expires.
4. **The pipe.** The app, already connected to the edge for its chats, gets
   the request over that same connection and opens a second WebSocket for
   this session; the browser opens its own. The edge (a Durable Object per
   session) pairs the two and relays bytes; it stores nothing but counts.
   - Terminal: the app spawns a PTY (`node-pty`) in the chat's worktree with
     the chat's environment (its project secrets included, as for the agent).
   - Preview: the app proxies HTTP and WebSocket requests to
     `127.0.0.1:<port>` only, for the ports registered for that chat; the
     browser sees it under a per-session origin
     (`<session>.preview.ytimesy.com`, cookieless, sandboxed), never
     ytimesy.com's own.
5. **Ending.** Either side closes it; the app closes it when the switch goes
   off, the chat moves to the cloud, the computer is removed, the app quits
   or the grant's lifetime (e.g. 8 h) ends. The record gets `ended_at` and
   byte counts.

### Audit

- Server: `remote_session` rows (who, which computer, which chat, what,
  from where, how long). A list in Settings › This computer: open now
  (with "End") and the last 30 days.
- Computer: the app keeps its own log of sessions it allowed (time, kind,
  target, requesting browser) and shows a badge while one is open.
- Analytics: counts only (opened, denied, ended), never content.

### Why not Tailscale for this

Tailscale (or any VPN) would put the computer on a network other machines can
reach, need its own login and app, and give access to the whole machine
rather than one chat's folder and ports. It stays a good option for people
who already use it (they can reach their own computer that way today);
ytimesy does not need to depend on it. The edge relay reuses the device
identity and the outbound connection local chats already have.

## Threats and answers

| Threat | Answer |
|---|---|
| Stolen ytimesy web session | Opt-in on the computer, per-session consent on the computer (default on), session list with End, short grants tied to the browser session |
| Stolen device identity | The identity only lets the app claim; it cannot open a session (sessions are started by the server for a signed-in browser). Removing the computer revokes it |
| A preview used to reach the LAN | The app proxies only to 127.0.0.1 and only registered ports; no CONNECT, no other hosts |
| A preview page attacking ytimesy | Per-session, cookieless origin outside ytimesy.com; sandboxed frame |
| Terminal outside the chat's folder | The PTY starts in the worktree; it is a real shell, so it is the person's own machine: that is why it is opt-in with consent, recorded and revocable |
| The relay reading traffic | It relays bytes and keeps counts only; terminal I/O is not stored |

## What has to be decided

1. Per-session consent on the computer: required, or a default the person
   can turn off?
2. Who may open sessions: the account owner only (proposed), or later team
   members?
3. Session length and idle timeout (proposed 8 h / 30 min).
4. Preview domain and whether previews may be shared with someone else
   (proposed: no, owner only).

## Work, once approved

Server: `remote_session` table and migration, opt-in column, session grant,
audit list. Edge: a relay Durable Object and two routes. App: opt-in UI with
the OS prompt, consent prompt, PTY (`node-pty`, native builds per OS), the
loopback proxy, the session badge and log. Web: terminal view (xterm.js,
already used for cloud terminals) and preview frame for local chats. Tests:
relay pairing and refusals, grants, opt-in off closes sessions, loopback-only
proxy.
