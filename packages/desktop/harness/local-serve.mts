/**
 * Local chats end to end in the real desktop app (docs/local-execution.md),
 * with no account, database or provider:
 *
 *   node --import tsx packages/desktop/harness/local-serve.mts          # watch
 *   HARNESS_DRIVE=1 node --import tsx packages/desktop/harness/local-serve.mts
 *
 * It makes a throwaway home with a Git repository, runs the edge's real box
 * routes over the fake edge's turn table (src/server/edge/turn-box-fake-edge.ts)
 * on a local port, a scripted Anthropic stream on another, and serves the
 * real Settings › This computer section. The app pairs through it, keeps the
 * key and folder in its keychain store, and its runner worker claims the turn
 * the page sends, runs a real command in the chat's worktree and commits.
 *
 * HARNESS_DRIVE=1 clicks through it with Playwright (pair, key, folder, send),
 * checks the worktree, the commit and the finished turn, and exits 0 or 1.
 * HARNESS_APP=<path> runs a packaged app instead of the sources.
 */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createServer, type Plugin } from "vite";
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
const PORT = Number(process.env.HARNESS_PORT ?? 5198);
const MODEL = "claude-sonnet-5-5";
const KEY = "sk-ant-harness-local-key";

// ---- a throwaway computer: home and repository --------------------------------

const base = fs.realpathSync(
	fs.mkdtempSync(path.join(os.tmpdir(), "ytimesy-local-harness-")),
);
const home = path.join(base, "home");
const repo = path.join(home, "code", "app");
fs.mkdirSync(repo, { recursive: true });
fs.writeFileSync(
	path.join(base, "gitconfig"),
	"[user]\n\tname = Harness\n\temail = harness@example.com\n[init]\n\tdefaultBranch = main\n",
);
const gitEnv = {
	...process.env,
	HOME: home,
	GIT_CONFIG_GLOBAL: path.join(base, "gitconfig"),
	GIT_CONFIG_NOSYSTEM: "1",
};
const git = (cwd: string, ...args: string[]) =>
	execFileSync("git", args, { cwd, env: gitEnv, encoding: "utf8" }).trim();
git(repo, "init", "--quiet");
fs.writeFileSync(path.join(repo, "README.md"), "# app\n");
git(repo, "add", ".");
git(repo, "commit", "--quiet", "-m", "first");

// ---- the edge: real routes over the fake turn table ----------------------------

const edge = await fakeEdge({ users: "", deviceUsers: FAKE_TURN.user_id });
edge.state.now = Date.now();
setInterval(() => {
	edge.state.now = Date.now();
}, 200).unref();
edge.row.state = "completed";
let placedFolder: string | null = null;
let modelKeys: string[] = [];
let modelCalls = 0;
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

async function body(request: http.IncomingMessage) {
	const chunks: Buffer[] = [];
	for await (const chunk of request) chunks.push(chunk as Buffer);
	return Buffer.concat(chunks);
}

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
await new Promise<void>((resolve) => edgeServer.listen(0, "127.0.0.1", resolve));
const edgeUrl = `http://127.0.0.1:${(edgeServer.address() as { port: number }).port}`;

// ---- the model: a scripted Anthropic Messages stream ----------------------------

