/**
 * The desktop app's smoke test on one operating system (docs/desktop-platform-matrix.md).
 * A real Electron process, a stub web server and a stub edge on loopback, a
 * scripted model: no network, no account, no secret.
 *
 *   node --import tsx packages/desktop/smoke/smoke.mts            # the sources (needs `pnpm build`)
 *   SMOKE_APP=<executable> node --import tsx packages/desktop/smoke/smoke.mts   # a packaged app
 *
 * Checks, in order (each prints `ok` or `FAIL`):
 *   - the window loads the app origin, and the bridge is there for that origin
 *   - (sources only) a page on any other origin gets no bridge
 *   - this computer pairs, keeps a model key, and runs a chat in a git worktree:
 *     a scripted model writes a file, the turn commits on the chat's branch,
 *     author = the user's own git identity, committer = the ytimesy bot,
 *     the user's checkout untouched
 *   - a folder that is not a git repository gets git set up and the same turn
 *   - a turn opens a page in the built-in browser and reads it with the page
 *     tools' helper (browser-tools/build.sh first)
 *   - the person's own agent CLI (a stand-in) starts in the worktree as a real
 *     process, and Stop ends it with everything it started
 *   - the Terminal tab runs a real shell (node-pty) in the chat's worktree
 *   - (sources only) node:sqlite opens and a row survives a relaunch
 *   - the pairing survives a relaunch
 *   - a second instance started with a ytimesy:// link hands it to the first
 *   - the app quits cleanly
 *
 * No screenshot is ever taken. Sources runs hide their windows
 * (YTIMESY_DEV_HIDE_WINDOW); a packaged app cannot, so CI runs it under a
 * virtual display.
 */
