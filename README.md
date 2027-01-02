<div align="center">

**English** · [日本語](README.ja.md) · [简体中文](README.zh-CN.md) · [한국어](README.ko.md) · [Português (Brasil)](README.pt-BR.md)

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="public/brand/mark-light.svg">
  <img src="public/brand/mark-dark.svg" alt="ytimesy" width="72">
</picture>

# ytimesy

### A team of coding agents on the plan you already pay for.

<a href="https://ytimesy.com/download/mac"><picture><source media="(max-width: 640px)" srcset="docs/images/download-mac-small.svg"><img src="docs/images/download-mac.svg" alt="Download app for macOS"></picture></a> <a href="https://ytimesy.com/download/android"><picture><source media="(max-width: 640px)" srcset="docs/images/download-android-small.svg"><img src="docs/images/download-android.svg" alt="Download app for Android"></picture></a> <a href="https://ytimesy.com/download/ios"><picture><source media="(max-width: 640px)" srcset="docs/images/download-ios-small.svg"><img src="docs/images/download-ios.svg" alt="Download app for iOS"></picture></a>

[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
[![Discord](https://img.shields.io/badge/Discord-join%20the%20community-5865F2?logo=discord&logoColor=white)](https://discord.gg/8rhTdsrtGw)
[![Website](https://img.shields.io/badge/ytimesy.com-try%20it-black)](https://ytimesy.com)

[**Website**](https://ytimesy.com) · [**Download for Mac**](https://ytimesy.com/download/mac) · [**Android**](https://ytimesy.com/download/android) · [**iOS**](https://ytimesy.com/download/ios) · [**Discord**](https://discord.gg/8rhTdsrtGw) · [**Architecture**](docs/architecture.md) · [**Contributing**](CONTRIBUTING.md)

**Our own harness. Your Claude, ChatGPT or Grok plan.** Run a team of agents on your Mac or on our cloud machines, and control both from any browser or your phone.

Every project gets a **Super agent** that splits the work, checks on it and asks you when something needs a decision.

<img src="docs/images/hero.webp" alt="The Super agent starts three threads, which show as working on the right. One thread opens with its commands, code, diff and passing tests. Back in the Super agent, one question is answered and all three finish" width="900">

</div>

---

## Download the apps

[**Download for Mac**](https://ytimesy.com/download/mac) (Apple silicon) · [Intel Mac](https://ytimesy.com/download) · [All versions](https://github.com/y-times-y/ytimesy/releases)

Open the `.dmg`, drag ytimesy to Applications, open it and sign in. The app updates itself: when a new version is ready, a note at the bottom right offers **Restart to update** or **Remind me later**.

On Android, open the [Android download](https://ytimesy.com/download/android) on your phone. On iPhone and iPad, open the [iOS download](https://ytimesy.com/download/ios): it installs through TestFlight, Apple's app for early versions. On Windows and Linux, use the [web app](https://ytimesy.com).

What the desktop app adds to ytimesy:

- **Chats on your own computer.** They run with your Claude Code, ChatGPT or API key logins, each in its own git worktree and on its own branch, so your working folder stays clean.
- **Continue earlier sessions.** Bring in your Claude Code, Codex and Gemini sessions as ordinary chats, and search and archive them like any other.
- **A built-in browser for the agent.** It opens your local app or a docs page, looks, clicks, types and takes screenshots while you watch.
- **Memory in plain files** on your computer, and visuals (charts and diagrams) drawn in the chat.
- **Your computer or the cloud.** Move a chat to the cloud by asking the agent: it makes a plan, you approve it, and only then is anything uploaded. ytimesy also works entirely in the cloud with no Mac at all: cloud chats run on cloud machines at any time, from any browser.
- **Control it remotely.** While the app is running, open your Mac's chats from any browser, your phone's included, and send messages there. You choose what is allowed in the app on that Mac.

## Why ytimesy

### Our own harness. Your subscription.

ytimesy is the agent, not a window onto someone else's. It runs on the ChatGPT or Grok plan you already pay for, or your own API keys. A Claude plan runs through Claude Code, with ytimesy's tools added.

<div align="center">
<img src="docs/images/harness.svg" alt="ChatGPT, Claude and Grok plans and API keys flow into the ytimesy harness, which splits the work, tries it in a browser, fixes failing checks and remembers you" width="900">
</div>

**One tool for files: bash.** Most coding agents also give the model read, write and edit. We took them out. In our test, four models did the same work with only bash and read 20 to 38% fewer input tokens. All 240 runs passed, with the file tools and without. [See the test](https://ytimesy.com/blog/bash-only).

<div align="center">
<img src="docs/images/bash.svg" alt="Input tokens per run with read, write and edit against only bash: GPT-6 Astra 24,091 and 14,899, GPT-6.3 Astra 18,360 and 12,368, Opus 5.5 25,674 and 20,398, Opus 5.6 21,064 and 16,945" width="900">
</div>

### Every project gets a Super agent

The **Super agent** coordinates all the chats in a project. It watches them, sends a failed one back to work, steers one that drifts, and pings you first when something needs a decision. Answer them all from one chat.

<div align="center">
<img src="docs/images/super-agent.svg" alt="The Super agent above five threads, posting updates nobody asked for: one sent back to work, one steered back, one done, and one that needs you" width="900">
</div>

### Flip to Cloud. Close your laptop.

One toggle moves a thread from your Mac to its own cloud machine. It keeps working while your Mac is off, with no server to rent or set up.

<div align="center">
<img src="docs/images/cloud.svg" alt="The toggle flips from This computer to Cloud, the thread moves over, the Mac closes and the thread keeps working" width="900">
</div>

- **Parallel agents, separate machines.** A lead agent plans and splits the work. Builders write code in parallel, each on its own cloud machine with its own working tree, terminal and preview, so they never collide.
- **Tested in a real browser.** Verifier agents open the running app, click through it and capture screenshots and a screen recording.
- **Shows its work.** Screenshots, a screen recording and test results come with the work, and every completed turn is saved to its own branch so you can review, steer or roll back.
- **Fixes its own failing checks.** When a test fails, the chat picks it up and keeps going.
- **Remembers how you work.** "Use pnpm, not npm" is learned once and kept.
- **Keeps working when you leave.** Close the tab; the work continues and you reconnect later.
- **Bring your own subscription or API key.** Use your ChatGPT, Claude or Grok subscription, or your own API keys, on one harness. Nothing silently falls back to paid inference.

### Missing something? Ask, and the app builds it.

In the desktop app, just ask your agent for the change you want, right in the chat. There is no fork to keep up to date and nothing to compile.

<div align="center">
<img src="docs/images/looks.svg" alt="The ytimesy app with the Super agent and its threads. A request is typed and the whole app changes into that look: giant planets, a manga page, a summer evening, a 16-bit village, and back to classic" width="900">
</div>

- **Mods change the app:** a new look, a panel, a button or a whole page. They run locked down, reach only what they declare, and follow your account to the web.
- **Plugins give it new abilities:** reading files, running commands, using your own tools. They stay on your computer, and none runs until you allow it.
- **Nothing is permanent.** Undo any change. A mod that crashes goes back to its last working version.

## How ytimesy differs from T3 Code and Orca

[T3 Code](https://github.com/pingdotgg/t3code) and [Orca](https://github.com/stablyai/orca) are control surfaces for other agents: they run the agent CLIs you have installed and signed in, such as Claude Code and Codex, and give them one interface. ytimesy is the agent.

- **Its own harness.** The loop, tools, memory and checks that turn a model into a software engineer are ytimesy's own. They run on your ChatGPT or Grok subscription or your own API keys. A Claude subscription runs through Claude Code or the Claude Agent SDK, with ytimesy's tools added to it.
- **New features by asking.** Say what you want in the app, and it adds the panel, page, command or tool. In T3 Code an agent can restyle the app, and larger changes mean running your own fork. Orca has plugins you install or write.
- **Cloud machines included.** One toggle moves a thread from your Mac to a machine ytimesy provides, and it keeps working while your computer is off. T3 Code and Orca can also run agents away from your laptop, on machines or cloud accounts you set up.

If you want one interface over agents you already run, both are good choices, and both have Windows and Linux apps that ytimesy does not have yet. Compared from each project's README and docs on 27 December 2026.

## How it works

```mermaid
flowchart LR
  You([You]) --> UI[Web app]
  UI --> Edge["Cloudflare<br/>one Durable Object per chat"]
  Edge --> Models["Your model<br/>subscription or API key"]
  Edge --> VMs["Cloud machines<br/>one per agent"]
  VMs --> Out["Working software<br/>with screenshots and video"]
  Edge --> DB[("Postgres")]
```

A chat is owned by a Durable Object that runs each turn one model step at a time and resumes after a deploy instead of failing. Every agent gets its own machine copied from your project's prepared snapshot. The full picture, with sequence diagrams and a code map, is in **[docs/architecture.md](docs/architecture.md)**.

## Repository layout

| Path | What it is |
|---|---|
| `src/` | The web app (TanStack Start, React) and the server: harness loop, tools, adapters |
| `packages/ytimesy-cli` | The `ytimesy` CLI, which moves your local agent sessions into ytimesy |
| `packages/desktop` | The desktop app (macOS for now): the web app in its own window, with chats that run on your computer, your earlier sessions continued, and chats moved between your computer and the cloud |
| `src/local-sessions` | Readers for local sessions: Claude Code, Codex, Cursor, Gemini CLI, OpenCode, Pi, Grok |
| `supabase/migrations` | Database schema |
| `wrangler.*.jsonc`, `infra/` | Cloudflare Workers and deployment configuration |
| `benchmarks/`, `evals/` | Benchmark and evaluation harnesses |
| `docs/` | Architecture and design notes |
| [`PLAN.md`](PLAN.md) | Product scope, stack and module boundaries |

## Getting started

**Use it:** the hosted product is free in beta at **[ytimesy.com](https://ytimesy.com)**.

**Move a local session to it:**

```sh
npx -y ytimesy@latest --help
```

See the [CLI README](packages/ytimesy-cli/README.md). It needs Node.js 22.13 or newer and works on macOS, Linux and Windows. The [desktop app](packages/desktop/README.md) does the same from a list of the sessions on your computer, without a terminal.

**Work on the code:**

```sh
git clone <this repository> ytimesy && cd ytimesy
corepack enable
pnpm install --frozen-lockfile
pnpm test        # vitest
pnpm lint        # biome
pnpm typecheck
```

> **Self-hosting is not supported yet.** The full app needs a Postgres database, Cloudflare Workers and Durable Objects, a Freestyle account and a GitHub App; `.env.example` lists the settings. The development server is currently wired to the maintainers' development environment. Making it runnable from a fresh clone is on the roadmap, and help is welcome (see [CONTRIBUTING.md](CONTRIBUTING.md)).

## Community

Questions, ideas, show-and-tell and help getting set up: **[join the ytimesy Discord](https://discord.gg/8rhTdsrtGw)**.

Found a bug? [Open an issue](../../issues). Found a security problem? Please follow [SECURITY.md](SECURITY.md) and do not post it publicly.

## Contributing

Small, focused pull requests are easiest to review. Read [CONTRIBUTING.md](CONTRIBUTING.md) and [PLAN.md](PLAN.md) first, and say hello on Discord before starting anything large.

## Licence

[MIT](LICENSE) © 2026 ytimesy

### Name and logo

The MIT licence covers the source code only, not the ytimesy name, wordmark, logos or app icons. Forks are welcome: if you publish one, use your own name, logo and icons, and say clearly that it is unofficial and not affiliated with or endorsed by ytimesy. Details and our official links: [TRADEMARK.md](TRADEMARK.md).

## Usage and crash reports

The desktop app shares usage counts and crash reports by default, to help us find and fix problems. Error reports leave out messages and file paths; a crash report can include a memory snapshot that may contain chat text. Turn it off any time in **Settings > Privacy**. In the EU, EEA, UK, Switzerland, Turkey, South Korea and Quebec it stays off until you turn it on. Details: [docs/diagnostics.md](docs/diagnostics.md).