const steps: (
	| { text: string }
	| { tool: string; input: Record<string, unknown> }
)[] = [
	{ tool: "bash", input: { command: "echo hello > hello.txt && echo wrote" } },
	{ text: "Added hello.txt on this computer." },
];
function stream(step: (typeof steps)[number], index: number) {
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
const modelServer = http.createServer(async (request, response) => {
	await body(request);
	const url = request.url ?? "";
	if (url.startsWith("/v1/models/")) {
		response.setHeader("content-type", "application/json");
		return response.end(
			JSON.stringify({ id: MODEL, type: "model", display_name: MODEL }),
		);
	}
	if (url.startsWith("/v1/messages")) {
		modelKeys.push(String(request.headers["x-api-key"] ?? ""));
		modelCalls++;
		const step = steps[Math.min(modelCalls, steps.length) - 1];
		response.setHeader("content-type", "text/event-stream");
		return response.end(stream(step as (typeof steps)[number], modelCalls));
	}
	response.writeHead(404);
	response.end();
});
await new Promise<void>((resolve) => modelServer.listen(0, "127.0.0.1", resolve));
const modelUrl = `http://127.0.0.1:${(modelServer.address() as { port: number }).port}/v1`;

// ---- the stand-in ytimesy server functions ---------------------------------------

function json(response: http.ServerResponse, value: unknown, status = 200) {
	response.statusCode = status;
	response.setHeader("content-type", "application/json");
	response.end(JSON.stringify(value));
}

let deviceName = "";
let removed = false;
function assistantText() {
	return (edge.row.items as { kind?: string; text?: string }[])
		.filter((item) => item.kind === "agentMessage" || item.kind === "notice")
		.map((item) => item.text ?? "")
		.join("\n");
}

const routes: Plugin = {
	name: "ytimesy-local-harness",
	configureServer(server) {
		server.middlewares.use(async (request, response, next) => {
			const url = request.url ?? "";
			// The app opens its origin: this harness's page is the one there.
			if (url === "/" || url.startsWith("/?")) {
				request.url = "/local.html";
				return next();
			}
			if (!url.startsWith("/harness/")) return next();
			const input = JSON.parse((await body(request)).toString() || "{}");
			if (url === "/harness/pair") {
				deviceName = input.name ?? deviceName;
				removed = false;
				edge.state.deviceRevoked = false;
				const identity = await issueDeviceIdentity(
					edge.keys.privateKey,
					{ userId: FAKE_TURN.user_id, deviceId: FAKE_DEVICE },
					Date.now(),
				);
				return json(response, {
					deviceId: FAKE_DEVICE,
					identity,
					edgeUrl,
					expiresAt: Date.now() + 30 * 24 * 3600_000,
				});
			}
			if (url === "/harness/devices")
				return json(response, {
					enabled: true,
					devices:
						deviceName && !removed
							? [
									{
										id: FAKE_DEVICE,
										name: deviceName,
										platform: process.platform,
										online: edge.state.deviceSeen > 0,
										running: 0,
									},
								]
							: [],
				});
			if (url === "/harness/remove") {
				removed = true;
				edge.state.deviceRevoked = true;
				return json(response, { removed: true });
			}
			if (url === "/harness/placement")
				return json(response, {
					place: "device",
					deviceId: FAKE_DEVICE,
					folder: placedFolder,
				});
			if (url === "/harness/move") return json(response, { moved: true });
			if (url === "/harness/send") {
				if (!input.folder)
					return json(response, "Add a folder first.", 400);
				placedFolder = input.folder;
				fs.rmSync(path.join("/tmp/ytimesy-api-command-scopes", FAKE_TURN.id), {
					recursive: true,
					force: true,
				});
				const queued: FakeRow = {
					...edge.row,
					state: "queued",
					executor: "device",
					device_id: FAKE_DEVICE,
					connection_id: null,
					connection_revision: localRevision("anthropic"),
					model_id: MODEL,
					messages: [{ role: "user", content: "add hello.txt" }],
					items: [
						{ kind: "userMessage", id: FAKE_ITEMS_FROM, text: "add hello.txt" } as never,
					],
				};
				edge.deviceQueue.push(queued);
				return json(response, { queued: true });
			}
			if (url === "/harness/turn")
				return json(response, {
					state: edge.deviceQueue.length ? "queued" : edge.row.state,
					text: assistantText(),
				});
			next();
		});
	},
};

const vite = await createServer({
	configFile: false,
	root: here,
	server: {
		port: PORT,
		strictPort: true,
		host: "127.0.0.1",
		fs: { allow: [path.resolve(here, "../../..")] },
	},
	resolve: {
		alias: [
			{ find: /^#\/(.*)$/, replacement: path.resolve(here, "../../../src/$1") },
			{
				find: /^.*\/local-devices\.fn$/,
				replacement: path.join(here, "local-server-fns.ts"),
			},
			{
				find: "@tanstack/react-start",
				replacement: path.join(here, "react-start.ts"),
			},
		],
	},
	plugins: [routes],
	logLevel: "warn",
});
await vite.listen();
const appUrl = `http://localhost:${PORT}`;
const pageUrl = `${appUrl}/local.html`;
console.log(`Local harness: ${pageUrl}  edge ${edgeUrl}  model ${modelUrl}  repo ${repo}`);

const appEnv: Record<string, string> = {
	...(gitEnv as Record<string, string>),
	YTIMESY_LOCAL_MODEL_BASE_URL: modelUrl,
	YTIMESY_LOCAL_POLL_MS: "1000",
	// The native push / send / pair question has no one to click it here
	// (unpackaged runs only: an installed app ignores this, dev-hooks.ts).
	YTIMESY_DEV_AUTO_CONFIRM: "1",
	ELECTRON_ENABLE_LOGGING: "1",
	XDG_CONFIG_HOME: path.join(base, "config"),
	// The run goes through the key it adds, whether or not this machine has
	// Claude Code installed (a missing binary reads as "not installed").
	YTIMESY_CLAUDE_BIN: path.join(base, "no-claude-here"),
};
const desktop = path.resolve(here, "..");
// The app keeps its store under the OS config folder (here, the throwaway one).
const userData = path.join(base, "config", "ytimesy");

async function shutdown(code: number) {
	await vite.close();
	edgeServer.close();
	modelServer.close();
	process.exit(code);
}

if (process.env.HARNESS_DRIVE === "1") {
	const playwright = await import("playwright-core");
	const packaged = process.env.HARNESS_APP;
	type Page = import("playwright-core").Page;
	let page: Page;
	let close: () => Promise<void>;
	let dump: () => Promise<string> = async () => "";
	if (packaged) {
		// A shipped app's fuses turn off the Node inspector Playwright's Electron
		// support needs: the page is driven over Chromium's debugging port, and
		// the folder (the OS dialog) is the one the app's store already lists.
		for (const name of ["ytimesy", "ytimesy-desktop"]) {
			fs.mkdirSync(path.join(base, "config", name), { recursive: true });
			fs.writeFileSync(
				path.join(base, "config", name, "local-chats.json"),
				JSON.stringify({ version: 1, keys: {}, folders: [repo] }),
			);
		}
		const { spawn } = await import("node:child_process");
		const debugPort = Number(process.env.HARNESS_DEBUG_PORT ?? 9333);
		const child = spawn(packaged, [`--app-url=${pageUrl}`, `--user-data-dir=${userData}`, ...(process.env.HARNESS_MOCK_KEYCHAIN ? ["--use-mock-keychain"] : []), `--remote-debugging-port=${debugPort}`, "--no-sandbox"], {
			env: appEnv,
			stdio: process.env.HARNESS_APP_LOG ? "inherit" : "ignore",
		});
		let browser: import("playwright-core").Browser | null = null;
		for (let attempt = 0; attempt < 60 && !browser; attempt++) {
			await new Promise((resolve) => setTimeout(resolve, 500));
			browser = await playwright.chromium
				.connectOverCDP(`http://127.0.0.1:${debugPort}`)
				.catch(() => null);
		}
		if (!browser) throw new Error("The packaged app did not open its debugging port.");
		const found = async () =>
			browser?.contexts().flatMap((context) => context.pages()).find((candidate) => candidate.url().startsWith(appUrl));
		let candidate = await found();
		for (let attempt = 0; attempt < 40 && !candidate; attempt++) {
			await new Promise((resolve) => setTimeout(resolve, 250));
			candidate = await found();
		}
		if (!candidate) throw new Error("The packaged app opened no page.");
		page = candidate;
		close = async () => {
			child.kill();
		};
		dump = () => page.evaluate(() => document.body.innerText);
	} else {
		const app = await playwright._electron.launch({
			executablePath: path.join(desktop, "node_modules", "electron", "dist", "electron"),
			args: [desktop, `--app-url=${pageUrl}`, "--no-sandbox"],
			env: appEnv,
			timeout: 60_000,
		});
		// The folder dialog is the OS's: answered with the repository.
		await app.evaluate(({ dialog }, folder) => {
			dialog.showOpenDialog = (async () => ({
				canceled: false,
				filePaths: [folder],
			})) as never;
		}, repo);
		page = await app.firstWindow();
		close = () => app.close();
		dump = () => page.evaluate(() => document.body.innerText);
	}
	const fail = async (message: string) => {
		console.error(`FAIL: ${message}`);
		await close().catch(() => undefined);
		await shutdown(1);
	};
	try {
		page.on("console", (message) => console.log(`[page] ${message.text()}`));
		await page.waitForSelector("text=Name this computer", { timeout: 30_000 });
		await page.fill("#local-computer-name", "Harness laptop");
		await page.getByRole("button", { name: "Turn on" }).click();
		await page.waitForSelector("li.settings-row", { timeout: 15_000 });
		const anthropicRow = page.locator("li.settings-row", { hasText: "Anthropic" });
		await anthropicRow.locator("text=Add key").click();
		await anthropicRow.locator("input[type=password]").fill(KEY);
		await anthropicRow.locator("text=Save").click();
		await page.waitForSelector("text=Saved in this computer's keychain");
		if (!packaged) await page.click("text=Add project folder…");
		await page.getByText(repo, { exact: true }).waitFor();
		await page.waitForSelector("text=Ready for local chats", { timeout: 15_000 });
		// The edge saw the computer (its heartbeat) and lists it.
		await page.reload();
		await page.waitForSelector("text=Harness laptop (this computer)");
		await page.screenshot({ path: path.join(base, "settings.png") });
		const started = Date.now();
		await page.click("#send");
		await page.waitForSelector('#turn[data-state="completed"]', {
			timeout: 90_000,
		});
		const elapsed = Date.now() - started;
		await page.screenshot({ path: path.join(base, "turn.png") });
		const worktree = path.join(
			home,
			"code",
			".ytimesy-worktrees",
			`app-${FAKE_TURN.session_id.slice(0, 8)}`,
		);
		const branch = `ytimesy/local-${FAKE_TURN.session_id.slice(0, 8)}`;
		const checks: [string, boolean][] = [
			["hello.txt in the chat's worktree", fs.existsSync(path.join(worktree, "hello.txt"))],
			["committed on the chat's branch", git(repo, "show", "--name-only", "--format=", branch).includes("hello.txt")],
			["the user's checkout untouched", !fs.existsSync(path.join(repo, "hello.txt")) && git(repo, "status", "--porcelain") === ""],
			["model reached with this computer's key", modelKeys.length >= 2 && modelKeys.every((key) => key === KEY)],
			["the agent's reply in the chat", assistantText().includes("Added hello.txt")],
			["the key never in the app's store as plain text", !fs.readFileSync(path.join(userData, "local-chats.json"), "utf8").includes(KEY)],
		];
		if (checks.some(([, ok]) => !ok)) console.log(`items: ${JSON.stringify(edge.row.items).slice(0, 4000)}`);
		for (const [label, ok] of checks) console.log(`${ok ? "ok  " : "FAIL"} ${label}`);
		console.log(`turn completed in ${elapsed} ms; edge calls: ${[...new Set(edge.calls)].join(" ")}`);
		console.log(`screenshots: ${base}/settings.png ${base}/turn.png`);
		// Turning the computer off stops the runner.
		await page.click("text=Turn off");
		await page.waitForSelector("text=Name this computer");
		await close();
		await shutdown(checks.every(([, ok]) => ok) ? 0 : 1);
	} catch (error) {
		console.error((await dump().catch(() => "")).slice(0, 3000));
		console.error(`edge calls: ${edge.calls.join(" ")}`);
		console.error(`turn: ${edge.row.state} ${JSON.stringify(edge.row.items).slice(0, 2000)}`);
		await fail(error instanceof Error ? (error.stack ?? error.message) : String(error));
	}
} else {
	const { spawn } = await import("node:child_process");
	const electron = path.join(desktop, "node_modules", ".bin", "electron");
	const app = spawn(electron, [desktop, `--app-url=${pageUrl}`], {
		env: appEnv,
		stdio: "inherit",
	});
	app.on("exit", () => void shutdown(0));
}