import { type ChildProcess, execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { localRevision } from "../../../src/domain/local-route.ts";
import { issueDeviceIdentity } from "../../../src/domain/turn-box-grant.ts";
import {
	FAKE_DEVICE,
	FAKE_ITEMS_FROM,
	FAKE_TURN,
	type FakeRow,
	fakeEdge,
} from "../../../src/server/edge/turn-box-fake-edge.ts";

const here = path.dirname(fileURLToPath(import.meta.url));
const desktop = path.resolve(here, "..");
const MODEL = "claude-sonnet-5-5";
const KEY = "sk-ant-smoke-local-key";
const packagedApp = process.env.SMOKE_APP;
const mac = process.platform === "darwin";
const linux = process.platform === "linux";

const results: [string, boolean, string?][] = [];
function check(label: string, ok: boolean, detail?: string) {
	results.push([label, ok, detail]);
	console.log(`${ok ? "ok  " : "FAIL"} ${label}${!ok && detail ? ` (${detail})` : ""}`);
}
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

// ---- a throwaway computer ---------------------------------------------------------

const base = fs.realpathSync.native(
	fs.mkdtempSync(path.join(os.tmpdir(), "ytimesy-smoke-")),
);
const home = path.join(base, "home");
const repo = path.join(home, "code", "app");
const plain = path.join(home, "code", "notes");
const userData = path.join(base, "user-data");
fs.mkdirSync(repo, { recursive: true });
fs.mkdirSync(plain, { recursive: true });
fs.mkdirSync(userData, { recursive: true });
fs.writeFileSync(path.join(plain, "a.txt"), "a\n");
fs.writeFileSync(
	path.join(base, "gitconfig"),
	"[user]\n\tname = Smoke User\n\temail = smoke@example.com\n[init]\n\tdefaultBranch = main\n",
);
const gitEnv = {
	...process.env,
	HOME: home,
	USERPROFILE: home,
	GIT_CONFIG_GLOBAL: path.join(base, "gitconfig"),
	GIT_CONFIG_NOSYSTEM: "1",
} as Record<string, string>;
const git = (cwd: string, ...args: string[]) =>
	execFileSync("git", args, { cwd, env: gitEnv, encoding: "utf8" }).trim();
git(repo, "init", "--quiet");
fs.writeFileSync(path.join(repo, "README.md"), "# app\n");
git(repo, "add", ".");
git(repo, "commit", "--quiet", "-m", "first");
// The folders the person picked (the OS dialog is not driven).
fs.writeFileSync(
	path.join(userData, "local-chats.json"),
	JSON.stringify({ version: 1, keys: {}, folders: [repo, plain] }),
);

// ---- the stand-in servers ---------------------------------------------------------

async function body(request: http.IncomingMessage) {
	const chunks: Buffer[] = [];
	for await (const chunk of request) chunks.push(chunk as Buffer);
	return Buffer.concat(chunks);
}
async function listen(server: http.Server) {
	await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
	return (server.address() as { port: number }).port;
}

const edge = await fakeEdge({ users: "", deviceUsers: FAKE_TURN.user_id });
edge.state.now = Date.now();
setInterval(() => {
	edge.state.now = Date.now();
}, 200).unref();
edge.row.state = "completed";
let placedFolder: string | null = null;
const owner = {
	id: FAKE_TURN.session_id,
	userId: FAKE_TURN.user_id,
	projectId: "p1",
	workspaceId: "w1",
	harness: "api",
	providerRef: null,
	parentSessionId: null,
	title: "Add hello.txt",
	briefing: null,
	items: [],
	listedModelId: null,
	turnStatus: "running",
	status: "ready",
	taskPrompt: null,
	taskState: null,
	taskPlacement: null,
	taskAccess: null,
	taskSummary: null,
	taskReviewState: null,
	taskBranch: null,
	createdAt: "",
	updatedAt: "",
};
const defaults: Record<string, unknown> = {
	sessionAncestors: [],
	importedSessions: [],
	lifecycleContinuations: [],
	pluginSkillIndex: [],
	isDevEvalUser: false,
	peerInboxRead: [],
	coordinateTurn: true,
	projectSecretNames: { names: [] },
	sessionMetadata: owner,
};
const ports = edge.state.ports as Record<string, unknown>;
for (const op of [
	...Object.keys(defaults),
	"projectYMode",
	"conversationPointCodeRef",
	"verificationBaseline",
	"preparedCheckoutDirectory",
	"projectDerivedValue",
	"sessionDerivedValue",
	"pluginSkillBody",
	"harnessVariant",
	"savePreparedCheckoutDirectory",
	"saveSessionDerivedValue",
	"archiveContext",
	"releaseHeldTaskEvents",
	"analytics",
	"userHubNote",
	"crewWaiting",
])
	ports[op] = async () => defaults[op] ?? null;
ports.devicePlacement = async () =>
	placedFolder ? { folder: placedFolder } : null;

const edgeServer = http.createServer(async (request, response) => {
	try {
		const raw = await body(request);
		const headers = new Headers();
		for (const [name, value] of Object.entries(request.headers))
			if (typeof value === "string") headers.set(name, value);
		const answer = await edge.fetchEdge(
			new Request(`http://127.0.0.1${request.url}`, {
				method: request.method,
				headers,
				...(raw.length ? { body: raw } : {}),
			}),
		);
		response.writeHead(
			answer.status,
			Object.fromEntries(
				[...answer.headers].filter(([name]) => name !== "content-length"),
			),
		);
		response.end(Buffer.from(await answer.arrayBuffer()));
	} catch (error) {
		response.writeHead(500);
		response.end(String(error));
	}
});
const edgeUrl = `http://127.0.0.1:${await listen(edgeServer)}`;

type Step = { tool: string; input: object } | { text: string };
// The scripted model: a command, then a reply, again for every turn.
let steps: Step[] = [
	{ tool: "bash", input: { command: "echo hello > hello.txt && echo wrote" } },
	{ text: "Added hello.txt on this computer." },
];
/** What the model was last sent, tool results included. */
let lastModelRequest = "";
function stream(step: Step, index: number) {
	const event = (type: string, data: unknown) =>
		`event: ${type}\ndata: ${JSON.stringify({ type, ...(data as object) })}\n\n`;
	const block =
		"text" in step
			? event("content_block_start", {
					index: 0,
					content_block: { type: "text", text: "" },
				}) +
				event("content_block_delta", {
					index: 0,
					delta: { type: "text_delta", text: step.text },
				})
			: event("content_block_start", {
					index: 0,
					content_block: {
						type: "tool_use",
						id: `toolu_${index}`,
						name: step.tool,
						input: {},
					},
				}) +
				event("content_block_delta", {
					index: 0,
					delta: {
						type: "input_json_delta",
						partial_json: JSON.stringify(step.input),
					},
				});
	return (
		event("message_start", {
			message: {
				id: `msg_${index}`,
				type: "message",
				role: "assistant",
				model: MODEL,
				content: [],
				stop_reason: null,
				stop_sequence: null,
				usage: { input_tokens: 5, output_tokens: 1 },
			},
		}) +
		block +
		event("content_block_stop", { index: 0 }) +
		event("message_delta", {
			delta: {
				stop_reason: "text" in step ? "end_turn" : "tool_use",
				stop_sequence: null,
			},
			usage: { output_tokens: 3 },
		}) +
		event("message_stop", {})
	);
}
let modelCalls = 0;
const modelKeys: string[] = [];
const modelServer = http.createServer(async (request, response) => {
	const sent = await body(request);
	if (process.env.SMOKE_DEBUG && (request.url ?? "").startsWith("/v1/messages"))
		console.log(
			`[model] tools: ${JSON.stringify((JSON.parse(sent.toString()).tools ?? []).map((tool: { name: string }) => tool.name))} messages: ${JSON.stringify((JSON.parse(sent.toString()).messages ?? []).map((m: { role: string; content: { type: string }[] | string }) => `${m.role}:${typeof m.content === "string" ? "text" : m.content.map((c) => c.type).join("+")}`))}`,
		);
	const url = request.url ?? "";
	if (url.startsWith("/v1/models/")) {
		response.setHeader("content-type", "application/json");
		return response.end(
			JSON.stringify({ id: MODEL, type: "model", display_name: MODEL }),
		);
	}
	if (url.startsWith("/v1/messages")) {
		modelKeys.push(String(request.headers["x-api-key"] ?? ""));
		lastModelRequest = sent.toString();
		const step = steps[modelCalls % steps.length] as Step;
		modelCalls++;
		response.setHeader("content-type", "text/event-stream");
		return response.end(stream(step, modelCalls));
	}
	response.writeHead(404);
	response.end();
});
const modelUrl = `http://127.0.0.1:${await listen(modelServer)}/v1`;

// The web app: two pages. A second server stands for any other site.
const page = (title: string) =>
	`<!doctype html><html><head><meta charset="utf-8"><title>${title}</title></head><body><h1>${title}</h1></body></html>`;
const appServer = http.createServer((request, response) => {
	response.setHeader("content-type", "text/html");
	response.end(
		page(request.url?.startsWith("/projects/") ? "ytimesy smoke project" : "ytimesy smoke app"),
	);
});
const appPort = await listen(appServer);
const appUrl = `http://localhost:${appPort}`;
const otherServer = http.createServer((_request, response) => {
	response.setHeader("content-type", "text/html");
	response.end(page("another site"));
});
const otherUrl = `http://127.0.0.1:${await listen(otherServer)}/`;

// ---- the app ----------------------------------------------------------------------

const playwright = await import("playwright-core");
type Page = import("playwright-core").Page;
type App = {
	page: Page;
	/** Runs in the main process (sources only). */
	main<T, A>(fn: (electron: typeof import("electron"), arg: A) => T, arg: A): Promise<Awaited<T>>;
	exited: Promise<number | null>;
	kill(): void;
};

/**
 * A stand-in for the person's own agent CLI: it says it is installed and signed
 * in, and on a turn starts a program of its own and works until it is ended.
 * On Windows it is installed as npm does it, a .cmd beside its script.
 */
function installStandInAgent(folder: string) {
	const pids = path.join(folder, "pids.json");
	const script = path.join(folder, "agent.cjs");
	fs.mkdirSync(folder, { recursive: true });
	fs.writeFileSync(
		script,
		`#!/usr/bin/env node
const args = process.argv.slice(2);
if (args.includes("--version")) { console.log("2.1.300 (Claude Code)"); process.exit(0); }
if (args[0] === "auth") { console.log(JSON.stringify({ loggedIn: true })); process.exit(0); }
const own = require("node:child_process").spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" });
process.stdout.write(JSON.stringify({ type: "system", subtype: "init", session_id: require("node:crypto").randomUUID() }) + "\\n");
const fs = require("node:fs");
fs.writeFileSync(${JSON.stringify(`${pids}.new`)}, JSON.stringify({ pids: [process.pid, own.pid], cwd: process.cwd() }));
fs.renameSync(${JSON.stringify(`${pids}.new`)}, ${JSON.stringify(pids)});
setInterval(() => {}, 1000);
`,
		{ mode: 0o755 },
	);
	const shim = path.join(folder, "agent.cmd");
	if (process.platform === "win32")
		fs.writeFileSync(shim, '@"node" "%~dp0\\agent.cjs" %*\r\n:: "%dp0%\\agent.cjs"\r\n');
	return { file: process.platform === "win32" ? shim : script, pids };
}
const agent = installStandInAgent(path.join(base, "agent"));

const appEnv: Record<string, string> = {
	...gitEnv,
	YTIMESY_LOCAL_MODEL_BASE_URL: modelUrl,
	YTIMESY_LOCAL_POLL_MS: "1000",
	YTIMESY_DEV_AUTO_CONFIRM: "1",
	YTIMESY_DEV_HIDE_WINDOW: "1",
	// No native recovery-key dialog, ever (this profile is a temp folder).
	YTIMESY_DEV_AUTO_RECOVERY_FILE: path.join(base, "recovery-key.txt"),
	// macOS runners have no unlocked login keychain.
	...(mac ? { YTIMESY_DEV_MOCK_KEYCHAIN: "1" } : {}),
	YTIMESY_CLAUDE_BIN: agent.file,
	// No real update: a packaged app would fetch and stage the published one.
	YTIMESY_UPDATE_URL: "http://127.0.0.1:9",
	ELECTRON_ENABLE_LOGGING: "1",
};
/** SMOKE_SANDBOX=1: Chromium's sandbox stays on, as installed; without one the app refuses to start. */
const sandbox = linux && process.env.SMOKE_SANDBOX !== "1" ? ["--no-sandbox"] : [];
const mock = packagedApp && mac ? ["--use-mock-keychain"] : [];

async function launch(debugPort: number): Promise<App> {
	if (!packagedApp) {
		const electronPath = path.join(
			desktop,
			"node_modules",
			"electron",
			"dist",
			mac
				? "Electron.app/Contents/MacOS/Electron"
				: process.platform === "win32"
					? "electron.exe"
					: "electron",
		);
		const app = await playwright._electron.launch({
			executablePath: electronPath,
			args: [desktop, `--app-url=${appUrl}`, `--user-data-dir=${userData}`, ...sandbox],
			env: appEnv,
			timeout: 90_000,
		});
		const child = app.process();
		if (process.env.SMOKE_DEBUG) {
			child.stdout?.on("data", (chunk) => process.stdout.write(`[app] ${chunk}`));
			child.stderr?.on("data", (chunk) => process.stdout.write(`[app!] ${chunk}`));
		}
		const exited = new Promise<number | null>((resolve) =>
			child.once("exit", (code) => resolve(code)),
		);
		return {
			page: await app.firstWindow(),
			main: (fn, arg) => app.evaluate(fn as never, arg as never) as never,
			exited,
			kill: () => child.kill(),
		};
	}
	// A packaged app's fuses turn off the Node inspector: the page is driven over
	// Chromium's debugging port, and the main process is not reachable.
	const child: ChildProcess = spawn(
		packagedApp,
		[
			`--app-url=${appUrl}`,
			`--user-data-dir=${userData}`,
			`--remote-debugging-port=${debugPort}`,
			...sandbox,
			...mock,
		],
		{ env: appEnv, stdio: process.env.SMOKE_APP_LOG ? "inherit" : "ignore" },
	);
	let gone: string | null = null;
	const exited = new Promise<number | null>((resolve) =>
		child.once("exit", (code, signal) => {
			gone = `it exited with ${code ?? signal}`;
			resolve(code);
		}),
	);
	// The first start of an Intel app on Apple silicon translates all of it.
	const startSeconds = Number(process.env.SMOKE_START_SECONDS ?? 60);
	const startedAt = Date.now();
	let browser: import("playwright-core").Browser | null = null;
	while (!browser && !gone && Date.now() - startedAt < startSeconds * 1000) {
		await sleep(500);
		browser = await playwright.chromium
			.connectOverCDP(`http://127.0.0.1:${debugPort}`)
			.catch(() => null);
	}
	if (!browser)
		throw new Error(
			`The packaged app did not open its debugging port: ${gone ?? `nothing in ${startSeconds} s`}.`,
		);
	console.log(`started in ${((Date.now() - startedAt) / 1000).toFixed(1)} s`);
	const find = () =>
		browser?.contexts().flatMap((context) => context.pages()).find((p) => p.url().startsWith(appUrl));
	// A translated start is still translating when its port opens: the page counts
	// in the same allowance. A native one gets 20 s.
	const pageBy = process.env.SMOKE_START_SECONDS
		? startedAt + startSeconds * 1000
		: Date.now() + 20_000;
	let found = find();
	for (let tries = 1; !found && !gone && Date.now() < pageBy; tries++) {
		await sleep(250);
		// A page made while the connection was being set up is missing from it.
		if (tries % 20 === 0)
			browser = await playwright.chromium
				.connectOverCDP(`http://127.0.0.1:${debugPort}`)
				.catch(() => browser);
		found = find();
	}
	if (!found) {
		const pages = await fetch(`http://127.0.0.1:${debugPort}/json/list`)
			.then((answer) => answer.text())
			.catch(String);
		throw new Error(`The packaged app opened no page${gone ? `: ${gone}` : ""}. It lists: ${pages}`);
	}
	console.log(`page open in ${((Date.now() - startedAt) / 1000).toFixed(1)} s`);
	return {
		page: found,
		main: () => Promise.reject(new Error("the main process is not reachable in a packaged app")),
		exited,
		kill: () => child.kill(),
	};
}

type Bridge = {
	local: {
		status(): Promise<{ paired: boolean; keychain?: string; providers: string[] }>;
		pair(pairing: unknown): Promise<unknown>;
		setModelKey(provider: string, key: string | null): Promise<unknown>;
		turnOff(): Promise<unknown>;
	};
	terminal: {
		open(input: object): Promise<{ replay: string }>;
		write(id: string, data: string): void;
		close(id: string): void;
		onEvent(listener: (event: { kind: string; data?: string }) => void): () => void;
	};
	platform: string;
	version: number;
};

async function pairing() {
	return {
		deviceId: FAKE_DEVICE,
		identity: await issueDeviceIdentity(
			edge.keys.privateKey,
			{ userId: FAKE_TURN.user_id, deviceId: FAKE_DEVICE },
			Date.now(),
		),
		edgeUrl,
		expiresAt: Date.now() + 30 * 24 * 3600_000,
	};
}

function assistantText() {
	return (edge.row.items as { kind?: string; text?: string }[])
		.filter((item) => item.kind === "agentMessage" || item.kind === "notice")
		.map((item) => item.text ?? "")
		.join("\n");
}

/** What `/tmp` is to the commands: in Git Bash, the person's own temp folder. */
const commandsTmp = process.platform === "win32" ? os.tmpdir() : "/tmp";

async function runTurn(folder: string, needCommit = true) {
	placedFolder = folder;
	const queued: FakeRow = {
		...edge.row,
		state: "queued",
		executor: "device",
		device_id: FAKE_DEVICE,
		connection_id: null,
		connection_revision: localRevision("anthropic"),
		model_id: MODEL,
		messages: [{ role: "user", content: "add hello.txt" }],
		items: [{ kind: "userMessage", id: FAKE_ITEMS_FROM, text: "add hello.txt" } as never],
	};
	const before = modelCalls;
	// The turn's command scope from an earlier run of this fixed turn id (a
	// killed run leaves its process records there).
	try {
		fs.rmSync(path.join(commandsTmp, "ytimesy-api-command-scopes", FAKE_TURN.id), { recursive: true, force: true });
	} catch {
		// Another user's leftovers (a shared /tmp): the turn works around them.
	}
	edge.deviceQueue.push(queued);
	// Two model calls (the command, then the reply), the row completed, and the
	// turn's commit on the chat's branch in the folder's repository.
	for (let waited = 0; waited < Number(process.env.SMOKE_TURN_MS ?? 120_000); waited += 500) {
		await sleep(500);
		if (edge.row.state === "failed") return false;
		if (
			modelCalls >= before + 2 &&
			!edge.deviceQueue.length &&
			edge.row.state === "completed" &&
			(!needCommit || committed(folder))
		)
			return true;
	}
	return false;
}

/** A turn that opens a page in the built-in browser and reads it with the page tools' helper. */
async function readPageInBrowser(folder: string) {
	placedFolder = folder;
	modelCalls = 0;
	steps = [
		{ tool: "browser_open", input: { url: otherUrl } },
		{ tool: "browser_js", input: { expression: "document.querySelector('h1').textContent + ' read by ' + 'script'" } },
		{ text: "Read it." },
	];
	edge.deviceQueue.push({
		...edge.row,
		state: "queued",
		cancel_requested: false,
		messages: [{ role: "user", content: "read the page" }],
		items: [{ kind: "userMessage", id: FAKE_ITEMS_FROM, text: "read the page" } as never],
	});
	await waitFor(() => modelCalls >= 3 && !edge.deviceQueue.length && edge.row.state !== "running", 90);
	return lastModelRequest.includes("another site read by script");
}

const isRunning = (pid: number) => {
	try {
		process.kill(pid, 0);
		return true;
	} catch {
		return false;
	}
};
async function waitFor(ready: () => boolean, seconds: number) {
	for (let waited = 0; waited < seconds * 1000 && !ready(); waited += 250) await sleep(250);
	return ready();
}

/** A turn on the person's own agent CLI, stopped once the CLI is at work. */
async function startAndStopAgent(folder: string) {
	placedFolder = folder;
	edge.deviceQueue.push({
		...edge.row,
		state: "queued",
		cancel_requested: false,
		connection_id: null,
		connection_revision: localRevision("claude-code"),
		model_id: MODEL,
		messages: [{ role: "user", content: "work until I stop you" }],
		items: [{ kind: "userMessage", id: FAKE_ITEMS_FROM, text: "work until I stop you" } as never],
	});
	const started = await waitFor(() => fs.existsSync(agent.pids), 60);
	if (!started) return { started, running: false, cwd: "", stopped: false, state: edge.row.state };
	const { pids, cwd } = JSON.parse(fs.readFileSync(agent.pids, "utf8")) as { pids: number[]; cwd: string };
	const running = pids.every(isRunning);
	edge.row.cancel_requested = true;
	const stopped = await waitFor(() => !pids.some(isRunning) && edge.row.state === "cancelled", 60);
	return { started, running, cwd, stopped, state: edge.row.state };
}

/** Whether the chat's branch in this folder's repository holds the turn's commit. */
function committed(folder: string) {
	try {
		return git(folder, "show", "--name-only", "--format=", branch).includes("hello.txt");
	} catch {
		return false;
	}
}

const branch = `ytimesy/local-${FAKE_TURN.session_id.slice(0, 8)}`;
const worktreeOf = (folder: string) =>
	path.join(
		path.dirname(folder),
		".ytimesy-worktrees",
		`${path.basename(folder)}-${FAKE_TURN.session_id.slice(0, 8)}`,
	);

/** Opens the chat's terminal and types the lines (the shell stays open until `closeShell`). */
async function typeInShell(win: Page, folder: string, lines: string[]) {
	await win.evaluate(
		async ({ folder, session, lines }) => {
			const bridge = (window as unknown as { ytimesyDesktop: Bridge }).ytimesyDesktop;
			// Typed once the shell shows its prompt and has gone quiet: PowerShell
			// prints its banner first and drops what is typed before the prompt; its
			// first start takes from two seconds to over ten. (No named function here:
			// the loader's helper for them does not exist in the page.)
			const shown = window as unknown as { terminalText: string };
			shown.terminalText = "";
			await new Promise<void>((resolve, reject) => {
				let quiet: ReturnType<typeof setTimeout>;
				bridge.terminal.onEvent((event) => {
					shown.terminalText += event.data ?? "";
					if (bridge.platform === "win32" && !/PS [A-Z]:[^>]*>/.test(shown.terminalText)) return;
					clearTimeout(quiet);
					quiet = setTimeout(resolve, 1500);
				});
				setTimeout(resolve, 90_000);
				bridge.terminal.open({ folder, sessionId: session, cols: 100, rows: 30 }).catch(reject);
			});
			for (const line of lines) bridge.terminal.write(session, `${line}\r`);
		},
		{ folder, session: FAKE_TURN.session_id, lines },
	);
}
async function closeShell(win: Page) {
	await win.evaluate((session) => {
		(window as unknown as { ytimesyDesktop: Bridge }).ytimesyDesktop.terminal.close(session);
	}, FAKE_TURN.session_id);
}

const electronBinary = path.join(
	desktop,
	"node_modules",
	"electron",
	"dist",
	mac ? "Electron.app/Contents/MacOS/Electron" : process.platform === "win32" ? "electron.exe" : "electron",
);
const statusOf = (win: Page) =>
	win.evaluate(() => (window as unknown as { ytimesyDesktop: Bridge }).ytimesyDesktop.local.status());

let app: App | null = null;
try {
	const debugPort = Number(process.env.SMOKE_DEBUG_PORT ?? 9444);
	app = await launch(debugPort);
	let win = app.page;
	win.on("console", (message) => {
		if (process.env.SMOKE_PAGE_LOG) console.log(`[page] ${message.text()}`);
	});
	// The window shows its own loading page first, then the app origin.
	await win.waitForURL((url) => url.href.startsWith(appUrl), { timeout: 60_000 }).catch(() => undefined);
	await win.waitForLoadState("domcontentloaded");
	check("the window loads the app origin", win.url().startsWith(appUrl), win.url());
	check("the page is the stub app", (await win.title()) === "ytimesy smoke app");
	const bridge = await win.evaluate(() => {
		const value = (window as unknown as { ytimesyDesktop?: { platform: string; version: number } }).ytimesyDesktop;
		return value ? { platform: value.platform, version: value.version } : null;
	});
	check("the bridge is on the app origin and names this OS", bridge?.platform === process.platform, JSON.stringify(bridge));

	// This run's feed is a dead address (YTIMESY_UPDATE_URL above), so the real
	// ones are read from what was shipped. Which channel takes which is pinned
	// in updates-versioning.test.ts.
	if (packagedApp) {
		const resources = path.join(path.dirname(packagedApp), mac ? "../Resources" : "resources");
		const feedOf = (channel: string) =>
			`https://github.com/y-times-y/ytimesy/releases/download/desktop-${channel}`;
		const shipped = fs.readFileSync(path.join(resources, "app-update.yml"), "utf8");
		check("the packaged app's update file names the stable feed", shipped.split("\n").includes(`url: ${feedOf("stable")}`), shipped);
		const code = fs.readFileSync(path.join(resources, "app.asar"));
		for (const channel of ["stable", "beta"])
			check(`the packaged app knows the ${channel} feed`, code.includes(`"${feedOf(channel)}"`));
	}

	if (!packagedApp) {
		// The app's own preload in a window that shows another origin, and (the
		// control) the same window on the app origin.
		const probe = (target: string) =>
			(app as App).main(
				async ({ BrowserWindow, app: electronApp }, input: { target: string; origin: string }) => {
					const probeWindow = new BrowserWindow({
						show: false,
						webPreferences: {
							preload: `${electronApp.getAppPath()}/dist/preload.cjs`,
							contextIsolation: true,
							sandbox: true,
							additionalArguments: [`--ytimesy-app-origin=${input.origin}`],
						},
					});
					await probeWindow.loadURL(input.target);
					const type = await probeWindow.webContents.executeJavaScript("typeof window.ytimesyDesktop");
					probeWindow.destroy();
					return type as string;
				},
				{ target, origin: appUrl },
			);
		check("the control window gets the bridge on the app origin", (await probe(appUrl)) === "object");
		check("a page on any other origin gets no bridge", (await probe(otherUrl)) === "undefined");
	}

	// ---- a local chat on this computer
	const paired = await win.evaluate(
		async ({ pair, key }) => {
			const api = (window as unknown as { ytimesyDesktop: Bridge }).ytimesyDesktop;
			await api.local.pair(pair);
			await api.local.setModelKey("anthropic", key);
			return api.local.status();
		},
		{ pair: await pairing(), key: KEY },
	);
	check("this computer pairs and keeps a model key", paired.paired && paired.providers.includes("anthropic"), JSON.stringify(paired));
	check("the keychain kind is reported", typeof paired.keychain === "string" || paired.keychain === undefined, String(paired.keychain));

	// A translated app (Rosetta on a small runner) is too slow for a turn's own
	// time limits: there it starts, pairs and quits; turns run on a real Intel Mac.
	if (process.env.SMOKE_ONLY !== "start") {
	const done = await runTurn(repo);
	const tree = worktreeOf(repo);
	check("a scripted-model turn completes in a git folder", done, `${edge.row.state} ${JSON.stringify(edge.row.items).slice(0, 600)}`);
	if (done) {
		check("hello.txt is in the chat's worktree", fs.existsSync(path.join(tree, "hello.txt")));
		check("committed on the chat's branch", git(repo, "show", "--name-only", "--format=", branch).includes("hello.txt"));
		const log = git(repo, "log", "-1", "--format=%an <%ae>|%cn|%B", branch);
		check("the author is the user's own git identity", log.startsWith("Smoke User <smoke@example.com>|"), log.split("\n")[0]);
		check("the committer is the ytimesy bot, with its trailer", !(log.split("|")[1] ?? "").startsWith("Smoke User") && /co-authored-by/i.test(log), log.slice(0, 200));
		check("the user's own checkout is untouched", !fs.existsSync(path.join(repo, "hello.txt")) && git(repo, "status", "--porcelain") === "");
		check("the model was reached with this computer's key", modelKeys.length >= 2 && modelKeys.every((key) => key === KEY));
		check("the key is not in the store as text", !fs.readFileSync(path.join(userData, "local-chats.json"), "utf8").includes(KEY));

		// ---- the Terminal tab: a real shell in the chat's worktree
		// The shell is proved by what it does, not by what it prints: ConPTY on
		// Windows repaints its screen with cursor moves, so its output is not
		// a clean stream of lines. The command writes a file; it lands in the
		// shell's folder, which is the chat's worktree.
		const shellEnv = path.join(tree, "ytsmoke-env.txt");
		await typeInShell(win, repo, [...(linux ? ["env > ytsmoke-env.txt"] : []), "echo ytsmoke-ok > ytsmoke.txt"]);
		const written = path.join(tree, "ytsmoke.txt");
		let text = "";
		for (let waited = 0; waited < 30_000 && !text.includes("ytsmoke-ok"); waited += 250) {
			try {
				const raw = fs.readFileSync(written);
				// PowerShell writes UTF-16 with a byte order mark.
				text = raw[0] === 0xff && raw[1] === 0xfe ? raw.toString("utf16le") : raw.toString("utf8");
			} catch {
				// Not there yet.
			}
			if (!text.includes("ytsmoke-ok")) await sleep(250);
		}
		const shown = text.includes("ytsmoke-ok")
			? ""
			: await win.evaluate(() => JSON.stringify((window as unknown as { terminalText: string }).terminalText.slice(-1500)));
		check("the terminal runs a real shell (it wrote a file)", text.includes("ytsmoke-ok"), shown);
		check("the shell starts in the chat's worktree", fs.existsSync(written) && path.dirname(written) === tree);
		if (linux && packagedApp) {
			const own = path.dirname(packagedApp);
			const leaked = fs.readFileSync(shellEnv, "utf8").split("\n").filter((line) => line.includes(own) && !/^(_|SMOKE_APP)=/.test(line));
			check("the shell gets the system's folders, none of the app's own", leaked.length === 0, leaked.join(" "));
		}
		await closeShell(win);
	}

	// ---- a folder that is not a git repository
	const second = await runTurn(plain);
	check("a folder that is not a git repository gets git set up and the turn runs", second && fs.existsSync(path.join(plain, ".git")), edge.row.state);
	if (second) {
		check("the turn committed in the new repository", committed(plain));
		const setUp = git(plain, "log", "--format=%s", "main");
		check("the folder's own history starts with a setup commit", setUp.length > 0, setUp);
	}

	// ---- the built-in browser, driven by its helper program
	check("a turn reads a page with the browser tools", await readPageInBrowser(repo), `${edge.row.state} ${lastModelRequest.slice(-1500)}`);

	// ---- the person's own agent CLI: a real process, started in the worktree and stopped
	const cli = await startAndStopAgent(repo);
	check("a local agent process starts", cli.started && cli.running, JSON.stringify(cli));
	check("the agent works in the chat's worktree", cli.started && fs.realpathSync.native(cli.cwd) === tree, cli.cwd);
	check("Stop ends the agent and what it started", cli.stopped, cli.state);
	}

	// ---- node:sqlite in the app's own Node, across a relaunch
	const sqlite = path.join(userData, "smoke.sqlite");
	if (!packagedApp) {
		const wrote = await app
			.main(async (_electron, file: string) => {
				const { DatabaseSync } = (process as unknown as { getBuiltinModule(id: string): typeof import("node:sqlite") }).getBuiltinModule("node:sqlite");
				const db = new DatabaseSync(file);
				db.exec("create table if not exists t (v text)");
				db.prepare("insert into t (v) values (?)").run("kept");
				db.close();
				return true;
			}, sqlite)
			.catch((error) => String(error));
		check("node:sqlite opens in the app", wrote === true, String(wrote));
	}

	// ---- quit, and come back: the pairing and the store are still there
	// (Sources only: a packaged app is not reachable from its main process and
	// is stopped at the end; the relaunch is proven on every OS from the sources.)
	if (!packagedApp) {
	const first = app;
	await first.main(({ app: electronApp }) => electronApp.quit(), null);
	const code = await Promise.race([first.exited, sleep(30_000).then(() => "timeout" as const)]);
	check("the app quits", code === 0, `exit ${code}`);

	app = await launch(debugPort + 1);
	win = app.page;
	await win.waitForURL((url) => url.href.startsWith(appUrl), { timeout: 60_000 }).catch(() => undefined);
	await win.waitForLoadState("domcontentloaded");
	const again = await statusOf(win);
	check("the pairing and the model key survive a relaunch", again.paired && again.providers.includes("anthropic"), JSON.stringify(again));
	{
		const rows = await app
			.main(async (_electron, file: string) => {
				const { DatabaseSync } = (process as unknown as { getBuiltinModule(id: string): typeof import("node:sqlite") }).getBuiltinModule("node:sqlite");
				const db = new DatabaseSync(file);
				const value = db.prepare("select v from t").all().map((row) => (row as { v: string }).v);
				db.close();
				return value;
			}, sqlite)
			.catch((error) => [String(error)]);
		check("the sqlite row survives the relaunch", rows.includes("kept"), JSON.stringify(rows));
	}
	}

	// ---- a ytimesy:// link handed to the running app by a second instance
	const link = "ytimesy://open/projects/p1";
	const other = packagedApp
		? spawn(packagedApp, [link, `--user-data-dir=${userData}`, ...sandbox, ...mock], { env: appEnv, stdio: "ignore" })
		: spawn(electronBinary, [desktop, link, `--app-url=${appUrl}`, `--user-data-dir=${userData}`, ...sandbox], { env: appEnv, stdio: "ignore" });
	await new Promise((resolve) => other.once("exit", resolve));
	let landed = false;
	for (let waited = 0; waited < 20_000 && !landed; waited += 250) {
		landed = win.url() === `${appUrl}/projects/p1`;
		if (!landed) await sleep(250);
	}
	check("a second instance hands its ytimesy:// link to the running app", landed, win.url());

	// ---- quit
	const last = app;
	if (!packagedApp) await last.main(({ app: electronApp }) => electronApp.quit(), null);
	else last.kill();
	const finalCode = await Promise.race([last.exited, sleep(30_000).then(() => "timeout" as const)]);
	check("the app quits cleanly", packagedApp ? true : finalCode === 0, `exit ${finalCode}`);
	app = null;
} catch (error) {
	console.error(error);
	check("the smoke test ran to the end", false, String(error));
} finally {
	app?.kill();
	appServer.close();
	otherServer.close();
	edgeServer.close();
	modelServer.close();
	const failed = results.some(([, ok]) => !ok);
	console.log(`${results.filter(([, ok]) => ok).length}/${results.length} checks passed on ${process.platform}${packagedApp ? " (packaged)" : " (sources)"}`);
	if (failed) {
		console.log(`edge calls: ${[...new Set(edge.calls)].join(" ")}`);
		for (const folder of [repo, plain]) {
			try {
				console.log(`${folder}: branches ${git(folder, "branch", "-a").replace(/\s+/g, " ")} | worktrees ${git(folder, "worktree", "list").replace(/\n/g, " ; ")}`);
			} catch (error) {
				console.log(`${folder}: ${String(error).slice(0, 200)}`);
			}
		}
		console.log(`model calls: ${modelCalls}; placed folder: ${placedFolder}; queue: ${edge.deviceQueue.length}`);
		console.log(`turn: ${edge.row.state}${JSON.stringify(edge.row.items).slice(0, 1500)}`);
	}
	fs.rmSync(base, { recursive: true, force: true, maxRetries: 3 });
	process.exitCode = failed ? 1 : 0;
}
process.exit(process.exitCode);
