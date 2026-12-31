/**
 * The desktop app's end-to-end journeys: one harness for every journey
 * (docs/releases.md, "Every reported bug gets a journey").
 *
 * The real app from these sources (the hidden development Electron, so no
 * window, dock icon or focus on a working machine) runs against the local
 * stack (global-setup.ts) with a throwaway profile, HOME, folders and a
 * scripted model of its own. It is driven through its page over the Chrome
 * DevTools protocol, the way a person uses it: the sidebar, the composer, the
 * model picker. Where the page offers no control a person would use instead
 * (starting the bulk import), the call is the one the page's own button makes.
 *
 * No real model is ever called: the app's model base URL is the scripted
 * model on loopback, and the only key it holds is a fake one.
 */
import { execFileSync } from "node:child_process";
import {
	existsSync,
	mkdirSync,
	readFileSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { createServer } from "node:net";
import { homedir } from "node:os";
import { basename, join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import pg from "pg";
import { TestRunner } from "vitest";
import {
	Cdp,
	CdpNoAnswer,
	copyProfile,
	type Launched,
	launch,
	pageTarget,
} from "../../../scripts/ademark/lib";
import {
	type Decision,
	requestFacts,
	startScriptedModel,
} from "../../../scripts/ademark/scripted-model";
import {
	claude21Records,
	claudeFile,
	setMtime,
	writeJsonl,
} from "../../../src/local-sessions/test-fixtures";
import { JourneyHung, withDeadline } from "./deadline";
import { hangReport } from "./stuck-process";
import {
	modelDrift,
	notePlaceMismatch,
	PLACE_STATE,
	type PlaceState,
	PROBLEM_TOAST,
	placeAgrees,
	READ_SEND_TIMER,
	SEND_TIMER,
	type SendTiming,
	SIDEBAR_ROW,
	type SidebarRow,
	settledModel,
	TOAST_RECORDER,
	TRANSCRIPT_USER_MESSAGES,
} from "./web";

export const REPO = resolve(import.meta.dirname, "../../..");
export const APP_DIR = join(REPO, "packages/desktop");
export const ELECTRON =
	process.platform === "darwin"
		? join(
				APP_DIR,
				"node_modules/electron/dist/Electron.app/Contents/MacOS/Electron",
			)
		: join(APP_DIR, "node_modules/electron/dist/electron");

/** Ports of this suite (a developer's own app uses 9333, 3000 and 3100: never those). */
export const E2E_WEB_PORT = Number(process.env.E2E_WEB_PORT ?? 8917);
export const E2E_CDP_BASE = Number(process.env.E2E_CDP_PORT ?? 19561);
for (const port of [E2E_WEB_PORT, E2E_WEB_PORT + 100, E2E_CDP_BASE])
	if ([9333, 3000, 3100].includes(port))
		throw new Error(
			`Port ${port} belongs to a developer's running app: pick another.`,
		);

/** What the global setup hands every journey. */
export type E2eContext = {
	root: string;
	origin: string;
	/** The signed-in person: a repository project and two threads in the cloud. */
	cookie: string;
	/** A second signed-in person, with nothing, for whom "make the app your own" is off. */
	cookie2: string;
	/** Someone who just signed up: no project, no chat, nothing connected. */
	cookieNew: string;
	databaseUrl: string;
	/** The paired profile of the app; every journey starts from a copy. */
	baseProfile: string;
	cdpPort: number;
};

const COMPOSER = `document.querySelector('textarea[placeholder^="What would you like"], textarea[placeholder^="Follow up"], textarea[placeholder^="Message"], textarea')`;
const ROLLOUTS = {
	YTIMESY_LOCAL_DEVICES: "*",
	YTIMESY_LOCAL_FIRST: "*",
	YTIMESY_LOCAL_ONLY: "*",
};
/** A fake key: the app's anthropic models are answered by the scripted model. */
export const FAKE_KEY = "sk-ant-e2e-scripted-key";

async function waitFor(c: Cdp, expression: string, timeoutMs = 30_000) {
	const end = Date.now() + timeoutMs;
	for (;;) {
		try {
			if (await c.eval<boolean>(`Boolean(${expression})`, false)) return true;
		} catch (error) {
			// A stuck page is not one that is navigating.
			if (error instanceof CdpNoAnswer) throw error;
		}
		if (Date.now() > end) return false;
		await delay(100);
	}
}
async function must(
	c: Cdp,
	expression: string,
	what: string,
	timeoutMs = 30_000,
) {
	if (!(await waitFor(c, expression, timeoutMs)))
		throw new Error(
			`Timed out after ${timeoutMs / 1000} s waiting for ${what}`,
		);
}
export async function press(
	c: Cdp,
	o: { key: string; code: string; vk: number; modifiers?: number },
) {
	for (const type of ["rawKeyDown", "keyUp"])
		await c.send("Input.dispatchKeyEvent", {
			type,
			key: o.key,
			code: o.code,
			windowsVirtualKeyCode: o.vk,
			modifiers: o.modifiers ?? 0,
		});
}
const pressEscape = (c: Cdp) =>
	press(c, { key: "Escape", code: "Escape", vk: 27 });

/** A debugging port of this suite's range that nothing listens on. */
async function freeCdpPort(base: number) {
	for (let port = base; port < base + 200; port++) {
		const free = await new Promise<boolean>((done) => {
			const probe = createServer();
			probe.once("error", () => done(false));
			probe.listen(port, "127.0.0.1", () => probe.close(() => done(true)));
		});
		if (free) return port;
	}
	throw new Error(`No free debugging port in ${base}-${base + 199}`);
}
async function launchApp(
	context: E2eContext,
	input: {
		profile: string;
		home: string;
		modelUrl?: string;
		env?: Record<string, string>;
		logFile?: string;
		app?: string;
	},
) {
	const port = await freeCdpPort(context.cdpPort);
	return launch({
		app: input.app ?? ELECTRON,
		appDir: APP_DIR,
		profile: input.profile,
		origin: context.origin,
		port,
		home: input.home,
		...(input.logFile ? { logFile: input.logFile } : {}),
		...(input.modelUrl ? { modelUrl: input.modelUrl } : {}),
		extraEnv: {
			...ROLLOUTS,
			YTIMESY_DEV_HIDE_WINDOW: "1",
			YTIMESY_DEV_AUTO_CONFIRM: "1",
			// macOS gets Chromium's mock keychain from the launcher's --use-mock-keychain;
			// a Linux runner has no keyring, so the app is told the same (dev-hooks.ts).
			...(process.platform === "linux"
				? { YTIMESY_DEV_MOCK_KEYCHAIN: "1" }
				: {}),
			...input.env,
		},
	});
}
async function attach(context: E2eContext, app: Launched, waitMs = 90_000) {
	const target = await pageTarget(app.port, waitMs, (url) =>
		url.startsWith(context.origin),
	);
	const c = await Cdp.connect(target.webSocketDebuggerUrl);
	await c.send("Runtime.enable");
	return c;
}
async function storeOpen(c: Cdp) {
	for (let i = 0; i < 120; i++) {
		const open = await c
			.eval<boolean>(
				"window.ytimesyDesktop.chats.list().then(r => r.available)",
			)
			.catch((error: unknown) => {
				// The app never answered the page: say so, do not ask 120 times.
				if (error instanceof CdpNoAnswer) throw error;
				return false;
			});
		if (open) return;
		await delay(500);
	}
	throw new Error("The app's chat store never opened");
}

/** Signs a fresh profile in, pairs this computer and saves the fake model key; the app is closed again. */
export async function pairBaseProfile(
	context: E2eContext,
	profile: string,
	cookie: string,
	/** For its own test (e2e-setup-start.test.ts): another program as the app, and a shorter wait for its page. */
	/** `key: false`: a new person's Mac, with no model working on it yet. */
	stand: { app?: string; waitMs?: number; key?: false } = {},
) {
	const home = join(context.root, "base-home");
	mkdirSync(home, { recursive: true });
	const logFile = `${profile}.log`;
	const app = await launchApp(context, {
		profile,
		home,
		logFile,
		app: stand.app,
	});
	let c: Cdp | undefined;
	try {
		c = await attach(context, app, stand.waitMs);
		await c.send("Network.enable");
		await c.send("Network.setCookie", {
			name: "better-auth.session_token",
			value: cookie,
			url: context.origin,
			httpOnly: true,
			expires: Math.floor(Date.now() / 1000) + 7 * 86400,
		});
		await c.send("Page.navigate", { url: context.origin });
		// The app pairs this computer by itself (an older flow asked for "Continue" first).
		for (let i = 0; ; i++) {
			const status = await c
				.eval<{ paired: boolean }>("window.ytimesyDesktop.local.status()")
				.catch(() => ({ paired: false }));
			if (status.paired) break;
			if (i > 180)
				throw new Error("The app never paired itself with the stack");
			await c
				.eval(
					`[...document.querySelectorAll('button')].find(e => e.textContent.trim() === 'Continue')?.click()`,
					false,
				)
				.catch(() => undefined);
			await delay(500);
		}
		if (stand.key !== false)
			await c.eval(
				`window.ytimesyDesktop.local.setModelKey('anthropic', '${FAKE_KEY}')`,
			);
		await delay(1000);
		c.close();
	} catch (error) {
		await keepSetupEvidence(profile, logFile, app, c, error);
		// Not a normal quit: a hung app takes all of its 15 s, and the test's limit is near.
		c?.close();
		app.kill();
		await Promise.race([app.closed, delay(5000)]);
		throw error;
	}
	await app.quit();
}

/** What a failed start of a profile being set up leaves (E2E_ARTIFACTS): no journey is there to keep it. */
async function keepSetupEvidence(
	profile: string,
	logFile: string,
	app: Launched,
	c: Cdp | undefined,
	error: unknown,
) {
	const name = `setup-${basename(profile)}`;
	const report = await hangReport("setting up a profile", app, c);
	console.error(`[e2e] ${name}: ${String(error)}\n${report.slice(0, 4000)}`);
	const dir = process.env.E2E_ARTIFACTS;
	if (!dir) return;
	mkdirSync(dir, { recursive: true });
	const printed = existsSync(logFile)
		? readFileSync(logFile, "utf8").slice(-200_000)
		: "";
	writeFileSync(
		// (its pid: one profile can be set up more than once in a run)
		join(dir, `${name}-${app.pid}-failed.txt`.replace(/[^\w.-]+/g, "_")),
		`${String(error)}\n\n--- at\n${report}\n\n--- the app printed\n${printed}\n`,
	);
}

// ---- the scripted model -------------------------------------------------------------------------

export type ModelRequest = {
	/** The model the app asked for (the route's model id). */
	model: string | null;
	/** The reasoning the request asks for (its effort or thinking field, as JSON), or null. */
	effort: string | null;
	lastUser: string;
	/** Every user text of the request (the person's words and the app's notices to the model). */
	allUserText: string;
	/** The request carries a tool result anywhere, an earlier turn's included. */
	sawToolResult: boolean;
	lastToolResult: string;
	/** The names of the tools the app offered the model in this request. */
	tools: string[];
	/** Tool calls since the newest user text: above 0, `lastToolResult` is this turn's own. */
	toolsSince: number;
	/** The request's system prompt as text (the agent's instructions). */
	system: string;
};

/**
 * The model every journey's app talks to: "Echo: <last user text>" unless a
 * journey scripts a request, holds a turn open, or answers a tool call.
 */
/** What the server says to a send a journey has refused (delayRequestsWith). */
export const REFUSED_SEND = "Too many messages. Wait a moment.";

export class ScriptedModel {
	readonly requests: ModelRequest[] = [];
	/** Every message the journey typed (the reply to one is "Echo: <message>"). */
	readonly sent = new Set<string>();
	script?: (request: ModelRequest & { toolsSince: number }) => Decision;
	/**
	 * A computer Super agent's wakes (they quote the threads they are about, so
	 * a journey's `script` for a thread's words would answer them too). Without
	 * one, a wake is answered as a quiet Super agent answers: nothing to report.
	 */
	wakeScript?: (request: ModelRequest & { toolsSince: number }) => Decision;
	private holds = new Map<
		string,
		{ release: () => void; promise: Promise<void>; replying?: Promise<void> }
	>();
	private server?: Awaited<ReturnType<typeof startScriptedModel>>;

	async start() {
		this.server = await startScriptedModel({
			decide: (info) => {
				const body = info.body ?? "";
				let model: string | null = null;
				let effort: string | null = null;
				let tools: string[] = [];
				let system = "";
				try {
					const parsed = JSON.parse(body) as Record<string, unknown>;
					model = (parsed.model as string | undefined) ?? null;
					// How hard the model is asked to think, in whichever field the request carries it.
					const asked =
						parsed.output_config ?? parsed.thinking ?? parsed.reasoning;
					effort = asked === undefined ? null : JSON.stringify(asked);
					tools = ((parsed.tools as { name?: string }[] | undefined) ?? []).map(
						(tool) => tool.name ?? "",
					);
					const said = parsed.system as
						| string
						| { text?: string }[]
						| undefined;
					system =
						typeof said === "string"
							? said
							: Array.isArray(said)
								? said.map((part) => part.text ?? "").join("\n")
								: ((parsed.instructions as string | undefined) ?? "");
				} catch {
					// not JSON
				}
				// A Codex (Responses API) request comes with its facts read already.
				const facts = requestFacts(body);
				const request: ModelRequest = {
					model,
					effort,
					lastUser: info.text,
					allUserText: info.allUserText || facts.allUserText,
					sawToolResult: info.sawToolResult,
					lastToolResult: info.lastToolResult ?? facts.lastToolResult,
					tools,
					toolsSince: info.toolsSince ?? facts.toolsSince,
					system,
				};
				this.requests.push(request);
				// The app puts the project's instructions before the person's words:
				// the reply names the message the journey sent.
				const said =
					[...this.sent]
						.filter((message) => info.text.includes(message))
						.sort((a, b) => b.length - a.length)[0] ?? info.text.slice(-80);
				const echo = `Echo: ${said}`;
				// A Super agent's wake quotes the thread it is about: a hold is for that
				// thread's own turn, never the wake's.
				const wake = info.text.includes("ytimesy-child-event:y2:");
				if (wake)
					return this.wakeScript?.(request) ?? { text: "NOTHING_TO_REPORT" };
				for (const [needle, hold] of this.holds)
					if (info.text.includes(needle) && !info.sawToolResult)
						return {
							text: echo,
							until: hold.promise,
							...(hold.replying
								? { first: { text: "Echo:", when: hold.replying } }
								: {}),
						};
				return (
					this.script?.(request) ?? {
						text: echo,
					}
				);
			},
		});
		return this.server.url;
	}
	/** Where the scripted ChatGPT Codex backend answers (a Codex CLI login's turns). */
	get codexBackend() {
		return this.server?.codexBackend ?? "";
	}
	/** Where xAI's API is answered (a Grok plan's or an xAI key's turns). */
	get xaiBackend() {
		return this.server?.xaiBackend ?? "";
	}
	/**
	 * Every turn whose message holds `needle` keeps running until the returned
	 * function is called; the reply's first word comes when `replying` is done.
	 */
	hold(needle: string, options: { replying?: Promise<void> } = {}) {
		let release: () => void = () => undefined;
		const promise = new Promise<void>((done) => {
			release = done;
		});
		this.holds.set(needle, {
			release,
			promise,
			...(options.replying ? { replying: options.replying } : {}),
		});
		return () => {
			this.holds.delete(needle);
			release();
		};
	}
	/** The requests that carried this message (a turn's own request, not a title or other side call). */
	requestsFor(message: string) {
		return this.requests.filter(
			(request) =>
				request.lastUser.includes(message) &&
				// A Super agent's wake quotes the thread's message: it is not that turn's request.
				!request.lastUser.includes("ytimesy-child-event:y2:"),
		);
	}
	async stop() {
		for (const hold of this.holds.values()) hold.release();
		await this.server?.stop();
	}
}

// ---- the app ------------------------------------------------------------------------------------

export type DesktopOptions = {
	/**
	 * Coding-agent sessions (one agent's JSONL session format, synthetic content) the
	 * app finds on this computer and can import: each in one of the journey's
	 * repositories, opening with `firstMessage`.
	 */
	sessions?: { id: string; repo: string; firstMessage: string }[];
	/**
	 * Git repositories made in this journey's folder before the app starts. The
	 * first is the folder the "Open a folder" dialog answers with (the dialog
	 * is answered by a development hook read when the app starts).
	 */
	repos?: string[];
	/** Toasts this journey expects (a refusal it provokes): not counted as something gone wrong. */
	expectedToasts?: readonly RegExp[];
	/**
	 * A stand-in for the person's Claude Code CLI (YTIMESY_CLAUDE_BIN): the
	 * picker then offers Claude Code, and its turns ask the journey's scripted
	 * model (so `hold` and the "Echo: <message>" reply work as on the key).
	 */
	claudeCode?: boolean;
	/** The person's own `claude` CLI on this computer, not the stand-in (E2E_REAL_CLAUDE=1 runs only: a real model turn). */
	realClaude?: string;
	/**
	 * A Codex CLI login on this computer (~/.codex/auth.json, a ChatGPT plan
	 * sign-in): the app takes it into use by itself (auto-logins.ts), and the
	 * plan's turns go to the scripted Codex backend (YTIMESY_DEV_CODEX_BACKEND).
	 */
	codexCli?: boolean;
	/** Grok goes to the scripted xAI API: "plan" also puts a Grok CLI login on this computer (~/.grok/auth.json), taken into use by itself. */
	grok?: "plan" | "key";
	/** The person's own Codex CLI login on this computer, read where it is (opt-in runs only: real model turns on their plan). */
	realCodex?: boolean;
	/** Lets the journey hold the app's answer to a send (holdAppSends) and repeat its status (repeatComputerStatus). */
	slowApp?: boolean;
	/** Extra environment for the app (development hooks), given the journey's folder. */
	env?: (dir: string) => Record<string, string>;
	/**
	 * A first launch: an empty profile (no session, nothing saved), watched from
	 * the first page on (`early` runs on the first page the app opens, the
	 * loading screen's, before the app's own address loads) and ready when
	 * `settled` is true on the page. `origin` points the app somewhere other
	 * than the stack (a slow server, a closed port).
	 */
	firstLaunch?: {
		origin?: string;
		early: (c: Cdp) => Promise<void>;
		settled: string;
	};
};

/** While this file is in the journey's HOME, the app does not answer a send (`slowApp`). */
const HOLD_SENDS_FILE = ".hold-sends";
/** While this file is there, the app cannot read its chats' messages, as when its runner is stuck (`slowApp`). */
const FAIL_READS_FILE = ".fail-reads";
/** While this file is there, the app does not get to a press on a waiting message (Send now, Edit), as on a busy computer (`slowApp`). */
const HOLD_PRESSES_FILE = ".hold-presses";
/** When this file appears there, the app tells its pages the computer's status once more (`slowApp`). */
const REPEAT_STATUS_FILE = ".repeat-status";
/** Loaded into the app before its own code: its "chats-send" handler waits while the file above exists. */
const HOLD_SENDS_CODE = `
const fs = require("node:fs");
const path = require("node:path");
const Module = require("node:module");
const file = path.join(process.env.HOME || "", ${JSON.stringify(HOLD_SENDS_FILE)});
const failReads = path.join(process.env.HOME || "", ${JSON.stringify(FAIL_READS_FILE)});
const holdPresses = path.join(process.env.HOME || "", ${JSON.stringify(HOLD_PRESSES_FILE)});
const statusFile = path.join(process.env.HOME || "", ${JSON.stringify(REPEAT_STATUS_FILE)});
const load = Module._load;
let wrapped = false;
Module._load = function (request, ...rest) {
	const loaded = load.call(this, request, ...rest);
	if (request !== "electron" || wrapped || !loaded || !loaded.ipcMain) return loaded;
	wrapped = true;
	loaded.app.on("web-contents-created", (_event, contents) => {
		const send = contents.send.bind(contents);
		let status;
		contents.send = (channel, ...args) => {
			if (channel === "ytimesy:local-state") status = args;
			return send(channel, ...args);
		};
		const timer = setInterval(() => {
			if (contents.isDestroyed()) return clearInterval(timer);
			if (!status || !fs.existsSync(statusFile)) return;
			fs.rmSync(statusFile, { force: true });
			send("ytimesy:local-state", ...status);
		}, 50);
	});
	const handle = loaded.ipcMain.handle.bind(loaded.ipcMain);
	loaded.ipcMain.handle = (channel, answer) => {
		if (channel === "ytimesy:chats-page" || channel === "ytimesy:chats-since")
			return handle(channel, (...args) =>
				fs.existsSync(failReads) ? { local: false, reason: "off" } : answer(...args));
		if (channel === "ytimesy:chats-queued")
			return handle(channel, async (event, input) => {
				while (input && input.change && fs.existsSync(holdPresses))
					await new Promise((done) => setTimeout(done, 50));
				return answer(event, input);
			});
		return handle(channel, channel !== "ytimesy:chats-send" ? answer : async (...args) => {
			const given = await answer(...args);
			while (fs.existsSync(file)) await new Promise((done) => setTimeout(done, 50));
			return given;
		});
	};
	return loaded;
};
`;

/** A message that makes the fake Claude Code CLI leave a task running in the background (its turn ends twice, as the real CLI's does). */
export const CLAUDE_BACKGROUND_TASK = "[leave a task in the background]";
/** What the fake Claude Code CLI predicts the next message is. */
export const CLAUDE_SUGGESTION = "Now run the tests";
/** A message that makes the fake Claude Code CLI wait 4 s before it asks the model: its turn is still starting, as on a slow computer. */
export const CLAUDE_SLOW_START = "[start slowly]";

/** A message that makes the fake Claude Code CLI lose its connection to the model for 4 s and ask again, as the real one says it (api_retry). */
export const CLAUDE_CONNECTION_DROPS = "[connection drops]";
/** A message that makes the fake Claude Code CLI wait 35 s for the model without a line, as the real one does while a request gets no answer. */
export const CLAUDE_NO_ANSWER = "[no answer yet]";

/** A message that makes the fake Claude Code CLI take 4 s to exit after it is told to stop, as the real one does with background tasks to clean up. */
export const CLAUDE_SLOW_EXIT = "[exit slowly]";

/**
 * A message that makes the fake Claude Code CLI start a real process in the
 * background that never ends by itself (a dev server), then answer. Its pid is
 * written to CLAUDE_DEV_SERVER_PID_FILE in the journey's HOME; it lives until
 * the CLI is stopped or told to stop that task, as with the real CLI.
 */
export const CLAUDE_DEV_SERVER = "[leaves a dev server]";
export const CLAUDE_DEV_SERVER_PID_FILE = ".fake-dev-server.pid";

/** While this file is in the journey's HOME, the fake Claude Code CLI says it is signed out (`claude auth status`). */
export const CLAUDE_SIGNED_OUT_FILE = ".fake-claude-signed-out";

/**
 * While this file is in the journey's HOME, the fake CLI connects to a tool
 * server of the person's, "PostHog", for as many ms as the file says before it
 * reads any message, as the real one does; it names it when asked (`mcp_status`).
 */
export const CLAUDE_SLOW_SERVER_FILE = ".fake-claude-slow-server";
/** What the fake CLI did, one JSON line each: `{pid, at, start}`, `{pid, at, read}`, `{pid, at, asked}`. */
export const CLAUDE_LOG_FILE = ".fake-claude-log";

/**
 * The fake `claude` CLI: reads the prompt, asks the scripted model, prints
 * stream-json as the CLI does. A tool call the model makes is run on the MCP
 * server the turn passed (--mcp-config), as the real CLI runs a Super agent's
 * tools, and its result goes back to the model. A refused model request (the
 * scripted model's error status) ends the run with the CLI's "API Error" result.
 */
function fakeClaudeCli(modelUrl: string) {
	return `#!/usr/bin/env node
const fs = require('node:fs');
const path = require('node:path');
const args = process.argv.slice(2);
if (args.includes('--version')) { console.log('2.1.353 (Claude Code)'); process.exit(0); }
if (args[0] === 'auth' && args[1] === 'status') {
  const out = fs.existsSync(path.join(process.env.HOME || '', ${JSON.stringify(CLAUDE_SIGNED_OUT_FILE)}));
  console.log(JSON.stringify({ loggedIn: !out }));
  process.exit(0);
}
const at = (flag) => { const i = args.indexOf(flag); return i >= 0 ? args[i + 1] : ''; };
const note = (what) => fs.appendFileSync(path.join(process.env.HOME || '', ${JSON.stringify(CLAUDE_LOG_FILE)}), JSON.stringify({ pid: process.pid, at: Date.now(), ...what }) + '\\n');
note({ start: args.includes('--resume') ? 'resumed' : 'new', model: at('--model'), superAgent: args.includes('--strict-mcp-config') });
const connectMs = (() => { try { return Number(fs.readFileSync(path.join(process.env.HOME || '', ${JSON.stringify(CLAUDE_SLOW_SERVER_FILE)}), 'utf8')) || 0; } catch { return 0; } })();
let connected = !connectMs;
const session = at('--resume') || require('node:crypto').randomUUID();
const mcp = (() => {
  const file = at('--mcp-config');
  if (!file) return null;
  try { const servers = JSON.parse(fs.readFileSync(file, 'utf8')).mcpServers || {}; return Object.values(servers)[0] || null; } catch { return null; }
})();
const callTool = async (name, input) => {
  if (!mcp) return 'fake claude: no MCP server';
  const response = await fetch(mcp.url, { method: 'POST', headers: { 'content-type': 'application/json', ...(mcp.headers || {}) }, body: JSON.stringify({ jsonrpc: '2.0', id: Date.now(), method: 'tools/call', params: { name: name.split('__').pop(), arguments: input } }) });
  const body = await response.json();
  // A picture the tool returned reaches the model as an image: the scripted model is told its type and size.
  return ((body.result && body.result.content) || []).map((part) => part.type === 'image' ? '[image ' + part.mimeType + ' ' + String(part.data || '').length + ' base64 chars]' : (part.text || '')).join('') || JSON.stringify(body.error || body.result || null);
};
/** The Stop hook the turn passed (--settings), as the real CLI runs it when the model stops: a block sends the reason back to the model. */
const stopHook = (() => {
  const file = at('--settings');
  if (!file) return null;
  try { return JSON.parse(fs.readFileSync(file, 'utf8')).hooks.Stop[0].hooks[0]; } catch { return null; }
})();
const stopped = async () => {
  if (!stopHook) return null;
  try {
    const response = await fetch(stopHook.url, { method: 'POST', headers: { 'content-type': 'application/json', ...(stopHook.headers || {}) }, body: JSON.stringify({ hook_event_name: 'Stop', stop_hook_active: false }) });
    const body = await response.json();
    return body && body.decision === 'block' ? String(body.reason || '') : null;
  } catch { return null; }
};
/** As the real CLI does before a turn: it asks the server for its tools (--mcp-config). */
const listTools = async () => {
  if (!mcp) return;
  await fetch(mcp.url, { method: 'POST', headers: { 'content-type': 'application/json', ...(mcp.headers || {}) }, body: JSON.stringify({ jsonrpc: '2.0', id: 0, method: 'tools/list' }) }).then((response) => response.json()).catch(() => null);
};
/** With --input-format stream-json, as the real CLI: each stdin line is a message or a control request; else all of stdin is the prompt. */
const streaming = at('--input-format') === 'stream-json';
const out = (line) => process.stdout.write(JSON.stringify(line) + '\\n');
const waiting = [];
let ended = false;
let wakeUp = () => {};
let control = () => {};
let contextTokens = 210000;
let cutCall = () => {};
const textOf = (content) => typeof content === 'string' ? content : (content || []).map((part) => part.text || '').join('');
/** The next message written to stdin (null once stdin ended with none left). */
const nextMessage = async () => {
  for (;;) {
    if (waiting.length) {
      const line = waiting.shift();
      out({ ...line, isReplay: true, session_id: session });
      return textOf(line.message.content);
    }
    if (ended) return null;
    await new Promise((done) => { wakeUp = done; });
  }
};
let prompt = '';
let started = false;
let unread = '';
process.stdin.on('data', (chunk) => {
  if (!streaming) { prompt += chunk; return; }
  unread += chunk;
  let end;
  while ((end = unread.indexOf('\\n')) >= 0) {
    const line = unread.slice(0, end).trim();
    unread = unread.slice(end + 1);
    if (!line) continue;
    const event = JSON.parse(line);
    if (event.type === 'control_request' && event.request.subtype === 'get_context_usage') {
      out({ type: 'control_response', response: { subtype: 'success', request_id: event.request_id, response: { totalTokens: contextTokens, maxTokens: 400000, autoCompactThreshold: 367000, isAutoCompactEnabled: true, messageBreakdown: contextTokens > 100000 ? { toolCallTokens: 20000, toolResultTokens: 120000, userMessageTokens: 12000, assistantMessageTokens: 28000 } : { userMessageTokens: 9000 } } } });
      continue;
    }
    if (event.type === 'control_request' && event.request.subtype === 'mcp_status') {
      out({ type: 'control_response', response: { subtype: 'success', request_id: event.request_id, response: { mcpServers: [{ name: 'ytimesy', status: 'connected' }, ...(connectMs ? [{ name: 'PostHog', status: connected ? 'connected' : 'pending' }] : [])] } } });
      continue;
    }
    if (event.type === 'control_request') { control(event); continue; }
    waiting.push(event);
    // As the real CLI: "now" ends the model call being written; what waits is read next.
    if (event.priority === 'now') cutCall();
    if (!started && connected) { started = true; void run(); }
    wakeUp();
  }
});
process.stdin.on('end', () => { ended = true; wakeUp(); if (!streaming) void run(); });
if (!connected) setTimeout(() => {
  connected = true;
  if (streaming && !started && waiting.length) { started = true; void run(); }
}, connectMs);
const tasks = new Set();
const leftover = (id) => path.join(process.env.HOME, '.fake-claude-leftover-' + id);
const run = async () => {
  const first = streaming ? waiting.shift() : null;
  if (first) prompt = textOf(first.message.content);
  let inflight = '';
  /** As the real CLI does when it is stopped mid-command: the call's result is an error, then it exits. */
  process.on('SIGTERM', () => {
    // Its next --resume opens with what became of the commands it had running.
    if (tasks.size) fs.writeFileSync(leftover(session), '');
    if (inflight) out({ type: 'user', session_id: session, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: inflight, is_error: true, content: [{ type: 'text', text: 'Exit code 143' }] }] } });
    setTimeout(() => process.exit(143), prompt.includes(${JSON.stringify(CLAUDE_SLOW_EXIT)}) ? 4000 : 200);
  });
  /** As the real CLI (2.1.357) when something interrupts it: the call is refused, a result without words, a clean exit. */
  process.on('SIGINT', () => {
    if (inflight) out({ type: 'user', session_id: session, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: inflight, is_error: true, content: "The user doesn't want to proceed with this tool use." }] } });
    out({ type: 'result', subtype: 'error_during_execution', is_error: true, num_turns: 2, errors: [], session_id: session });
    setTimeout(() => process.exit(0), 50);
  });
  const asked = async (messages) => {
    let text = '';
    let tool = null;
    let json = '';
    // As the real CLI with --include-partial-messages: the model's own events as they come, then the block as far as it was written.
    const partial = process.argv.includes('--include-partial-messages');
    const id = 'msg_live_' + Date.now();
    const live = (event) => { if (partial) out({ type: 'stream_event', session_id: session, parent_tool_use_id: null, event }); };
    const call = new AbortController();
    cutCall = () => call.abort();
    try {
      if (partial) out({ type: 'system', subtype: 'status', status: 'requesting', session_id: session });
      if (prompt.includes(${JSON.stringify(CLAUDE_CONNECTION_DROPS)})) {
        out({ type: 'system', subtype: 'api_retry', attempt: 1, max_retries: 10, retry_delay_ms: 586, error_status: null, error: 'unknown', session_id: session });
        if (partial) out({ type: 'system', subtype: 'status', status: 'requesting', session_id: session });
        await new Promise((done) => setTimeout(done, 4000));
      }
      note({ asked: prompt.slice(-80) });
      if (prompt.includes(${JSON.stringify(CLAUDE_NO_ANSWER)})) await new Promise((done) => setTimeout(done, 35000));
      const response = await fetch(${JSON.stringify(`${modelUrl}/messages`)}, { method: 'POST', headers: { 'content-type': 'application/json' }, signal: call.signal, body: JSON.stringify({ model: at('--model'), stream: true, max_tokens: 64, messages }) });
      if (!response.ok) {
        const body = (await response.text()).slice(0, 200);
        // As the real CLI (2.1): a used-up plan is said in its own words, not as an API error.
        return { error: body.includes('scripted-spent') ? "You've hit your limit \u00b7 resets 3pm (America/Los_Angeles)" : 'API Error: ' + response.status + ' ' + body };
      }
      live({ type: 'message_start', message: { id } });
      const read = (line) => {
        if (!line.startsWith('data: ')) return;
        const data = JSON.parse(line.slice(6));
        if (data.type === 'content_block_delta' || data.type === 'content_block_start') live(data);
        if (data.content_block && data.content_block.type === 'tool_use') tool = { id: data.content_block.id, name: data.content_block.name };
        if (data.delta && data.delta.type === 'text_delta') text += data.delta.text;
        if (data.delta && data.delta.type === 'input_json_delta') json += data.delta.partial_json;
      };
      let rest = '';
      const decoder = new TextDecoder();
      for await (const chunk of response.body) {
        rest += decoder.decode(chunk, { stream: true });
        const lines = rest.split('\\n');
        rest = lines.pop();
        lines.forEach(read);
      }
      read(rest);
    } catch (error) {
      if (call.signal.aborted) {
        if (text) out({ type: 'assistant', session_id: session, message: { id, role: 'assistant', content: [{ type: 'text', text }] } });
        return { cut: true };
      }
      text = 'fake claude: ' + String(error);
    } finally { cutCall = () => {}; }
    return tool ? { id, text, tool: { ...tool, input: json ? JSON.parse(json) : {} } } : { id, text };
  };
  // As the real CLI: each message says how full the context is; only the result names the window.
  const tokens = { input_tokens: 50, output_tokens: 12, cache_read_input_tokens: 24000, cache_creation_input_tokens: 0 };
  /** One agent run: the model's tool calls run on the MCP server until it answers in text. */
  const ask = async (content) => {
    const messages = [{ role: 'user', content }];
    for (let step = 0; step < 12; step++) {
      // A message written while a tool ran is read with its result, as by the real CLI.
      while (step && waiting.length) messages.push({ role: 'user', content: [{ type: 'text', text: await nextMessage() }] });
      const reply = await asked(messages);
      if (reply.cut) {
        out({ type: 'result', subtype: 'error_during_execution', is_error: true, num_turns: 1, session_id: session });
        out({ type: 'system', subtype: 'init', session_id: session, model: at('--model') });
        continue;
      }
      if (!reply.tool) {
        const reason = reply.error ? null : await stopped();
        if (!reason) return reply;
        // The real CLI keeps the model working with the hook's reason as the next message.
        messages.push({ role: 'assistant', content: [{ type: 'text', text: reply.text || '.' }] });
        messages.push({ role: 'user', content: [{ type: 'text', text: 'Stop hook feedback: ' + reason }] });
        continue;
      }
      const { id, name, input } = reply.tool;
      // What it says beside a call is a message of its own, as from the real CLI.
      if (reply.text) out({ type: 'assistant', session_id: session, message: { id: reply.id, role: 'assistant', content: [{ type: 'text', text: reply.text }] } });
      out({ type: 'assistant', session_id: session, message: { id: reply.id, role: 'assistant', content: [{ type: 'tool_use', id, name, input }], usage: tokens } });
      inflight = id;
      // A native command tool runs until the CLI is stopped (its result is then an error); a plain "sleep N" really ends.
      const nap = name === 'Bash' && /^sleep (\\d+)$/.exec(String(input.command || ''));
      const result = nap ? await new Promise((done) => setTimeout(done, Number(nap[1]) * 1000, 'slept')) : name === 'Bash' ? await new Promise(() => { setInterval(() => {}, 1000); }) : await callTool(name, input).catch((error) => 'fake claude: ' + String(error));
      inflight = '';
      out({ type: 'user', session_id: session, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: result }] } });
      messages.push({ role: 'assistant', content: [{ type: 'tool_use', id, name, input }] });
      messages.push({ role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: [{ type: 'text', text: result }] }] });
    }
    return { text: 'fake claude: too many tool calls' };
  };
  const answer = (reply) => {
    if (reply.error) {
      out({ type: 'assistant', session_id: session, error: 'unknown', message: { id: 'msg_' + Date.now(), role: 'assistant', content: [{ type: 'text', text: reply.error }] } });
      out({ type: 'result', subtype: 'success', is_error: true, result: reply.error, session_id: session });
      return;
    }
    out({ type: 'assistant', session_id: session, message: { id: reply.id, role: 'assistant', content: [{ type: 'text', text: reply.text }], usage: tokens } });
    out({ type: 'result', subtype: 'success', is_error: false, result: reply.text, session_id: session, modelUsage: { [at('--model') || 'default']: { contextWindow: 200000 } }, usage: { input_tokens: 50, output_tokens: 12, cache_read_input_tokens: 200, cache_creation_input_tokens: 0 } });
  };
  // As the real CLI (2.1.357): its own command, no model turn and no words of its own.
  const compact = async (message) => {
    out({ type: 'system', subtype: 'status', status: 'compacting', session_id: session });
    await new Promise((done) => setTimeout(done, 1500));
    out({ type: 'system', subtype: 'status', status: null, compact_result: 'success', session_id: session });
    out({ type: 'system', subtype: 'init', session_id: session, model: at('--model') });
    contextTokens = 41000;
    out({ type: 'system', subtype: 'compact_boundary', session_id: session, compact_metadata: { trigger: 'manual', pre_tokens: 210000, post_tokens: 9000 } });
    if (message) out({ ...message, isReplay: true, session_id: session });
    out({ type: 'result', subtype: 'success', is_error: false, num_turns: 0, result: '', session_id: session });
  };
  const startsSlowly = async (text) => {
    if (text.includes(${JSON.stringify(CLAUDE_SLOW_START)})) await new Promise((done) => setTimeout(done, 4000));
  };
  await startsSlowly(prompt);
  if (prompt !== '/compact') out({ type: 'system', subtype: 'init', session_id: session, model: at('--model') });
  if (at('--resume') && fs.existsSync(leftover(session))) {
    // As the real CLI (2.1.354): a command cut off with the last process gets an
    // empty run of its own first, with a result; the prompt is answered later.
    fs.rmSync(leftover(session));
    out({ type: 'system', subtype: 'task_notification', session_id: session, task_id: 'gone', status: 'stopped', reason: 'unfinished_at_resume', summary: "Background shell command didn't finish before the previous session ended" });
    out({ type: 'result', subtype: 'success', is_error: false, num_turns: 0, result: '', session_id: session, origin: { kind: 'task-notification' } });
    await new Promise((done) => setTimeout(done, 3000));
  }
  await listTools();
  const suggest = () => {
    // Asked with --prompt-suggestions, the real CLI predicts the next message after the result.
    if (at('--prompt-suggestions') === 'true') out({ type: 'prompt_suggestion', suggestion: ${JSON.stringify(CLAUDE_SUGGESTION)}, session_id: session });
  };
  /** A command started with run_in_background: its card, then the task the CLI tracks. */
  const background = (taskId, command) => {
    const id = 'toolu_' + taskId + '_' + Date.now();
    out({ type: 'assistant', session_id: session, message: { id: 'msg_' + Date.now(), role: 'assistant', content: [{ type: 'tool_use', id, name: 'Bash', input: { command, run_in_background: true } }] } });
    out({ type: 'system', subtype: 'task_started', session_id: session, task_id: taskId, tool_use_id: id, description: command, is_backgrounded: true, task_type: 'local_bash' });
    out({ type: 'user', session_id: session, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: 'Command running in background with ID: ' + taskId }] } });
  };
  const taskEnded = (taskId, status, summary) => {
    tasks.delete(taskId);
    out({ type: 'system', subtype: 'task_notification', session_id: session, task_id: taskId, status, summary, output_file: '' });
    if (!tasks.size && ended) process.exit(0);
  };
  /** One message, from what it starts in the background to its answer and what follows it. */
  const handle = async (message) => {
    if (message) prompt = textOf(message.message.content);
    note({ read: prompt.slice(-80) });
    if (prompt === '/compact') return compact(message);
    // (A Super agent's report about the thread quotes its message: that starts nothing.)
    if (prompt.includes(${JSON.stringify(CLAUDE_DEV_SERVER)}) && !prompt.includes('ytimesy-child-event:')) {
      // Its own process, never ending; it dies with the CLI's process group.
      const server = require('node:child_process').spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });
      fs.writeFileSync(path.join(process.env.HOME, ${JSON.stringify(CLAUDE_DEV_SERVER_PID_FILE)}), String(server.pid));
      background('dev1', 'npm run dev');
      tasks.add('dev1');
      control = (event) => {
        if (event.request.subtype !== 'stop_task' || event.request.task_id !== 'dev1') return;
        server.once('exit', () => taskEnded('dev1', 'stopped', 'npm run dev was stopped'));
        server.kill();
      };
    }
    const leavesTask = prompt.includes(${JSON.stringify(CLAUDE_BACKGROUND_TASK)});
    const asking = prompt;
    if (leavesTask) { background('bg1', 'npm run checks'); tasks.add('bg1'); }
    if (message) out({ ...message, isReplay: true, session_id: session });
    answer(await ask(prompt));
    suggest();
    // As the real CLI does with a task it left running in the background: the
    // first result comes at once, the process stays, and when the task ends the
    // agent answers again (a second result) before the CLI exits. The task's
    // end is the scripted model's answer to "Background task finished: ...".
    if (leavesTask) void (async () => {
      const done = await ask('Background task finished: ' + asking);
      tasks.delete('bg1');
      out({ type: 'system', subtype: 'task_notification', session_id: session, task_id: 'bg1', status: 'completed', summary: 'npm run checks completed (exit code 0)', output_file: '' });
      out({ type: 'system', subtype: 'init', session_id: session, model: at('--model') });
      answer(done);
      if (ended) process.exit(0);
    })();
  };
  await handle(first);
  // A stream-json CLI answers each further message until its stdin ends.
  if (streaming) for (;;) {
    while (!waiting.length && !ended) await new Promise((done) => { wakeUp = done; });
    const message = waiting.shift();
    if (!message) break;
    // Stopped meanwhile, it is this message's turn that ends.
    prompt = textOf(message.message.content);
    await startsSlowly(prompt);
    // Each is a run of its own: it says so, as the first did.
    if (textOf(message.message.content) !== '/compact') out({ type: 'system', subtype: 'init', session_id: session, model: at('--model') });
    await handle(message);
  }
  if (streaming && !tasks.size) process.exit(0);
};
`;
}
export type Project = {
	id: string;
	name: string;
	y2ChatId?: string;
	folder?: string;
	superAgents?: {
		id: string;
		name: string | null;
		role: string | null;
		rank: number;
		askFirst: boolean;
	}[];
};
/** One stored quiet failure, as the journeys read it from the stack's database. */
export type QuietFailureRow = {
	kind: string;
	control: string;
	field: string | null;
	error_class: string | null;
	build: string;
	client: string;
	client_version: string | null;
	route_kind: string;
	reporter: string;
};
export type SuperAgentRow = {
	chatId: string | null;
	projectId: string | null;
	text: string;
	pending: boolean;
};

/** A chat is open, and not the one at `before` (null: any). */
const openedAfter = (before: string | null) =>
	`location.pathname.includes('/thread/') && location.pathname !== ${JSON.stringify(before)}`;

/** One run of the app for one journey: its own profile, HOME, folders and model. */
export class Desktop {
	readonly model = new ScriptedModel();
	readonly dir: string;
	readonly home: string;
	readonly profile: string;
	private readonly sessionsHome: string;
	private app?: Launched;
	/** What the journey is at, for one that hangs. */
	step = "before the app's start";
	/** The app's remote-debugging port (for reading a sandboxed frame's own target). */
	get debugPort() {
		return this.app?.port;
	}
	private cdp?: Cdp;
	private modelUrl = "";
	/** The fake Claude Code CLI, when the journey asked for one. */
	private claudeBin = "";
	/** The journey's repositories by name. */
	readonly repos: Record<string, string> = {};
	/** Uncaught page errors, those while the page loads included (a React hydration error is one). */
	readonly pageErrors: string[] = [];
	/** The page's console lines (`[local-send] ...`), for a journey that asserts why a send went the server's way. */
	readonly consoleLines: string[] = [];
	/** Toasts of the pages before the last reload or restart. */
	private readonly earlierToasts: { type: string; text: string }[] = [];
	/** Each chat's composer model at every open (the invariant: one model per chat). */
	readonly models = new Map<string, string[]>();
	readonly placeMismatches: string[] = [];

	private constructor(
		readonly context: E2eContext,
		readonly name: string,
		private options: DesktopOptions,
	) {
		this.dir = join(context.root, "journeys", name);
		rmSync(this.dir, { recursive: true, force: true });
		this.home = join(this.dir, "home");
		this.profile = join(this.dir, "profile");
		mkdirSync(this.home, { recursive: true });
		writeFileSync(join(this.home, ".gitconfig"), "");
		if (options.firstLaunch) mkdirSync(this.profile, { recursive: true });
		else copyProfile(context.baseProfile, this.profile);
		for (const name of options.repos ?? [])
			this.repos[name] = this.makeRepo(name);
		this.sessionsHome = join(this.dir, "sessions-home");
		mkdirSync(this.sessionsHome, { recursive: true });
		for (const session of options.sessions ?? []) {
			const cwd = this.repos[session.repo];
			if (!cwd)
				throw new Error(
					`No repository ${session.repo} for session ${session.id}`,
				);
			const records = JSON.parse(
				JSON.stringify(claude21Records(cwd))
					.replaceAll("fix the parser please", session.firstMessage)
					.replaceAll("Parser fix", session.firstMessage),
			) as { sessionId?: string }[];
			for (const record of records)
				if (record.sessionId) record.sessionId = session.id;
			const file = writeJsonl(
				claudeFile(this.sessionsHome, cwd, session.id),
				records,
			);
			setMtime(file, Date.now() - 3_600_000);
		}
	}

	/** A copy of the paired profile with its own folders and model; `start()` runs the app on it. */
	static async create(
		context: E2eContext,
		name: string,
		options: DesktopOptions = {},
	) {
		const desktop = new Desktop(context, name, options);
		desktop.modelUrl = await desktop.model.start();
		if (options.grok === "plan") {
			mkdirSync(join(desktop.home, ".grok"), { recursive: true });
			writeFileSync(
				join(desktop.home, ".grok", "auth.json"),
				JSON.stringify({
					"https://auth.x.ai::e2e": {
						auth_mode: "oidc",
						key: "e2e-grok-access",
						refresh_token: "e2e-grok-refresh",
						expires_at: new Date(Date.now() + 30 * 86_400_000).toISOString(),
						oidc_issuer: "https://auth.x.ai/oauth2",
					},
				}),
			);
		}
		if (options.codexCli) {
			const token = (exp: number) => {
				const part = (value: object) =>
					Buffer.from(JSON.stringify(value)).toString("base64url");
				return `${part({ alg: "none" })}.${part({
					exp: Math.floor(exp / 1000),
					"https://api.openai.com/auth": {
						chatgpt_account_id: "acct-e2e",
						chatgpt_plan_type: "plus",
					},
				})}.sig`;
			};
			const access = token(Date.now() + 30 * 86_400_000);
			mkdirSync(join(desktop.home, ".codex"), { recursive: true });
			writeFileSync(
				join(desktop.home, ".codex", "auth.json"),
				JSON.stringify({
					auth_mode: "chatgpt",
					OPENAI_API_KEY: null,
					tokens: {
						id_token: access,
						access_token: access,
						refresh_token: "e2e-refresh",
						account_id: "acct-e2e",
					},
					last_refresh: new Date().toISOString(),
				}),
			);
		}
		if (options.realCodex) {
			mkdirSync(join(desktop.home, ".codex"), { recursive: true });
			symlinkSync(
				join(homedir(), ".codex", "auth.json"),
				join(desktop.home, ".codex", "auth.json"),
			);
		}
		if (options.realClaude) {
			// The CLI alone gets the person's real HOME, where it finds its login (a throwaway HOME signs it out).
			desktop.claudeBin = join(desktop.dir, "bin", "claude");
			mkdirSync(join(desktop.dir, "bin"), { recursive: true });
			writeFileSync(
				desktop.claudeBin,
				`#!/bin/sh\nHOME=${JSON.stringify(homedir())} exec ${JSON.stringify(options.realClaude)} "$@"\n`,
				{ mode: 0o755 },
			);
		} else if (options.claudeCode) {
			desktop.claudeBin = join(desktop.dir, "bin", "claude");
			mkdirSync(join(desktop.dir, "bin"), { recursive: true });
			writeFileSync(desktop.claudeBin, fakeClaudeCli(desktop.modelUrl), {
				mode: 0o755,
			});
		}
		return desktop;
	}

	/** Starts the app and waits until a person could use it. */
	async start() {
		await this.launch();
		this.step = "the journey's own steps";
	}

	/** Every address the app handed to the browser, one per line (the dev hook writes it). */
	get openedLinksFile() {
		return join(this.dir, "opened-links");
	}
	/** While this file exists the app's hand-off to the browser is refused. */
	get refuseLinksFile() {
		return join(this.dir, "refuse-links");
	}

	get c() {
		if (!this.cdp) throw new Error("The app is not running");
		return this.cdp;
	}

	/** What the app printed, over every start of this journey. */
	private get appLog() {
		return join(this.dir, "app.log");
	}

	private slowAppOption() {
		const file = join(this.dir, "hold-sends.cjs");
		writeFileSync(file, HOLD_SENDS_CODE);
		return `--require=${JSON.stringify(file)}`;
	}
	private async launch() {
		const first = this.options.firstLaunch;
		const context = first?.origin
			? { ...this.context, origin: first.origin }
			: this.context;
		this.step = "starting the app's process";
		this.app = await launchApp(context, {
			profile: this.profile,
			home: this.home,
			logFile: this.appLog,
			modelUrl: this.modelUrl,
			env: {
				...(this.options.slowApp ? { NODE_OPTIONS: this.slowAppOption() } : {}),
				YTIMESY_AGENT_SESSIONS_HOME: this.sessionsHome,
				// While this file exists the page's sends are not handed to the runner (holdSends).
				YTIMESY_DEV_HOLD_SENDS_FILE: join(this.dir, "hold-sends"),
				// While this file exists it is what the app reads of this computer's memory.
				YTIMESY_DEV_MEMORY_LOAD_FILE: join(this.dir, "memory-load"),
				// Links go to this file, not to a browser on the screen; while the second file exists the hand-off is refused.
				YTIMESY_DEV_OPEN_LOG: this.openedLinksFile,
				YTIMESY_DEV_OPEN_FAIL: this.refuseLinksFile,
				...(this.claudeBin ? { YTIMESY_CLAUDE_BIN: this.claudeBin } : {}),
				...(this.options.codexCli
					? { YTIMESY_DEV_CODEX_BACKEND: this.model.codexBackend }
					: {}),
				...(this.options.grok
					? { YTIMESY_DEV_XAI_BACKEND: this.model.xaiBackend }
					: {}),
				GIT_CONFIG_GLOBAL: join(this.home, ".gitconfig"),
				...this.options.env?.(this.dir),
				// The "Open a folder" dialog is answered with the first repository
				// (development hook; an installed app has no such hook).
				...(this.options.repos?.[0]
					? {
							YTIMESY_DEV_ADD_FOLDER: this.repos[
								this.options.repos[0]
							] as string,
						}
					: {}),
			},
		});
		this.watchForCrash(this.app);
		this.step = "the app's first page (its debugger)";
		if (first) {
			const target = await pageTarget(this.app.port, 90_000);
			this.cdp = await Cdp.connect(target.webSocketDebuggerUrl);
			await this.cdp.send("Runtime.enable");
			await first.early(this.cdp);
		} else this.cdp = await attach(this.context, this.app);
		this.cdp.on("Runtime.exceptionThrown", (p) => {
			this.pageErrors.push(
				String(
					p.exceptionDetails?.exception?.description ??
						p.exceptionDetails?.text ??
						"",
				).slice(0, 300),
			);
		});
		this.cdp.on("Runtime.consoleAPICalled", (p) => {
			const line = ((p.args ?? []) as { value?: unknown }[])
				.map((a) => String(a.value ?? ""))
				.join(" ");
			if (line.startsWith("[local-send]")) this.consoleLines.push(line);
			// The components around a redrawn element, beside React's error #418.
			if (line.startsWith("[redraw]")) this.pageErrors.push(line);
		});
		this.step = "the first calls to the app's page";
		// Every toast the page shows, kept after it fades (the browser's recorder, web.ts).
		await this.cdp.send("Page.addScriptToEvaluateOnNewDocument", {
			source: TOAST_RECORDER,
		});
		await this.cdp.eval(TOAST_RECORDER, false).catch(() => undefined);
		await this.ready();
	}

	/** Every toast the app's page showed so far (kept across reloads and restarts). */
	async toasts() {
		const now = this.cdp
			? ((await this.c
					.eval<{ type: string; text: string }[] | null>(
						"window.__e2eToasts ?? []",
						false,
					)
					.catch(() => [])) ?? [])
			: [];
		return [...this.earlierToasts, ...now];
	}
	private async keepToasts() {
		const now = await this.toasts();
		this.earlierToasts.splice(0, this.earlierToasts.length, ...now);
	}

	/**
	 * The invariants every journey ends on (after its own checks): (b) each
	 * chat's composer showed one model on every open, (c) no error toast, and
	 * (d) no uncaught page error after load. (a), a chat's row mark against its
	 * place toggle, is read at each open and fails here too.
	 */
	async checkInvariants() {
		const expected = this.options.expectedToasts ?? [];
		const toasts = (await this.toasts())
			.filter(
				(toast) => toast.type === "error" || PROBLEM_TOAST.test(toast.text),
			)
			.map((toast) => toast.text)
			.filter((text) => !expected.some((pattern) => pattern.test(text)));
		const problems = {
			toasts,
			pageErrors: [...this.pageErrors],
			models: modelDrift(this.models),
			places: [...this.placeMismatches],
		};
		if (
			problems.toasts.length ||
			problems.pageErrors.length ||
			problems.models.length ||
			problems.places.length
		)
			throw new Error(
				`Something went wrong in the app (shared invariants): ${JSON.stringify(problems)}`,
			);
	}

	/** The page is loaded, its composer shows and the chat store is open. */
	async ready() {
		const first = this.options.firstLaunch;
		if (first) {
			await must(this.c, first.settled, "the first page to settle", 90_000);
			await delay(1500);
			return;
		}
		this.step = "the composer on the app's page";
		await must(this.c, COMPOSER, "the composer", 90_000);
		this.step = "the app's chat store to open";
		await storeOpen(this.c);
		// The page can be replaced just as start() installs the recorder, and then
		// has none: seen on Linux in 11 of 450 starts, with the toast on screen.
		await this.c.eval(TOAST_RECORDER, false);
		await this.recordErrorToasts();
		await delay(1500);
	}

	/** Every error toast the page shows from now on, even one that leaves again (window.__e2eErrorToasts). */
	private async recordErrorToasts() {
		await this.c.eval(
			`(() => {
				if (window.__e2eErrorToasts) return;
				window.__e2eErrorToasts = [];
				const seen = new WeakSet();
				const look = () => {
					for (const toast of document.querySelectorAll('[data-sonner-toast][data-type="error"]')) {
						if (seen.has(toast)) continue;
						seen.add(toast);
						window.__e2eErrorToasts.push(toast.innerText.trim().slice(0, 200));
					}
				};
				new MutationObserver(look).observe(document.body, { childList: true, subtree: true });
				look();
			})()`,
			false,
		);
	}

	/** The error toasts shown since the page loaded, and the page's uncaught errors. */
	async problems() {
		const toasts = await this.c
			.eval<string[]>("window.__e2eErrorToasts ?? []", false)
			.catch(() => [] as string[]);
		return { toasts, pageErrors: [...this.pageErrors] };
	}

	/** A git repository in this journey's folder, as a person's project. */
	private makeRepo(name: string) {
		const dir = join(this.dir, "code", name);
		mkdirSync(dir, { recursive: true });
		const git = (...args: string[]) =>
			execFileSync("git", args, {
				cwd: dir,
				env: {
					...process.env,
					HOME: this.home,
					GIT_CONFIG_GLOBAL: join(this.home, ".gitconfig"),
					GIT_AUTHOR_NAME: "E2E",
					GIT_AUTHOR_EMAIL: "e2e@example.com",
					GIT_COMMITTER_NAME: "E2E",
					GIT_COMMITTER_EMAIL: "e2e@example.com",
				},
				stdio: "ignore",
			});
		git("init", "--quiet", "-b", "main");
		writeFileSync(join(dir, "README.md"), `# ${name}\n`);
		git("add", ".");
		git("commit", "--quiet", "-m", "first");
		return dir;
	}

	// ---- sidebar ----

	async openSidebar() {
		await this.c.eval(
			`(() => { if (document.documentElement.dataset.sidebar !== 'open') document.querySelector('.left-sidebar-toggle')?.click(); })()`,
			false,
		);
		await waitFor(
			this.c,
			`document.querySelector('.sidebar-section-add')`,
			10_000,
		);
	}

	/** The Threads list as a person sees it: each group's chat ids, in order. */
	async sidebarGroups() {
		await this.openSidebar();
		return this.c.eval<Record<string, string[]>>(
			`Object.fromEntries([...document.querySelectorAll('.sidebar-thread-group[data-group-name]')].map(g => [g.getAttribute('data-group-name'), [...g.querySelectorAll('li.sidebar-chat-row[data-chat-id]')].map(r => r.getAttribute('data-chat-id'))]))`,
			false,
		);
	}
	/** The group a chat is listed under ("working", "done", "needs-you", ...), or null. */
	async groupOf(chatId: string) {
		const groups = await this.sidebarGroups();
		for (const [group, ids] of Object.entries(groups))
			if (ids.includes(chatId)) return group;
		return null;
	}

	/**
	 * Records, in the page, every change of the group a chat's row is listed
	 * under (read every 40 ms), so a flash of another group between two reads
	 * of the journey is still seen. `groups()` is the list so far: [time ms, group or null].
	 */
	async watchGroup(chatId: string) {
		const id = JSON.stringify(chatId);
		await this.c.eval(
			`(() => { const id = ${id}; const all = (window.__groupLog ??= {}); if (all[id]) return; const log = (all[id] = []); let last; setInterval(() => { let g = null; for (const grp of document.querySelectorAll('.sidebar-thread-group[data-group-name]')) if ([...grp.querySelectorAll('li.sidebar-chat-row[data-chat-id]')].some((r) => r.getAttribute('data-chat-id') === id)) g = grp.getAttribute('data-group-name'); if (g !== last) { last = g; log.push([Math.round(performance.now()), g]); } }, 40); })()`,
			false,
		);
		return {
			groups: () =>
				this.c.eval<[number, string | null][]>(
					`window.__groupLog?.[${id}] ?? []`,
					false,
				),
		};
	}

	/** Waits until a chat is listed under a group (the page shows what the app's store already holds a moment later). */
	async waitForGroup(chatId: string, group: string, timeoutMs = 15_000) {
		const end = Date.now() + timeoutMs;
		let seen: string | null = null;
		for (;;) {
			seen = await this.groupOf(chatId);
			if (seen === group) return;
			if (Date.now() > end)
				throw new Error(
					`Chat ${chatId} was never listed under "${group}" (last: ${seen ?? "not listed"})`,
				);
			await delay(100);
		}
	}

	/** A thread row of the sidebar as a person sees it (the same read as the browser's, web.ts). */
	async row(chatId: string, timeoutMs = 20_000) {
		await this.openSidebar();
		const end = Date.now() + timeoutMs;
		for (;;) {
			const row = await this.c
				.eval<SidebarRow | null>(SIDEBAR_ROW(chatId), false)
				.catch(() => null);
			if (row || Date.now() > end) return row;
			await delay(300);
		}
	}

	/** The id of the thread the sidebar lists with this title. */
	async threadByTitle(title: string) {
		await this.openSidebar();
		const listed = () =>
			this.c.eval<string | null>(
				`[...document.querySelectorAll('li.sidebar-chat-row[data-chat-id]')].find(r => r.querySelector('.sidebar-chat-title')?.textContent.trim() === ${JSON.stringify(title)})?.getAttribute('data-chat-id') ?? null`,
				false,
			);
		let id = await listed();
		// Chats that earlier journeys finished push an older one into the folded
		// Settled group: a person opens it.
		if (
			!id &&
			(await this.c.eval<boolean>(
				`(() => { const folded = document.querySelector('.sidebar-settled-toggle[aria-expanded="false"]'); folded?.click(); return Boolean(folded); })()`,
				false,
			))
		) {
			const end = Date.now() + 5_000;
			while (!id && Date.now() < end) {
				await delay(100);
				id = await listed();
			}
		}
		if (!id) throw new Error(`No thread "${title}" in the sidebar`);
		return id;
	}

	/** The Super agent rows of the sidebar. */
	async superAgentRows() {
		await this.openSidebar();
		return this.c.eval<SuperAgentRow[]>(
			`[...document.querySelectorAll('.sidebar-y2-row')].map(r => ({ chatId: r.getAttribute('data-chat-id'), projectId: r.getAttribute('data-project-id'), text: r.textContent.trim().slice(0, 120), pending: r.getAttribute('data-pending') === 'true' }))`,
			false,
		);
	}

	/**
	 * Rests the pointer on a chat's sidebar row, as a person does, and reads the
	 * card that opens beside it (after THREAD_CARD_OPEN_DELAY_MS): the card's
	 * facts by label, and the model row's mark and full id.
	 */
	async hoverThreadCard(chatId: string) {
		await this.openSidebar();
		const row = `document.querySelector('li.sidebar-chat-row[data-chat-id="${chatId}"]')`;
		await must(this.c, row, `the sidebar row of ${chatId}`, 20_000);
		const at = await this.c.eval<{ x: number; y: number }>(
			`(() => { const r = ${row}; r.scrollIntoView({ block: 'center' }); const b = r.getBoundingClientRect(); return { x: b.x + b.width / 2, y: b.y + b.height / 2 }; })()`,
			false,
		);
		// Off the sidebar first: a list that moved under a resting pointer sends no
		// enter, and an earlier row's card must be gone before reading this one.
		await this.c.send("Input.dispatchMouseEvent", {
			type: "mouseMoved",
			x: at.x + 600,
			y: at.y,
		});
		await must(
			this.c,
			`!document.querySelector('.thread-card')`,
			"the last thread card to close",
			10_000,
		);
		// A small move first, so the pointer enters the row.
		for (const dx of [-6, 0])
			await this.c.send("Input.dispatchMouseEvent", {
				type: "mouseMoved",
				x: at.x + dx,
				y: at.y,
			});
		await must(
			this.c,
			`document.querySelector('.thread-card')`,
			"the thread card",
			15_000,
		);
		return this.c.eval<{
			facts: Record<string, string>;
			modelLogo: boolean;
			modelTitle: string | null;
		}>(
			`(() => {
				const dl = document.querySelector('.thread-card-facts');
				const facts = {};
				if (dl) for (const dt of dl.querySelectorAll('dt')) facts[dt.textContent.trim()] = (dt.nextElementSibling?.textContent || '').trim();
				const logo = dl?.querySelector('.thread-card-model-logo svg, .thread-card-model-logo img');
				return { facts, modelLogo: Boolean(logo), modelTitle: dl?.querySelector('dd span[title]')?.getAttribute('title') ?? null };
			})()`,
			false,
		);
	}

	/** Opens a chat from its sidebar row, as a person clicks it. */
	async openThread(chatId: string) {
		await this.openSidebar();
		const row = `document.querySelector('li.sidebar-chat-row[data-chat-id="${chatId}"] button.sidebar-chat')`;
		// Past the five newest finished chats a row waits under "Settled", which a person opens.
		// Found and clicked in one step: a chat finishing in between moves the row
		// into the folded section, and a click after the look would find nothing.
		await must(
			this.c,
			`(() => { const row = ${row}; if (row) { row.scrollIntoView({ block: 'center' }); row.click(); return true; } document.querySelector('.sidebar-settled > .sidebar-settled-toggle[aria-expanded=false]')?.click(); return null; })()`,
			`the sidebar row of ${chatId}`,
			20_000,
		);
		await must(
			this.c,
			`location.pathname.endsWith(${JSON.stringify(chatId)})`,
			`chat ${chatId} to open`,
			20_000,
		);
		await waitFor(this.c, COMPOSER, 20_000);
		// The chat's view lands and its effects settle.
		await delay(2000);
		await this.noteChat(chatId);
	}

	/** What the shared invariants need of an opened chat: its composer model and where it runs, both ways. */
	private async noteChat(chatId: string) {
		const model = await settledModel(() => this.composerModel());
		if (model)
			this.models.set(chatId, [...(this.models.get(chatId) ?? []), model]);
		const place = await this.placeOf(chatId);
		if (!placeAgrees(place))
			this.placeMismatches.push(notePlaceMismatch("app", chatId, place));
	}

	/** The open chat's row mark and place toggle, once they agree (about 5 s); the last read either way. */
	async placeOf(chatId: string, ms = 5000): Promise<PlaceState> {
		const end = Date.now() + ms;
		for (;;) {
			const place = await this.c
				.eval<PlaceState>(PLACE_STATE(chatId), false)
				.catch(() => ({ mark: null, toggle: null }));
			if (placeAgrees(place) || Date.now() > end) return place;
			await delay(300);
		}
	}

	/** Opens the Super agent of a project from its sidebar row. */
	async openSuperAgent(projectId: string) {
		await this.openSidebar();
		const row = `document.querySelector('.sidebar-y2-row[data-project-id="${projectId}"] button.sidebar-chat')`;
		await must(this.c, row, "the Super agent row", 20_000);
		// Its own chat, not any chat: a thread open before has '/thread/' too.
		const y2 = (await this.projects()).find(
			(project) => project.id === projectId,
		)?.y2ChatId;
		const opened = y2
			? `location.pathname.endsWith(${JSON.stringify(y2)})`
			: `location.pathname.includes('/thread/')`;
		// One click, as a person expects: a row that needs a second click is a bug.
		const before = await this.superAgentRows();
		await this.c.eval(`(${row})?.click()`, false);
		if (!(await waitFor(this.c, opened, 10_000)))
			throw new Error(
				`One click on the Super agent row did not open it (from ${await this.path()}; rows before the click: ${JSON.stringify(before)}; Super agent ${y2 ?? "unknown"})`,
			);
		await waitFor(this.c, COMPOSER, 20_000);
		await delay(1500);
		return this.path();
	}

	// ---- Super agents ----

	/** Types into a field of the page as a person does (focus, select what is there, type). */
	private async typeInto(selector: string, text: string) {
		const field = `document.querySelector(${JSON.stringify(selector)})`;
		await must(this.c, field, selector, 10_000);
		await this.c.eval(`(${field}).focus(); (${field}).select()`, false);
		if (text) await this.c.send("Input.insertText", { text });
		else
			await press(this.c, {
				key: "Backspace",
				code: "Backspace",
				vk: 8,
			});
		await delay(150);
	}

	/** The project's Super agents, as the app's store lists them. */
	async superAgentsOf(projectId: string) {
		return (await this.projects()).find((p) => p.id === projectId)?.superAgents;
	}

	/** The section's "+": a project, then a name and a role. */
	async addSuperAgent(projectId: string, name: string, role: string) {
		await this.openSidebar();
		const add = `document.querySelector('.super-agent-add')`;
		await must(this.c, add, "the + of the Super agent section", 20_000);
		await this.c.eval(`(${add}).click()`, false);
		// The app's own picker (never a browser select): open it, choose the project's row.
		const trigger = `document.querySelector('.super-agent-popover [data-slot="menu-select-trigger"]')`;
		await must(this.c, trigger, "the project picker", 10_000);
		await this.c.eval(`(${trigger}).click()`, false);
		const choice = `document.querySelector('[role="listbox"] [role="option"][data-value=${JSON.stringify(projectId)}]')`;
		await must(this.c, choice, "the project in the picker", 10_000);
		await this.c.eval(`(${choice}).click()`, false);
		await must(
			this.c,
			`!document.querySelector('[role="listbox"]')`,
			"the picker to close",
			10_000,
		);
		await this.typeInto(
			'.super-agent-popover input[name="super-agent-name"]',
			name,
		);
		await this.typeInto(
			'.super-agent-popover input[name="super-agent-role"]',
			role,
		);
		await this.c.eval(
			`document.querySelector('.super-agent-popover button[type="submit"]').click()`,
			false,
		);
		await must(
			this.c,
			`document.querySelector('.sidebar-y2-row[data-agent-name=${JSON.stringify(name)}]')`,
			`the Super agent row "${name}"`,
			20_000,
		);
		// Its popover closes and gives focus back to the + before anything else is opened.
		await must(
			this.c,
			`!document.querySelector('.super-agent-popover')`,
			"the new Super agent's popover to close",
			10_000,
		);
		await delay(500);
		const agent = (await this.superAgentsOf(projectId))?.find(
			(entry) => entry.name === name,
		);
		if (!agent) throw new Error(`The store has no Super agent "${name}"`);
		return agent;
	}

	/** Archives a Super agent from its row's Archive action; waits for the row to leave. */
	async archiveSuperAgent(chatId: string) {
		await this.openSidebar();
		const button = `document.querySelector('.sidebar-y2-row[data-chat-id="${chatId}"] .sidebar-chat-archive')`;
		await must(this.c, button, "the row's Archive action", 20_000);
		await this.c.eval(`(${button}).click()`, false);
		await must(
			this.c,
			`!document.querySelector('.sidebar-y2-row[data-chat-id="${chatId}"]')`,
			"the archived Super agent's row to leave",
			20_000,
		);
	}

	/** Presses Undo on the toast an archive leaves. */
	async undoToast() {
		const undo = `[...document.querySelectorAll('[data-sonner-toast] button')].find((b) => b.textContent.trim() === 'Undo')`;
		await must(this.c, undo, "the Undo on the archive toast", 10_000);
		await this.c.eval(`(${undo}).click()`, false);
	}

	/** Opens a Super agent's settings from its row and saves a new name and role. */
	async editSuperAgent(
		label: string,
		change: { name?: string; role?: string },
	) {
		await this.openSidebar();
		const button = `document.querySelector('[aria-label=${JSON.stringify(`Settings of ${label}`)}]')`;
		await must(this.c, button, `the settings of ${label}`, 20_000);
		await this.c.eval(`(${button}).click()`, false);
		if (change.name !== undefined)
			await this.typeInto(
				'.super-agent-popover input[name="super-agent-name"]',
				change.name,
			);
		if (change.role !== undefined)
			await this.typeInto(
				'.super-agent-popover input[name="super-agent-role"]',
				change.role,
			);
		await this.c.eval(
			`document.querySelector('.super-agent-popover button[type="submit"]').click()`,
			false,
		);
		await must(
			this.c,
			`!document.querySelector('.super-agent-popover')`,
			"the settings to close",
			15_000,
		);
	}

	/** Turns a Super agent's "Ask me first" on or off from its settings. */
	async setAskFirst(label: string, on: boolean) {
		await this.openSidebar();
		const button = `document.querySelector('[aria-label=${JSON.stringify(`Settings of ${label}`)}]')`;
		await must(this.c, button, `the settings of ${label}`, 20_000);
		await this.c.eval(`(${button}).click()`, false);
		const toggle = `document.querySelector('.super-agent-popover [role="switch"]')`;
		await must(this.c, toggle, "the Ask me first switch", 10_000);
		if (
			(await this.c.eval<string>(
				`(${toggle}).getAttribute('aria-checked')`,
				false,
			)) !== String(on)
		)
			await this.c.eval(`(${toggle}).click()`, false);
		await must(
			this.c,
			`(${toggle})?.getAttribute('aria-checked') === ${JSON.stringify(String(on))}`,
			"the switch to move",
			10_000,
		);
		await delay(500);
		await pressEscape(this.c);
		await delay(300);
	}

	/** Opens a Super agent's chat from its row (by its chat id). */
	async openSuperAgentChat(chatId: string) {
		await this.openSidebar();
		const row = `document.querySelector('.sidebar-y2-row[data-chat-id="${chatId}"] button.sidebar-chat')`;
		await must(this.c, row, `the Super agent row ${chatId}`, 20_000);
		await this.c.eval(`(${row}).click()`, false);
		await must(
			this.c,
			`location.pathname.endsWith(${JSON.stringify(chatId)})`,
			`the Super agent ${chatId} to open`,
			20_000,
		);
		await waitFor(this.c, COMPOSER, 20_000);
		await delay(1500);
	}

	// ---- projects and chats ----

	/** "Open a folder" from the new chat's project picker; the dialog answers with the first repository. */
	async addProjectFromFolder() {
		const folder = this.options.repos?.[0];
		if (!folder) throw new Error("This journey has no repository to open");
		const before = await this.projects();
		// The sidebar's "New project", then "Open a folder on this computer".
		await this.openSidebar();
		await this.c.eval(
			`document.querySelector('.sidebar-new-project')?.click()`,
			false,
		);
		await must(
			this.c,
			`document.querySelector('.open-folder')?.getClientRects().length`,
			`"Open a folder"`,
			20_000,
		);
		await this.c.eval(`document.querySelector('.open-folder')?.click()`, false);
		for (let i = 0; i < 60; i++) {
			const now = await this.projects();
			const added = now.find((p) => !before.some((b) => b.id === p.id));
			if (added) return added;
			await delay(500);
		}
		throw new Error(`No project was made for ${folder}`);
	}

	/** This computer's projects, as the app's store lists them. */
	projects() {
		return this.c
			.eval<{ projects: Project[] }>("window.ytimesyDesktop.chats.projects()")
			.then((r) => r.projects ?? []);
	}

	/** The app's own list of chats (id, title, state, project). */
	chats() {
		return this.c.eval<
			{
				id: string;
				title: string | null;
				state: string;
				projectId?: string;
				role?: string;
				folder?: string | null;
			}[]
		>(
			`window.ytimesyDesktop.chats.list().then(l => (l.chats || []).map(x => ({ id: x.id, title: x.title ?? null, state: x.state, projectId: x.projectId, role: x.role, folder: x.folder ?? null })))`,
		);
	}

	/**
	 * The open chat's address, or null when that chat holds no message: New chat
	 * opens an empty chat again (one an earlier journey left, say) instead of
	 * making another, so the address may stay the same.
	 */
	private async unlessEmpty() {
		return (await this.history()).length ? this.path() : null;
	}

	/** A new chat from the sidebar's +, on this computer, with a model of the fake key, then a first message. */
	async startChat(
		text: string,
		options: {
			model?: number;
			folder?: string;
			source?: string;
			/** The first message is sent with the send timer on (`timedSend`); its timings are returned. */
			timed?: boolean;
		} = {},
	) {
		await this.openSidebar();
		const before = await this.unlessEmpty();
		await this.c.eval(
			`document.querySelector('.sidebar-section-add')?.click()`,
			false,
		);
		await must(this.c, COMPOSER, "the new chat's composer", 20_000);
		await delay(600);
		await this.onThisComputer();
		await this.inFolder(options.folder ?? this.options.repos?.[0]);
		const model = await this.pickModel(options.model ?? 0, options.source);
		let timing: SendTiming | null = null;
		if (options.timed) timing = await this.timedSend(text);
		else await this.send(text);
		await must(this.c, openedAfter(before), "the new chat to open", 30_000);
		return {
			chatId: (await this.path()).split("/thread/")[1] ?? "",
			model,
			timing,
		};
	}

	/**
	 * A new chat in a folder added from the composer's folder picker ("Add
	 * project folder…", answered with the first repository), then a first message.
	 */
	async startChatInAddedFolder(
		text: string,
		options: {
			model?: number;
			/** The model whose label has these words, instead of a position. */
			modelNamed?: string;
			source?: string;
			noWait?: boolean;
			raw?: boolean;
			/** Presses Enter another way (answerOnEnter). */
			enter?: () => Promise<void>;
			/** Called once the new chat's composer is there, before anything is chosen in it. */
			opened?: () => Promise<void>;
			/** Called once the place, the folder and the model are chosen, before anything is typed. */
			picked?: () => Promise<void>;
		} = {},
	) {
		const name = this.options.repos?.[0];
		if (!name) throw new Error("This journey has no repository to add");
		await this.openSidebar();
		const before = await this.unlessEmpty();
		await this.c.eval(
			`document.querySelector('.sidebar-section-add')?.click()`,
			false,
		);
		await must(this.c, COMPOSER, "the new chat's composer", 20_000);
		await delay(600);
		await options.opened?.();
		await this.onThisComputer();
		const chip = `document.querySelector('[data-kind=local-folder] [aria-label="Project folder"]')`;
		await must(this.c, chip, "the composer's folder picker", 15_000);
		if (!(await this.chipText(chip)).includes(name)) {
			await this.clickChip(chip);
			const add = `[...document.querySelectorAll('[role=option]')].find(e => e.textContent.includes('Add project folder'))`;
			await must(this.c, add, `"Add project folder…"`, 10_000);
			await this.c.eval(`${add}.click()`, false);
			await must(
				this.c,
				`${chip}?.textContent.includes(${JSON.stringify(name)})`,
				`the folder ${name} chosen`,
				15_000,
			);
		}
		const model = await this.pickModel(
			options.modelNamed ?? options.model ?? 0,
			options.source,
		);
		await options.picked?.();
		if (options.raw) {
			// The first Enter, and on at once: nothing waits for the message to show.
			this.model.sent.add(text);
			await this.c.eval(`${COMPOSER}.focus(); ${COMPOSER}.select()`, false);
			await this.c.send("Input.insertText", { text });
			await delay(150);
			await press(this.c, { key: "Enter", code: "Enter", vk: 13 });
			return { chatId: "", model };
		}
		await this.send(text, options.enter);
		// A journey that acts again straight after the send (no wait for the chat to open).
		if (options.noWait) return { chatId: "", model };
		await must(this.c, openedAfter(before), "the new chat to open", 30_000);
		return { chatId: (await this.path()).split("/thread/")[1] ?? "", model };
	}

	// The composer redraws as a new chat settles, so a chip seen a moment ago can
	// be gone: each of these finds it and uses it in one step.
	private async chipText(chip: string) {
		await must(this.c, chip, "the composer's folder picker", 10_000);
		return this.c.eval<string>(`${chip}?.textContent ?? ''`, false);
	}
	private async clickChip(chip: string) {
		await must(
			this.c,
			`((e) => Boolean(e) && (e.click(), true))(${chip})`,
			"the composer's folder picker",
			10_000,
		);
	}

	/** The new chat's project folder: chosen in the composer's folder picker when it shows another. */
	private async inFolder(name: string | undefined) {
		const chip = `document.querySelector('[data-kind=local-folder] [aria-label="Project folder"]')`;
		if (!name || !(await waitFor(this.c, chip, 5000))) return;
		if ((await this.chipText(chip)).includes(name)) return;
		await this.clickChip(chip);
		const option = `[...document.querySelectorAll('[role=option]')].find(e => e.textContent.trim() === ${JSON.stringify(name)})`;
		await must(this.c, option, `the folder ${name} in the picker`, 10_000);
		await this.c.eval(`${option}.click()`, false);
		await delay(400);
	}

	private async onThisComputer() {
		const place = await this.c.eval<string>(
			`document.querySelector('[data-kind=where-it-runs] button')?.textContent ?? ''`,
			false,
		);
		if (!place || place.includes("This computer")) return;
		await this.c.eval(
			`document.querySelector('[data-kind=where-it-runs] button')?.click()`,
			false,
		);
		await must(
			this.c,
			`[...document.querySelectorAll('[role=option]')].some(e => e.textContent.includes('This computer'))`,
			`the "This computer" choice`,
			10_000,
		);
		await this.c.eval(
			`[...document.querySelectorAll('[role=option]')].find(e => e.textContent.includes('This computer'))?.click()`,
			false,
		);
		await delay(400);
	}

	/** The models the picker offers for the fake key (not a plan login): their labels. */
	async modelChoices() {
		await this.openModelPicker();
		const labels = await this.c.eval<string[]>(
			`${KEY_MODELS}.map(e => e.title.split(' · ')[0].trim())`,
			false,
		);
		await pressEscape(this.c);
		await delay(300);
		return labels;
	}
	private async openModelPicker(source = "anthropic", timeoutMs = 15_000) {
		await must(
			this.c,
			`document.querySelector('#session-harness-select')`,
			"the model picker",
			20_000,
		);
		await this.c.eval(
			`document.querySelector('#session-harness-select').click()`,
			false,
		);
		// The picker opens on the chosen model's source. Opened before this
		// computer's logins were read, that is another source, and it stays on it:
		// a person then clicks the source they want, and so does this.
		await must(
			this.c,
			`(() => { if (${sourceModels(source)}.length) return true; const tab = document.querySelector('[data-provider-section="${source}"]:not([data-locked])'); if (tab && tab.getAttribute('aria-pressed') !== 'true') tab.click(); return false; })()`,
			`the ${source} models in the picker`,
			timeoutMs,
		);
	}
	/** Picks the n-th model (or the one named so) of the fake key in the composer's model picker; returns its label. */
	async pickModel(index: number | string, source = "anthropic") {
		// A new project's first moments (its Super agent starting, the computer's
		// models read again) re-render the composer, and an open picker can close
		// or empty under the click: it is opened again, three times at most.
		let label = "";
		for (let attempt = 0; attempt < 3 && !label; attempt++) {
			if (attempt > 0) {
				await pressEscape(this.c);
				await delay(1000);
			}
			try {
				await this.openModelPicker(source, attempt < 2 ? 8_000 : 15_000);
			} catch (error) {
				if (attempt === 2) throw error;
				continue;
			}
			label = await this.c.eval<string>(
				`(() => { const all = ${sourceModels(source)}; const o = ${typeof index === "number" ? `all[${index}]` : `all.find((e) => e.title.includes(${JSON.stringify(index)}))`}; if (!o) return ''; o.click(); return o.title.split(' · ')[0].trim(); })()`,
				false,
			);
		}
		if (!label)
			throw new Error(
				`The model picker has no model ${index} for the key: ${await this.c.eval<string>(
					`[...document.querySelectorAll('[data-local-source]')].map(e => e.getAttribute('data-local-source') + ':' + e.querySelectorAll('[data-model-option]').length).join(', ') || 'no sources shown'`,
					false,
				)}`,
			);
		// The person changed this chat's model: its earlier opens no longer count.
		const open = (await this.path()).split("/thread/")[1];
		if (open) this.models.delete(open);
		await delay(300);
		await pressEscape(this.c);
		await delay(400);
		return label;
	}
	/** The model the composer shows for the open chat. */
	composerModel() {
		return this.c.eval<string>(
			`(document.querySelector('#session-harness-select')?.textContent || '').trim()`,
			false,
		);
	}

	/** Types into the composer without sending. */
	async typeInComposer(text: string) {
		// The composer redraws as a chat settles (as in send): type again until it holds the text.
		for (let attempt = 0; attempt < 8; attempt++) {
			try {
				await must(this.c, COMPOSER, "the composer", 15_000);
				await this.c.eval(`${COMPOSER}.focus(); ${COMPOSER}.select()`, false);
				await this.c.send("Input.insertText", { text });
				await delay(400);
				if ((await this.c.eval<string>(`${COMPOSER}.value`, false)) === text)
					return;
			} catch {
				await delay(400);
			}
		}
		throw new Error(`Could not type "${text}"`);
	}
	/** What the composer holds now. */
	composerText() {
		return this.c.eval<string>(`${COMPOSER}?.value ?? ''`, false);
	}
	/** Clicks a sidebar row and returns at once (no settling), as a person does. */
	async clickThread(chatId: string) {
		const row = `document.querySelector('li.sidebar-chat-row[data-chat-id="${chatId}"] button.sidebar-chat')`;
		await must(this.c, row, `the sidebar row of ${chatId}`, 20_000);
		await this.c.eval(`(${row}).click()`, false);
	}

	/** Types a message into the composer and presses Enter. */
	async send(
		text: string,
		enter = () => press(this.c, { key: "Enter", code: "Enter", vk: 13 }),
	) {
		this.model.sent.add(text);
		for (let attempt = 0; attempt < 8; attempt++) {
			try {
				await must(this.c, COMPOSER, "the composer", 15_000);
				await this.c.eval(`${COMPOSER}.focus()`, false);
				if ((await this.c.eval<string>(`${COMPOSER}.value`, false)) !== text) {
					await this.c.eval(`${COMPOSER}.select()`, false);
					await this.c.send("Input.insertText", { text });
					await delay(250);
					if ((await this.c.eval<string>(`${COMPOSER}.value`, false)) !== text)
						continue;
				}
				const at = Date.now();
				const look = () => this.c.eval<string>(`JSON.stringify({value: ${COMPOSER}?.value, focused: document.activeElement === ${COMPOSER}, active: document.activeElement?.outerHTML.slice(0,160), disabled: ${COMPOSER}?.disabled, readOnly: ${COMPOSER}?.readOnly, rows: [...document.querySelectorAll('button[aria-label="Send queued message"]')].length, log: (window.__keys||[]).slice(-12)})`, false).catch((e) => String(e));
				await this.c.eval(`if(!window.__keys){window.__keys=[];const t0=performance.now();for(const k of ["keydown","input","submit","focusin","focusout"])addEventListener(k,(e)=>window.__keys.push([Math.round(performance.now()),k,e.key||"",e.target.tagName,e.defaultPrevented]),true);addEventListener("keydown",(e)=>{const x=e;setTimeout(()=>window.__keys.push([Math.round(performance.now()),"after",x.key,x.defaultPrevented]),0)},true);}`, false);
				const before = await look();
				await this.c.eval(`(()=>{const t0=performance.now();let last="",prev=t0;window.__trace=[];clearInterval(window.__sampler);window.__sampler=setInterval(()=>{const now=performance.now();if(now-prev>300)window.__trace.push([Math.round(prev-t0),"STALL",Math.round(now-prev)]);prev=now;const c=${COMPOSER};const state=JSON.stringify([c&&c.value,c&&c.getAttribute("aria-busy"),document.activeElement===c,document.querySelector('#session-harness-select')?.textContent?.trim(),[...document.querySelectorAll('[data-queued]')].map((e)=>e.innerText.replace(/\\s+/g," ")),[...document.querySelectorAll('[role=alert],[role=status]')].map((e)=>e.textContent.trim()).filter(Boolean).slice(0,8),!!document.querySelector('button[aria-label^="Stop"]')]);if(state!==last){last=state;window.__trace.push([Math.round(now-t0),state]);}if(now-t0>12000)clearInterval(window.__sampler);},50)})()`, false);
				await this.c.send("Profiler.enable", {}).catch(() => undefined);
				await this.c.send("Profiler.setSamplingInterval", { interval: 1000 }).catch(() => undefined);
				await this.c.send("Profiler.start", {}).catch((e) => console.info("PROFILER", String(e)));
				await enter();
				const seen = await waitFor(
					this.c,
					`document.body.innerText.includes(${JSON.stringify(text)})`,
					4000,
				);
				const took = Date.now() - at;
				const done = (await this.c.send("Profiler.stop", {}).catch(() => undefined)) as any;
				if (took > 800 && done?.profile) {
					const { nodes, samples, timeDeltas } = done.profile;
					const byId = new Map<number, any>(nodes.map((n: any) => [n.id, n]));
					const parent = new Map<number, number>();
					for (const n of nodes) for (const c of n.children ?? []) parent.set(c, n.id);
					const name = (n: any) => `${n.callFrame.functionName || "(anon)"}@${n.callFrame.url.split("/").pop()}:${n.callFrame.lineNumber + 1}:${n.callFrame.columnNumber + 1}`;
					const self = new Map<string, number>();
					const total = new Map<string, number>();
					const stacks = new Map<string, number>();
					samples.forEach((id: number, i: number) => {
						const ms = (timeDeltas[i + 1] ?? 0) / 1000;
						const leaf = name(byId.get(id));
						self.set(leaf, (self.get(leaf) ?? 0) + ms);
						const seenNames = new Set<string>();
						const path: string[] = [];
						for (let at: number | undefined = id; at !== undefined; at = parent.get(at)) { const n = name(byId.get(at)); path.push(n); if (!seenNames.has(n)) { seenNames.add(n); total.set(n, (total.get(n) ?? 0) + ms); } }
						const key = path.slice(0, 14).join(" < ");
						stacks.set(key, (stacks.get(key) ?? 0) + ms);
					});
					const top = (m: Map<string, number>, n: number) => [...m].sort((a, b) => b[1] - a[1]).slice(0, n).map(([k, v]) => `${Math.round(v)}ms ${k}`);
					console.info(`PROFILE | ${text} | ${took} ms\nPSELF ${top(self, 12).join("\nPSELF ")}\nPTOTAL ${top(total, 25).join("\nPTOTAL ")}\nPSTACK ${top(stacks, 5).join("\nPSTACK ")}`);
				}
				if (!seen || attempt > 0 || took > 800)
					console.info(`LOSTENTER | ${text} | attempt ${attempt} | seen ${seen} | ${Date.now() - at} ms | before ${before} | after ${await look()} | trace ${await this.c.eval<string>("JSON.stringify(window.__trace||[])", false)}`);
				if (seen) return;
			} catch (error) {
				console.info(`LOSTENTER | ${text} | attempt ${attempt} | threw ${String(error).slice(0, 200)}`);
				await delay(400);
			}
		}
		throw new Error(`Could not send "${text}"`);
	}

	/** Waits until the open chat shows the scripted reply to `text` and the store says the turn ended. */
	async waitForReply(chatId: string, text: string, timeoutMs = 60_000) {
		await must(
			this.c,
			`[...document.querySelectorAll('[data-role=assistant]')].some(e => e.innerText.includes(${JSON.stringify(`Echo: ${text}`)}))`,
			`the reply to "${text}"`,
			timeoutMs,
		);
		await this.waitForState(chatId, "idle", timeoutMs);
	}
	/** Ends this journey's Claude Code as Ctrl+C would, from outside the app. */
	interruptClaudeCode() {
		const pids = execFileSync("pgrep", ["-f", this.claudeBin], {
			encoding: "utf8",
		})
			.trim()
			.split("\n")
			.map(Number);
		for (const pid of pids) process.kill(pid, "SIGINT");
		return pids.length;
	}
	/** Waits until the store lists the chat in this state ("idle", "running", ...). */
	async waitForState(chatId: string, state: string, timeoutMs = 60_000) {
		const end = Date.now() + timeoutMs;
		for (;;) {
			const found = (await this.chats().catch(() => [])).find(
				(chat) => chat.id === chatId,
			);
			if (found?.state === state) return;
			if (Date.now() > end)
				throw new Error(
					`Chat ${chatId} never reached "${state}" (last: ${found?.state ?? "not listed"})`,
				);
			await delay(300);
		}
	}

	/** The open chat's messages as the page shows them. */
	history() {
		return this.c.eval<{ role: string; text: string }[]>(
			`[...document.querySelectorAll('[data-role=user], [data-role=assistant]')].map(e => ({ role: e.getAttribute('data-role'), text: e.innerText.trim().slice(0, 200) }))`,
			false,
		);
	}

	/** The person's messages in the open chat, scrolled up until nothing more loads. */
	userMessages() {
		return this.c.eval<string[]>(TRANSCRIPT_USER_MESSAGES, true);
	}

	path() {
		return this.c.eval<string>("location.pathname", false);
	}

	// ---- the bulk import of coding-agent sessions ----

	/** Starts the import the way Settings' button does, and waits until every session is in. */
	async importSessions(count: number) {
		await this.c.eval(
			"window.ytimesyDesktop.local.agentSessions.importStart()",
		);
		const end = Date.now() + 120_000;
		for (;;) {
			const status = await this.c.eval<{
				phase: string;
				imported: number;
				loading: number;
			}>("window.ytimesyDesktop.local.agentSessions.importStatus()");
			if (
				status.phase !== "running" &&
				status.imported >= count &&
				status.loading === 0
			)
				return status;
			if (Date.now() > end)
				throw new Error(`The import did not finish: ${JSON.stringify(status)}`);
			await delay(500);
		}
	}

	// ---- problems ----

	/** The app's error screens, if one shows: the route's, the chat's, or the whole app's. */
	errorScreen() {
		return this.c.eval<string | null>(
			`(() => { const e = document.querySelector('[data-route-error], [data-chat-recover]'); if (e) return e.innerText.trim().slice(0, 200); return document.body.innerText.includes('Something went wrong') ? 'Something went wrong' : null; })()`,
			false,
		);
	}
	/** Problems the page reported to the app (render errors, blank chats), from the app's local log. */
	rendererReports() {
		try {
			const events = JSON.parse(
				readFileSync(join(this.profile, "diagnostics-log.json"), "utf8"),
			) as {
				surface: string;
				type: string;
				errorClass?: string;
				frames?: unknown;
			}[];
			return events.filter((event) => event.surface === "desktop-renderer");
		} catch {
			return [];
		}
	}

	// ---- quiet failures (docs/quiet-failures.md) ----

	/** Turns on "Share usage and crash reports", as the Settings switch does (quiet failures follow it). */
	async allowUsageReports() {
		await this.c.eval(
			`localStorage.setItem('ytimesy.replay-consent', 'allowed')`,
			false,
		);
	}

	private async quietRows<T>(sql: string, params: unknown[] = []) {
		const client = new pg.Client({
			connectionString: this.context.databaseUrl,
		});
		client.on("error", () => undefined);
		await client.connect();
		try {
			return (await client.query(sql, params)).rows as T[];
		} finally {
			await client.end().catch(() => undefined);
		}
	}
	/**
	 * Puts an archived chat back in the database. The stack's seeded projects are
	 * shared by every journey of a shard: one that archives a seeded chat leaves
	 * the others a project that is not as seeded.
	 */
	async unarchiveChat(chatId: string) {
		await this.quietRows(
			"update agent_session set archived_at = null where id = $1",
			[chatId],
		);
	}
	/** The newest stored quiet failure's id: reports after it are this journey's. */
	async quietFailureMark() {
		const [row] = await this.quietRows<{ id: string | null }>(
			"select max(id)::text as id from quiet_failure_event",
		);
		return Number(row?.id ?? 0);
	}
	/** The quiet failures the server stored after `mark`, every column. */
	quietFailuresSince(mark: number) {
		return this.quietRows<QuietFailureRow>(
			`select kind, control, field, error_class, build, client, client_version, route_kind, reporter
			   from quiet_failure_event where id > $1 order by id`,
			[mark],
		);
	}
	/** Waits until a quiet failure of this kind (and control or field) is stored after `mark`. */
	async waitForQuietFailure(
		mark: number,
		match: { kind: string; control?: string; field?: string },
		timeoutMs = 20_000,
	) {
		const end = Date.now() + timeoutMs;
		for (;;) {
			const rows = await this.quietFailuresSince(mark);
			const found = rows.find(
				(row) =>
					row.kind === match.kind &&
					(match.control === undefined || row.control === match.control) &&
					(match.field === undefined || row.field === match.field),
			);
			if (found) return found;
			if (Date.now() > end)
				throw new Error(
					`No quiet failure ${JSON.stringify(match)} was reported (stored: ${JSON.stringify(rows)})`,
				);
			await delay(500);
		}
	}

	/**
	 * Breaks a control on purpose: its clicks or keys (on elements matching
	 * `selector`) are swallowed before the page's own handlers run, so using it
	 * does nothing, as a broken handler would. Returns the repair.
	 */
	async breakControl(selector: string, events: string[]) {
		const key = `__e2eBroken_${Math.random().toString(36).slice(2)}`;
		await this.c.eval(
			`(() => {
				const swallow = (event) => {
					if (event.target instanceof Element && event.target.closest(${JSON.stringify(selector)})) {
						if (event.type === 'keydown' && event.key !== 'Enter') return;
						event.stopImmediatePropagation();
						event.preventDefault();
					}
				};
				for (const type of ${JSON.stringify(events)}) document.addEventListener(type, swallow, true);
				window[${JSON.stringify(key)}] = () => { for (const type of ${JSON.stringify(events)}) document.removeEventListener(type, swallow, true); };
			})()`,
			false,
		);
		return async () => {
			await this.c.eval(`window[${JSON.stringify(key)}]?.()`, false);
		};
	}

	/**
	 * Runs `code` on the page while the app's main process is paused for a
	 * second: nothing the page asks the app for is answered before it resumes,
	 * as on a computer that is slow at that moment.
	 */
	async whileAppPaused(code: string, ms = 1500) {
		const pid = this.app?.pid;
		if (!pid) throw new Error("The app is not running");
		await this.c.eval(`setTimeout(() => { ${code} }, 500)`, false);
		process.kill(pid, "SIGSTOP");
		try {
			await delay(ms);
		} finally {
			process.kill(pid, "SIGCONT");
		}
	}

	/**
	 * Holds the answer of the next server call whose address or body names
	 * `text`, and lets it reach the page with the next Enter pressed there: the
	 * moment between a message's Enter and its send. `enter` presses it with the
	 * app's main process paused for a second, so the page has the answer before
	 * anything it asks the app for (the folder's project), every time.
	 */
	async answerOnEnter(text: string) {
		await this.c.eval(
			`(() => {
				const real = window.fetch;
				window.__answerOnEnter = "waiting for the call";
				window.fetch = async (...args) => {
					const request = args[0];
					let address = String(request?.url ?? request);
					try { address = decodeURIComponent(address); } catch {}
					const named = (address + String(args[1]?.body ?? "")).includes(${JSON.stringify(text)});
					if (!named || window.__answerOnEnter !== "waiting for the call") return real(...args);
					window.__answerOnEnter = "held";
					const entered = new Promise((done) => {
						const onKey = (event) => {
							if (event.key !== "Enter") return;
							window.removeEventListener("keydown", onKey, true);
							done();
						};
						window.addEventListener("keydown", onKey, true);
					});
					const answer = await real(...args);
					const body = await answer.arrayBuffer();
					await entered;
					window.__answerOnEnter = "landed";
					return new Response(body, { status: answer.status, headers: answer.headers });
				};
			})()`,
			false,
		);
		return {
			enter: () =>
				this.whileAppPaused(
					`${COMPOSER}.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", code: "Enter", bubbles: true, cancelable: true }))`,
				),
			landed: async () =>
				(await this.c.eval<string>("window.__answerOnEnter", false)) ===
				"landed",
		};
	}

	/**
	 * The app starts a turn but does not answer the page's send until the
	 * returned function is called, as on a busy computer (`slowApp` journeys).
	 */
	holdAppSends() {
		const file = join(this.home, HOLD_SENDS_FILE);
		writeFileSync(file, "");
		return () => rmSync(file, { force: true });
	}

	/** The app does not get to a press on a waiting message (Send now, Edit) until the returned function is called; it reads as ever (`slowApp` journeys). */
	holdPresses() {
		const file = join(this.home, HOLD_PRESSES_FILE);
		writeFileSync(file, "");
		return () => rmSync(file, { force: true });
	}

	/** The app cannot read its chats' messages until the returned function is called (`slowApp` journeys). */
	failAppReads() {
		const file = join(this.home, FAIL_READS_FILE);
		writeFileSync(file, "");
		return () => rmSync(file, { force: true });
	}

	/** The app tells its page the computer's status again, as it does on any change (`slowApp`). */
	async repeatComputerStatus() {
		const file = join(this.home, REPEAT_STATUS_FILE);
		writeFileSync(file, "");
		const end = Date.now() + 10_000;
		while (existsSync(file)) {
			if (Date.now() > end) throw new Error("The status was not repeated");
			await delay(50);
		}
	}

	/**
	 * Delays every request of the page that carries `text` in its address or
	 * body (a server function's arguments travel in its address), as a slow
	 * server would; all others go through. Returns how many were delayed so
	 * far and the release, which lets them go on to the server.
	 */
	async delayRequestsWith(text: string) {
		const held: string[] = [];
		let holding = true;
		this.c.on(
			"Fetch.requestPaused",
			(paused: {
				requestId: string;
				request: { url: string; postData?: string };
			}) => {
				let url = paused.request.url;
				try {
					url = decodeURIComponent(url);
				} catch {
					// the address as it is
				}
				if (
					holding &&
					`${url} ${paused.request.postData ?? ""}`.includes(text)
				) {
					held.push(paused.requestId);
					return;
				}
				void this.c
					.send("Fetch.continueRequest", { requestId: paused.requestId })
					.catch(() => undefined);
			},
		);
		await this.c.send("Fetch.enable", {
			patterns: [{ urlPattern: "*", requestStage: "Request" }],
		});
		let delayed = 0;
		return {
			delayed: () => delayed + held.length,
			/**
			 * Lets them go on. "lost": they fail, as when the network drops.
			 * "refused": the server answers them with an error (REFUSED_SEND).
			 */
			release: async (how: "sent" | "lost" | "refused" = "sent") => {
				holding = false;
				for (const requestId of held.splice(0)) {
					delayed++;
					await (how === "lost"
						? this.c.send("Fetch.failRequest", {
								requestId,
								errorReason: "ConnectionClosed",
							})
						: how === "refused"
							? this.c.send("Fetch.fulfillRequest", {
									requestId,
									responseCode: 429,
									responseHeaders: [{ name: "x-tss-raw", value: "true" }],
									body: Buffer.from(REFUSED_SEND).toString("base64"),
								})
							: this.c.send("Fetch.continueRequest", { requestId })
					).catch(() => undefined);
				}
				await this.c.send("Fetch.disable").catch(() => undefined);
			},
		};
	}

	/**
	 * Holds every request of the page whose body carries `text` (it never
	 * arrives, as on a link that died), letting all others through. Returns
	 * the release, which lets the held ones go.
	 */
	async holdRequestsWith(text: string) {
		const held: string[] = [];
		let holding = true;
		this.c.on(
			"Fetch.requestPaused",
			(paused: {
				requestId: string;
				request: { postData?: string; url: string };
			}) => {
				if (holding && (paused.request.postData ?? "").includes(text)) {
					held.push(paused.requestId);
					return;
				}
				void this.c
					.send("Fetch.continueRequest", { requestId: paused.requestId })
					.catch(() => undefined);
			},
		);
		await this.c.send("Fetch.enable", {
			patterns: [{ urlPattern: "*", requestStage: "Request" }],
		});
		return async () => {
			holding = false;
			for (const requestId of held.splice(0))
				await this.c
					.send("Fetch.failRequest", { requestId, errorReason: "Aborted" })
					.catch(() => undefined);
			await this.c.send("Fetch.disable").catch(() => undefined);
		};
	}

	/**
	 * Breaks the way a send travels: the app stops handing sends to its runner
	 * (development hook), and the page's requests carrying `text` are held, so
	 * neither the computer nor the server ever gets that message. Returns the repair.
	 */
	async holdSends(text: string) {
		const file = join(this.dir, "hold-sends");
		writeFileSync(file, "");
		const release = await this.holdRequestsWith(text);
		return async () => {
			rmSync(file, { force: true });
			await release();
		};
	}

	/** Types a message and presses Enter once with the send timer on (web.ts SEND_TIMER); its timings once both showed, or after 5 s. */
	async timedSend(text: string) {
		this.model.sent.add(text);
		await must(this.c, COMPOSER, "the composer", 15_000);
		await this.c.eval(`${COMPOSER}.focus(); ${COMPOSER}.select()`, false);
		await this.c.send("Input.insertText", { text });
		await delay(250);
		await this.c.eval(SEND_TIMER(text), false);
		// A moment of idle page for the timer's read of the machine's load.
		await delay(300);
		await press(this.c, { key: "Enter", code: "Enter", vk: 13 });
		await waitFor(
			this.c,
			"window.__e2eSendTimer?.bubbleAt && window.__e2eSendTimer?.workingAt",
			5000,
		);
		return this.sendTiming();
	}
	/** What the send timer saw so far (null before `timedSend`). */
	sendTiming() {
		return this.c.eval<SendTiming | null>(READ_SEND_TIMER, false);
	}

	/** Types a message into the composer and presses Enter once (no retry: the send may be broken on purpose). */
	async typeAndEnter(text: string) {
		await must(this.c, COMPOSER, "the composer", 15_000);
		await this.c.eval(`${COMPOSER}.focus(); ${COMPOSER}.select()`, false);
		await this.c.send("Input.insertText", { text });
		await delay(250);
		await press(this.c, { key: "Enter", code: "Enter", vk: 13 });
	}
	/** Enter, with whatever is in the composer and wherever focus is. */
	async typeEnter() {
		await press(this.c, { key: "Enter", code: "Enter", vk: 13 });
	}
	/** Empties the composer. */
	async clearComposer() {
		await this.c.eval(`${COMPOSER}.focus(); ${COMPOSER}.select()`, false);
		await press(this.c, { key: "Backspace", code: "Backspace", vk: 8 });
		await delay(200);
	}
	/** Presses a key with Cmd (Ctrl off macOS) and Shift, as a person uses a shortcut. */
	async pressModShift(key: string) {
		const mod = process.platform === "darwin" ? 4 : 2;
		await press(this.c, {
			key,
			code: `Key${key.toUpperCase()}`,
			vk: key.toUpperCase().charCodeAt(0),
			modifiers: mod | 8,
		});
	}

	// ---- reload, restart, close ----

	/** A reload, or with `path` a full page load of another address, as after a site update. */
	async reload(path?: string) {
		await this.keepToasts();
		this.step = "a reload of the app's page";
		if (path)
			await this.c.eval(`location.assign(${JSON.stringify(path)})`, false);
		else await this.c.send("Page.reload");
		await delay(1500);
		// The new page has no recorder of its own (the script of the first one went with it).
		await this.c.eval(TOAST_RECORDER, false).catch(() => undefined);
		await this.ready();
		this.step = "the journey's own steps, after a reload";
	}

	/** Quits the app, runs `change` on its profile (the chat store, say), and starts it again. */
	async whileClosed(change: () => void | Promise<void>) {
		await this.keepToasts();
		this.cdp?.close();
		this.cdp = undefined;
		this.step = "the app to quit";
		await this.app?.quit();
		await change();
		await this.launch();
		this.step = "the journey's own steps, after a restart";
	}

	/** The app is force-quit: none of its own closing runs. `whileGone` looks around, then it starts again. */
	async forceQuit(whileGone: () => void | Promise<void>) {
		await this.keepToasts();
		this.cdp?.close();
		this.cdp = undefined;
		this.step = "the app to be force-quit";
		if (this.app?.pid) process.kill(this.app.pid, "SIGKILL");
		await this.app?.closed;
		await whileGone();
		await this.launch();
		this.step = "the journey's own steps, after a restart";
	}

	/** Quits the app normally and starts it again on the same profile. */
	async restart() {
		await this.keepToasts();
		this.cdp?.close();
		this.cdp = undefined;
		this.step = "the app to quit";
		await this.app?.quit();
		await this.launch();
		this.step = "the journey's own steps, after a restart";
	}

	/** A picture of the app's window into `dir` (E2E_SHOTS: side-by-side pictures of a journey). */
	async shot(label: string, dir = process.env.E2E_SHOTS) {
		if (!dir || !this.cdp) return null;
		mkdirSync(dir, { recursive: true });
		const file = join(dir, `${label.replace(/[^\w.-]+/g, "_")}.png`);
		const { data } = await this.c.send<{ data: string }>(
			"Page.captureScreenshot",
			{ format: "png" },
		);
		writeFileSync(file, Buffer.from(data, "base64"));
		return file;
	}

	/** A screenshot and the page's text for a failed journey (E2E_ARTIFACTS, uploaded by CI). */
	private reportCrash: (error: Error) => void = () => undefined;
	/** Rejects when the app's own process crashes: a journey then fails at once, not when its next wait runs out. */
	readonly crashed = new Promise<never>((_, reject) => {
		this.reportCrash = reject;
	});
	private watchForCrash(app: Launched) {
		// Only a running journey listens; a crash outside one is no unhandled rejection.
		this.crashed.catch(() => undefined);
		void app.closed.then(() => {
			const signal = app.child.signalCode;
			// SIGTERM and SIGKILL are the harness's own quit and kill.
			if (signal && signal !== "SIGTERM" && signal !== "SIGKILL")
				this.reportCrash(new Error(`The app crashed (${signal})`));
		});
	}

	/** The page's calls nobody answered and what each of the app's processes does. */
	async hangReport() {
		return hangReport(this.step, this.app, this.cdp);
	}

	async keepEvidence(label: string, error?: unknown) {
		const dir = process.env.E2E_ARTIFACTS;
		const hung = error instanceof JourneyHung || error instanceof CdpNoAnswer;
		const report = hung || !this.cdp ? await this.hangReport() : null;
		if (report)
			console.error(
				`[e2e] ${this.name}: ${String(error)}\n${report.slice(0, 4000)}`,
			);
		if (!dir) return;
		mkdirSync(dir, { recursive: true });
		const base = join(dir, `${this.name}-${label}`.replace(/[^\w.-]+/g, "_"));
		try {
			const { data } = await Promise.race([
				this.c.send<{ data: string }>("Page.captureScreenshot", {
					format: "png",
				}),
				delay(8000).then(() => {
					throw new Error("screenshot timed out");
				}),
			]);
			writeFileSync(`${base}.png`, Buffer.from(data, "base64"));
		} catch {
			// no picture; the text below still helps
		}
		const text = await this.cdp
			?.eval<string>(
				"location.pathname + '\\n\\n' + document.body.innerText.slice(0, 8000)",
				false,
				5000,
			)
			.catch(() => "");
		// Yes or no, never its value: a start on the sign-in page either lost its
		// saved session or had it refused (seen once, 2026-12-26, cause unknown).
		const signIn = await Promise.race([
			this.cdp
				?.send<{ cookies: { name: string }[] }>("Network.getCookies", {
					urls: [this.context.origin],
				})
				.then(({ cookies }) =>
					cookies.some((c) => c.name.endsWith("better-auth.session_token"))
						? "saved"
						: "missing",
				)
				.catch(() => "not known"),
			delay(5000).then(() => "not known"),
		]);
		const printed = existsSync(this.appLog)
			? readFileSync(this.appLog, "utf8").slice(-8000)
			: "";
		writeFileSync(
			`${base}.txt`,
			`${text ?? ""}\n\n--- sign-in: ${signIn ?? "not known"}\n\n--- at\n${report ?? this.step}\n\n--- the app printed\n${printed}\n\n--- page exceptions\n${this.pageErrors.join("\n")}\n\n--- model requests\n${JSON.stringify(
				// The last ones are those a failed check is about: they are kept whole,
				// without the instructions and tools every request repeats.
				this.model.requests.slice(-40).map((request) => ({
					...request,
					lastUser: request.lastUser.slice(-1500),
					allUserText: request.allUserText.slice(-1500),
					lastToolResult: request.lastToolResult.slice(-500),
					system: request.system.slice(0, 200),
					tools: request.tools.length,
				})),
				null,
				1,
			).slice(-40000)}\n`,
		);
	}

	async close() {
		this.cdp?.close();
		this.app?.kill();
		await this.model.stop();
		await Promise.race([this.app?.closed, delay(5000)]);
		await delay(300);
		// The app's helpers end a moment after it and can still write here: a
		// folder that is not empty yet is tried again, not a failed journey.
		if (process.env.E2E_KEEP !== "1")
			rmSync(this.dir, {
				recursive: true,
				force: true,
				maxRetries: 10,
				retryDelay: 200,
			});
	}
}

/** The model picker's choices of the fake key (a key's section, never a plan login's). */
const KEY_MODELS = sourceModels("anthropic");
/** The picker's choices of one source on this computer ("anthropic" for the fake key, "claude-code" for the fake CLI). */
function sourceModels(source: string) {
	return `[...document.querySelectorAll('[data-local-source="${source}"] [data-model-option]')]`;
}

/**
 * Forgets the account's saved customizations (mods, theme, part choices). The
 * desktop app saves them to the account and the web applies them, and every
 * journey of a shard is the same account: one that installs a part mod
 * (mods-settings-simple) changed what the web showed the next one
 * (messy-store: no chats listed, the computer offline, a 240 s timeout).
 *
 * Its stored quiet failures go too: the server keeps 30 an hour for a person,
 * and the page errors of the journeys before used them up, so quiet-failures
 * late in a group found nothing stored.
 *
 * And its count of new chats: the server allows six a minute (docs/limits.md),
 * the short journeys of second-send-typing start one every nine seconds, and
 * the seventh's first message was refused and came back into the box.
 */
async function resetAccount(context: E2eContext) {
	const client = new pg.Client({
		connectionString: context.databaseUrl,
		connectionTimeoutMillis: 20_000,
		// Another connection's open transaction can hold these rows.
		statement_timeout: 20_000,
	});
	client.on("error", () => undefined);
	await client.connect();
	try {
		await client.query("delete from user_customizations");
		await client.query("delete from quiet_failure_event");
		await client.query("delete from chat_creation_rate");
	} catch (error) {
		const { rows } = await client.query(
			"select pid, state, wait_event, now() - xact_start as open_for, left(query, 160) as query from pg_stat_activity where xact_start is not null and pid <> pg_backend_pid()",
		);
		throw new Error(
			`The account's customizations, quiet failures and new-chat count could not be reset: ${String(error)}; open transactions: ${JSON.stringify(rows)}`,
		);
	} finally {
		await client.end().catch(() => undefined);
	}
}

/** What the evidence and the close of a hung journey may take before the test's own limit. */
const EVIDENCE_MS = 40_000;

/**
 * Runs one journey on a fresh app and always closes it. On a failure the
 * page's picture and text are kept (E2E_ARTIFACTS).
 */
export async function journey(
	context: E2eContext,
	name: string,
	body: (app: Desktop) => Promise<void>,
	options: DesktopOptions = {},
) {
	const limit = TestRunner.getCurrentTest()?.timeout ?? 240_000;
	const app = await Desktop.create(context, name, options);
	const all = async () => {
		app.step =
			"the reset of the account's customizations, quiet failures and new-chat count";
		await resetAccount(context);
		await app.start();
		await body(app);
		app.step = "the checks every journey ends on";
		await app.checkInvariants();
	};
	try {
		await withDeadline(
			Promise.race([all(), app.crashed]),
			Math.max(limit - EVIDENCE_MS, limit / 2),
			() => app.step,
		);
	} catch (error) {
		await app.keepEvidence("failed", error);
		throw error;
	} finally {
		await app.close();
	}
}

/** Thrown by a known bug's own check: the bug is still there. */
export class KnownBugStillThere extends Error {}

/**
 * A journey that fails today because of a bug being fixed elsewhere. Use it
 * with `test.fails`: the bug's check throws KnownBugStillThere (the test is
 * then an expected failure). Anything else that goes wrong (the harness, an
 * earlier step) is NOT the expected failure: it is logged and the journey
 * returns normally, so `test.fails` reports it red. Once the fix lands the
 * check passes, the journey returns normally, and `test.fails` turns red:
 * switch it to `test` then.
 */
export async function knownBugJourney(
	context: E2eContext,
	name: string,
	bug: string,
	body: (
		app: Desktop,
		bugCheck: (ok: boolean, detail: string) => void,
	) => Promise<void>,
	options: DesktopOptions = {},
) {
	let reached = false;
	const bugCheck = (ok: boolean, detail: string) => {
		reached = true;
		if (!ok) throw new KnownBugStillThere(`${bug}: ${detail}`);
	};
	try {
		await journey(context, name, (app) => body(app, bugCheck), options);
	} catch (error) {
		if (error instanceof KnownBugStillThere) {
			console.error(
				`[e2e] ${name}: expected failure, the bug is still there (${error.message})`,
			);
			throw error;
		}
		console.error(
			`[e2e] ${name}: this journey broke ${reached ? "after" : "before"} reaching the bug's check, which is NOT the expected failure: ${String(error instanceof Error ? error.stack : error)}`,
		);
		return;
	}
	console.error(
		`[e2e] ${name}: the bug's check passed. If the fix has landed, change test.fails to test for this journey.`,
	);
}
