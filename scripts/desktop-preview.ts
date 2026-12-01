// The desktop app on the real web app, signed in, with no hosted services:
// serves a production build of the web Worker locally (as the first-paint
// guard does: wrangler dev --local, a throwaway Postgres with every migration,
// fixture chats), opens the desktop app on it, and walks through local chats
// (Settings › This computer, then a new chat's composer), taking screenshots.
//
//   YTIMESY_TARGET=cloudflare pnpm build
//   node --import tsx scripts/desktop-preview.ts --shots /tmp/desktop-preview
//   ... --hold        # leave the app open afterwards
//
// Needs Docker (the database) and the desktop's Electron
// (packages/desktop: pnpm install, node build.mjs). Pairing works (the Worker
// signs the identity with a throwaway key); the edge is not run, so the
// computer stays "ready" without claiming turns.
import { type ChildProcess, execFileSync, spawn } from "node:child_process";
import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readdir, readFile, writeFile } from "node:fs/promises";
import {
	createServer as createHttpServer,
	type IncomingMessage,
} from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { parseArgs } from "node:util";
import { gunzipSync } from "node:zlib";
import { _electron, type Page } from "playwright-core";
import { generateTurnBoxKeyPair } from "../src/domain/turn-box-grant";
import { FIRST_PAINT_CHATS } from "./first-paint/fixtures";
import { freshDatabase } from "./rehearsal/db";
import { applyRehearsalEnvironment } from "./rehearsal/env";

const { values } = parseArgs({
	options: {
		dist: { type: "string", default: "dist" },
		port: { type: "string", default: "8799" },
		shots: { type: "string", default: join(tmpdir(), "desktop-preview") },
		hold: { type: "boolean", default: false },
		/** Only sign in and open the app: for a person to try it (implies --hold). */
		try: { type: "boolean", default: false },
		/** Open the app signed in, to use it (no Playwright). */
		dev: { type: "boolean", default: false },
		/** Screenshots of the desktop app's screens in a plain Chrome, for a look at their quality. */
		ui: { type: "boolean", default: false },
		/** Another device: a plain Chrome starts a chat on a paired computer (no desktop app). */
		browser: { type: "boolean", default: false },
		/** Run the browser sign-in end to end (the provider's own pages stood in for), then exit. */
		"sign-in-check": { type: "boolean", default: false },
		/** With --dev: open the app signed out, to see the sign-in screen. */
		"signed-out": { type: "boolean", default: false },
	},
});
const root = resolve(import.meta.dirname, "..");
const dist = resolve(values.dist);
const origin = `http://127.0.0.1:${values.port}`;
const shots = values.shots;
await mkdir(shots, { recursive: true });

async function seed() {
	const { seedOwner, createRehearsalUser } = await import("./rehearsal/seed");
	const { harnessVariantFromFlags } = await import(
		"../src/domain/harness-variant"
	);
	const { insertAgentSession } = await import(
		"../src/server/adapters/agent-sessions"
	);
	const { database } = await import("../src/server/adapters/database");
	const { recordLegalAcceptance } = await import(
		"../src/server/adapters/legal-acceptance"
	);
	const owner = await seedOwner();
	const user = await createRehearsalUser(
		owner,
		"desktop preview",
		harnessVariantFromFlags(),
	);
	await recordLegalAcceptance(user.userId, "signup");
	const chats: Record<string, string> = {};
	for (const [index, chat] of FIRST_PAINT_CHATS.entries()) {
		const session = await insertAgentSession({
			userId: user.userId,
			projectId: user.projectId,
			workspaceId: user.workspaceId,
			harness: "api",
			title: chat.title,
			listedModelId: "gpt-6.1-sol",
		});
		await database().query(
			`update agent_session set status='ready', items=$2::jsonb,
				updated_at=now() - make_interval(hours => $3), created_at=now() - make_interval(hours => $3)
			 where id=$1`,
			[session.id, JSON.stringify(chat.items), index + 1],
		);
		chats[chat.key] = session.id;
	}
	const token = randomBytes(24).toString("base64url");
	await database().query(
		`insert into auth_session(id,"expiresAt",token,"updatedAt","userId") values($1,now()+interval '1 day',$2,now(),$3)`,
		[randomUUID(), token, user.userId],
	);
	const signature = createHmac("sha256", process.env.BETTER_AUTH_SECRET ?? "")
		.update(token)
		.digest("base64");
	return { chats, cookie: encodeURIComponent(`${token}.${signature}`) };
}

async function startWorker(work: string, databaseUrl: string, env: string) {
	const built = JSON.parse(
		await readFile(join(dist, "server", "wrangler.json"), "utf8"),
	);
	for (const key of ["services", "vpc_networks", "artifacts", "send_email"])
		delete built[key];
	const config = join(dist, "server", "wrangler.desktop-preview.json");
	await writeFile(config, JSON.stringify(built));
	const envFile = join(work, "worker.env");
	await writeFile(envFile, env);
	const server = spawn(
		join(root, "node_modules/.bin/wrangler"),
		[
			"dev",
			"--local",
			"-c",
			config,
			"--env-file",
			envFile,
			"--port",
			values.port,
			"--ip",
			"127.0.0.1",
			"--inspector-port",
			"0",
			"--show-interactive-dev-session=false",
		],
		{
			cwd: root,
			env: {
				...process.env,
				CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE: databaseUrl,
				WRANGLER_SEND_METRICS: "false",
			},
			stdio: ["ignore", "pipe", "pipe"],
		},
	);
	let log = "";
	server.stdout?.on("data", (chunk) => {
		log += chunk;
	});
	server.stderr?.on("data", (chunk) => {
		log += chunk;
	});
	setInterval(
		() => void writeFile(join(shots, "worker.log"), log).catch(() => undefined),
		2000,
	).unref();
	for (let attempt = 0; attempt < 90; attempt++) {
		if (server.exitCode !== null) break;
		const status = await fetch(`${origin}/privacy`)
			.then((response) => response.status)
			.catch(() => 0);
		if (status === 200) return server;
		await delay(1000);
	}
	server.kill();
	throw new Error(`The local Worker did not start.\n${log.slice(-3000)}`);
}

const work = await mkdtemp(join(tmpdir(), "ytimesy-desktop-preview-"));
// One database per port: a second preview never wipes a running one.
const databaseUrl = await freshDatabase(root, `desktop_preview_${values.port}`);
const before = { ...process.env };
applyRehearsalEnvironment(databaseUrl);
const keys = await generateTurnBoxKeyPair();
Object.assign(process.env, {
	APP_URL: origin,
	BETTER_AUTH_URL: origin,
	YTIMESY_LOCAL_DEVICES: "*",
	// Every send opens the machine provider's client (runWithMachines); a
	// local chat never calls it, so a placeholder key is enough here.
	FREESTYLE_API_KEY: "desktop-preview-unused",
	TURN_BOX_EDGE_PRIVATE_KEY: keys.privateKey,
	TURN_BOX_EDGE_PUBLIC_KEY: keys.publicKey,
	// The device API is served by this script (below), over this database.
	YTIMESY_DEVICE_EDGE_URL: `http://127.0.0.1:${Number(values.port) + 100}`,
});
const workerEnv = Object.entries(process.env).filter(
	([key, value]) =>
		before[key] !== value && value !== undefined && key !== "DATABASE_URL",
);

// A project folder on "this computer" for local chats.
const home = join(work, "home");
const repo = join(home, "code", "parser");
await mkdir(repo, { recursive: true });
const git = (...args: string[]) =>
	execFileSync("git", args, {
		cwd: repo,
		env: {
			...process.env,
			GIT_AUTHOR_NAME: "Preview",
			GIT_AUTHOR_EMAIL: "preview@example.com",
			GIT_COMMITTER_NAME: "Preview",
			GIT_COMMITTER_EMAIL: "preview@example.com",
		},
		stdio: "ignore",
	});
git("init", "--quiet", "-b", "main");
await writeFile(join(repo, "README.md"), "# parser\n");
git("add", ".");
git("commit", "--quiet", "-m", "first");
// Its GitHub stand-in: the repository's GitHub URL reaches this bare
// repository (the user's git config, as a mirror would), so the computer's
// push guard sees a GitHub remote: "Move to cloud" and an approved push go here.
const remote = join(work, "remote.git");
const GITHUB_URL = "https://github.com/acme/parser.git";
execFileSync("git", ["init", "--bare", "--quiet", remote]);
await writeFile(
	join(home, ".gitconfig"),
	`[url "${remote}"]\n\tinsteadOf = ${GITHUB_URL}\n`,
);
git("remote", "add", "origin", GITHUB_URL);
git("push", "--quiet", remote, "main");
const remoteMain = () =>
	execFileSync("git", ["--git-dir", remote, "rev-parse", "main"], {
		encoding: "utf8",
	}).trim();
const mainBefore = remoteMain();

// ---- the edge's device API and a scripted model, in this process ----------
// The edge's real box routes over the real database adapter (what the
// deployed edge runs, minus its Durable Object: the runner works without the
// progress socket), and an Anthropic Messages stream in place of the
// provider, so a local chat runs end to end with nothing hosted.
const edgePort = Number(values.port) + 100;
const { routeTurnBoxEdge } = await import("../src/server/edge/turn-box-routes");
const { createTurnBoxEdgeOps } = await import(
	"../src/server/adapters/turn-box-edge"
);
const { TurnBoxReplayGuard } = await import("../src/domain/turn-box-grant");
/**
 * The real ops, but the conversation coordinator (a Durable Object, only on
 * the deployed edge) answers "this turn is yours", as it does for a turn
 * nobody else holds.
 */
function previewEdgeOps() {
	const ops = createTurnBoxEdgeOps((run) => run());
	return {
		...ops,
		port: (async (turn, op, args) =>
			op === "coordinateTurn"
				? { served: true, result: true }
				: ops.port(turn, op, args)) as typeof ops.port,
	};
}
const edgeDeps = {
	publicKey: keys.publicKey,
	privateKey: keys.privateKey,
	boxUsers: new Set<string>(),
	deviceUsers: new Set(["*"]),
	ops: previewEdgeOps(),
	replay: new TurnBoxReplayGuard(),
	forwardSocket: async () => new Response(null, { status: 503 }),
};
async function readBody(request: IncomingMessage) {
	const chunks: Buffer[] = [];
	for await (const chunk of request) chunks.push(chunk as Buffer);
	return Buffer.concat(chunks);
}
const edgeServer = createHttpServer(async (request, response) => {
	try {
		const raw = await readBody(request);
		const headers = new Headers();
		for (const [name, value] of Object.entries(request.headers))
			if (typeof value === "string") headers.set(name, value);
		const answer = await routeTurnBoxEdge(
			new Request(`http://127.0.0.1:${edgePort}${request.url}`, {
				method: request.method,
				headers,
				...(raw.length ? { body: raw } : {}),
			}),
			edgeDeps as never,
		);
		const body = Buffer.from(await answer.arrayBuffer());
		if (answer.status >= 400)
			console.log(
				`edge ${answer.status} ${request.url}: ${(answer.headers.get("content-encoding") === "gzip" ? gunzipSync(body) : body).toString("utf8").slice(0, 300)}`,
			);
		response.writeHead(
			answer.status,
			Object.fromEntries(
				[...answer.headers].filter(
					([name]) => name !== "content-length" && name !== "content-encoding",
				),
			),
		);
		response.end(
			answer.headers.get("content-encoding") === "gzip"
				? gunzipSync(body)
				: body,
		);
	} catch (error) {
		console.log(`edge error: ${String(error)}`);
		response.writeHead(500);
		response.end(String(error));
	}
});
await new Promise<void>((done) =>
	edgeServer.listen(edgePort, "127.0.0.1", done),
);

const MODEL = "claude-sonnet-5-5";
const HELPER_BRIEF = "Add notes.txt with the word notes, then report.";
const steps: ({ text: string } | { tool: string; input: object })[] = [
	{ tool: "bash", input: { command: "echo hello > hello.txt && echo wrote" } },
	{ text: "Added hello.txt on this computer." },
	// The next turn: the agent's own push to main is refused on this computer
	// and it asks; the push card is answered in the app.
	{
		tool: "bash",
		input: {
			command:
				"echo pushed > pushed.txt && git add pushed.txt && git -c user.name=A -c user.email=a@b.c commit -qm 'Add pushed.txt' && git push origin HEAD:main",
		},
	},
	{
		tool: "request_push_approval",
		input: { repo: "acme/parser", branch: "main", summary: "Add pushed.txt" },
	},
	{ text: "Asked you to approve the push to main." },
	// The next turn starts a writer helper; its report wakes this chat.
	{
		tool: "agent",
		input: { role: "writer", title: "Write notes", brief: HELPER_BRIEF },
	},
	{ text: "A helper is writing notes." },
	{ text: "The helper's notes are ready." },
];
/** The helper's own chat (its first message is its brief). */
const helperSteps: typeof steps = [
	{ tool: "bash", input: { command: "echo notes > notes.txt && echo ok" } },
	{ text: "Wrote notes.txt." },
];
let modelCalls = 0;
let helperCalls = 0;
/** The first user message's text: which chat a model request is for. */
function firstUserText(body: string) {
	try {
		const first = (
			JSON.parse(body) as {
				messages?: { role: string; content: string | { text?: string }[] }[];
			}
		).messages?.find((message) => message.role === "user");
		const content = first?.content;
		return typeof content === "string"
			? content
			: (content ?? []).map((block) => block.text ?? "").join("");
	} catch {
		return "";
	}
}
const modelKeys: string[] = [];
function stream(step: (typeof steps)[number], index: number) {
	const event = (type: string, data: object) =>
		`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`;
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
const modelServer = createHttpServer(async (request, response) => {
	const body = (await readBody(request)).toString("utf8");
	const url = request.url ?? "";
	if (url.startsWith("/v1/models/")) {
		response.setHeader("content-type", "application/json");
		return response.end(
			JSON.stringify({ id: MODEL, type: "model", display_name: MODEL }),
		);
	}
	if (url.startsWith("/v1/messages")) {
		modelKeys.push(String(request.headers["x-api-key"] ?? ""));
		response.setHeader("content-type", "text/event-stream");
		if (firstUserText(body).includes(HELPER_BRIEF)) {
			helperCalls++;
			const step = helperSteps[Math.min(helperCalls, helperSteps.length) - 1];
			return response.end(
				stream(step as (typeof steps)[number], 1000 + helperCalls),
			);
		}
		modelCalls++;
		const step = steps[Math.min(modelCalls, steps.length) - 1];
		return response.end(stream(step as (typeof steps)[number], modelCalls));
	}
	response.writeHead(404);
	response.end();
});
await new Promise<void>((done) => modelServer.listen(0, "127.0.0.1", done));
const modelUrl = `http://127.0.0.1:${(modelServer.address() as { port: number }).port}/v1`;

let server: ChildProcess | undefined;
const { chats, cookie } = await seed();
server = await startWorker(
	work,
	databaseUrl,
	[...workerEnv, ["DATABASE_URL", "hyperdrive"]]
		.map(([key, value]) => `${key}=${JSON.stringify(value)}`)
		.join("\n"),
);
console.log(`Web app: ${origin}`);
if (process.env.PREVIEW_DEBUG) console.log(`COOKIE ${cookie}`);

if (values["sign-in-check"]) {
	// The app's real loopback and exchange against this Worker's real start,
	// finish and exchange routes. Only GitHub's own pages are stood in for:
	// "the browser, signed in at GitHub" is the seeded session.
	const { startBrowserSignIn, exchangeRequest } = await import(
		"../packages/desktop/src/browser-sign-in"
	);
	const fail = (message: string): never => {
		console.log(`SIGN-IN CHECK FAILED: ${message}`);
		server?.kill();
		process.exit(1);
	};
	const result = await new Promise<
		Awaited<ReturnType<typeof startBrowserSignIn>> extends infer _
			? { kind: string; code?: string; verifier?: string; reason?: string }
			: never
	>((resolve) => {
		void startBrowserSignIn({
			appOrigin: origin,
			provider: "github",
			returnTo: "/",
			onResult: resolve,
			openExternal: async (startUrl) => {
				// 1. The browser opens the start link: a redirect to GitHub.
				const start = await fetch(startUrl, { redirect: "manual" });
				const location = start.headers.get("location") ?? "";
				if (start.status !== 302 || !location.startsWith("https://github.com/"))
					return fail(`start gave ${start.status} ${location}`);
				const pending = start.headers
					.getSetCookie()
					.map((line) => line.split(";")[0])
					.filter((pair) => pair?.startsWith("ytimesy_desktop_sign_in="));
				if (pending.length !== 1) return fail("no pending cookie");
				// 2. GitHub sends the browser back, signed in: the finish route.
				const finish = await fetch(`${origin}/api/auth/desktop/finish`, {
					redirect: "manual",
					headers: {
						cookie: `${pending[0]}; better-auth.session_token=${cookie}`,
					},
				});
				const back = finish.headers.get("location") ?? "";
				if (finish.status !== 302 || !back.startsWith("http://127.0.0.1:"))
					return fail(`finish gave ${finish.status} ${back}`);
				// 3. The browser follows it to the app's loopback.
				await fetch(back);
			},
		});
	});
	if (result.kind !== "code" || !result.code || !result.verifier)
		fail(`no code: ${result.reason ?? result.kind}`);
	// 4. The app spends the code with its verifier: a session of its own.
	const exchange = exchangeRequest(origin, {
		code: result.code as string,
		verifier: result.verifier as string,
	});
	const headers = Object.fromEntries(
		exchange.extraHeaders
			.split("\n")
			.filter(Boolean)
			.map((line) => line.split(": ") as [string, string]),
	);
	const spent = await fetch(exchange.url, { redirect: "manual", headers });
	const session = spent.headers
		.getSetCookie()
		.map((line) => line.split(";")[0])
		.find((pair) => pair?.startsWith("better-auth.session_token="));
	if (spent.status !== 302 || !session) fail(`exchange gave ${spent.status}`);
	const me = await fetch(`${origin}/api/auth/get-session`, {
		headers: { cookie: session as string },
	});
	const user = ((await me.json()) as { user?: { email?: string } } | null)
		?.user;
	if (!user?.email) fail("the new session is not signed in");
	// 5. The code is single use, and a wrong verifier gets nothing.
	const again = await fetch(exchange.url, { redirect: "manual", headers });
	if (again.headers.getSetCookie().length > 0) fail("a code was spent twice");
	console.log(`SIGN-IN CHECK PASSED: the app is signed in as ${user?.email}`);
	server?.kill();
	process.exit(0);
}
const desktop = join(root, "packages", "desktop");
if (values.ui) {
	const { chromium } = await import("playwright-core");
	const browser = await chromium.launch({ channel: "chrome", headless: true });
	const probe = await browser.newPage();
	const userAgent = `${await probe.evaluate(() => navigator.userAgent)} ytimesy-desktop/0.1.0`;
	await probe.close();
	const state = (paired: boolean, patch: Record<string, unknown> = {}) => ({
		paired,
		deviceId: paired ? "5b1f6c1e-2c53-4a8e-9b6d-0d5d7f3a1c11" : null,
		expiresAt: paired ? Date.now() + 86_400_000 : null,
		runner: paired ? "running" : "off",
		running: 0,
		providers: paired ? ["claude-code", "codex", "anthropic"] : [],
		planModels: { codex: [{ id: "gpt-6.2-sol", label: "GPT-6.2 Sol" }] },
		claudeCode: "2.1.321 (Claude Code)",
		logins: {
			codexCli: { version: "0.161.0", login: true },
			grokCli: { version: "1.0.46", login: true },
			xaiEnvKey: true,
		},
		detected: ["codex", "xai"],
		git: "2.45.2",
		keychain: "system",
		folders: paired ? ["/Users/me/code/site"] : [],
		...patch,
	});
	const bridge = (
		paired: boolean,
		patch: Record<string, unknown> = {},
	) => `window.ytimesyDesktop = {
		version: 1, platform: "darwin", appVersion: "0.1.0",
		listLocalSessions: async () => ({ sessions: [] }),
		planHandoff: async () => ({}), runHandoff: async () => ({}), cancelHandoff: async () => ({}),
		onHandoffProgress: () => () => {}, onAppEvent: () => () => {}, focusWindow() {},
		signIn: async () => {},
		local: { status: async () => (${JSON.stringify(state(paired, patch))}), onStatus: () => () => {},
			pair: async () => {}, unpair: async () => {}, setKey: async () => {},
			addFolder: async () => {}, removeFolder: async () => {}, checkClaudeCode: async () => {}, useLogin: async () => {} },
	};`;
	const sizes = [
		["wide", { width: 1280, height: 860 }],
		["narrow", { width: 760, height: 720 }],
	] as const;
	const shoot = async (
		name: string,
		opts: {
			signedIn: boolean;
			paired?: boolean;
			/** A taller window, to see a whole page. */
			tall?: boolean;
			/** Overrides for the desktop's reported local state. */
			patch?: Record<string, unknown>;
			path?: string;
			dismissPrivacy?: boolean;
			/** A key to press before the picture. */
			keys?: string;
			/** Something to do before the picture (open a picker). */
			act?: (page: Page) => Promise<void>;
		},
	) => {
		if (process.env.PREVIEW_ONLY && !name.includes(process.env.PREVIEW_ONLY))
			return;
		for (const [label, base] of sizes) {
			const viewport = opts.tall
				? { width: base.width, height: base.height + 420 }
				: base;
			const context = await browser.newContext({ viewport, userAgent });
			if (opts.signedIn)
				await context.addCookies([
					{ name: "better-auth.session_token", value: cookie, url: origin },
				]);
			await context.addInitScript(bridge(opts.paired ?? false, opts.patch));
			const page = await context.newPage();
			await page.goto(`${origin}${opts.path ?? "/"}`);
			await delay(opts.signedIn ? 6000 : 3000);
			if (opts.dismissPrivacy)
				await page
					.getByRole("button", { name: "Continue" })
					.click({ timeout: 3000 })
					.catch(() => undefined);
			if (opts.keys) await page.keyboard.press(opts.keys);
			await opts
				.act?.(page)
				.catch((error: unknown) => console.log(`act: ${error}`));
			await delay(1500);
			await page.screenshot({ path: join(shots, `ui-${name}-${label}.png`) });
			console.log(`shot ui-${name}-${label}`);
			await context.close();
		}
	};
	// A cold Worker answers the first signed-in page too late: warm it up.
	{
		const warm = await browser.newContext({ userAgent });
		await warm.addCookies([
			{ name: "better-auth.session_token", value: cookie, url: origin },
		]);
		const page = await warm.newPage();
		await page.goto(`${origin}/?settings=computer`);
		await delay(8000);
		await warm.close();
	}
	await shoot("welcome", { signedIn: false });
	await shoot("home-privacy", { signedIn: true });
	await shoot("home-first-run", { signedIn: true, dismissPrivacy: true });
	await shoot("settings-off", {
		signedIn: true,
		path: "/?settings=computer",
		dismissPrivacy: true,
	});
	await shoot("settings-on", {
		signedIn: true,
		paired: true,
		path: "/?settings=computer",
		dismissPrivacy: true,
	});
	// Settings › This computer, one state at a time.
	const nothing = {
		providers: [],
		claudeCode: null,
		logins: {
			codexCli: { version: null, login: false },
			grokCli: { version: null, login: false },
			xaiEnvKey: false,
		},
		folders: [],
	};
	// The mock bridge reports a paired computer; the server must know it too, or
	// Settings treats the pairing as stale and shows it off.
	const { database: previewDatabase } = await import(
		"../src/server/adapters/database"
	);
	const previewOwner = (
		await previewDatabase().query<{ userId: string }>(
			`select "userId" from auth_session limit 1`,
		)
	).rows[0]?.userId;
	if (previewOwner)
		await previewDatabase().query(
			`insert into local_device(id,user_id,name,platform,last_seen_at,capabilities)
			 values ('5b1f6c1e-2c53-4a8e-9b6d-0d5d7f3a1c11',$1,'My Mac','darwin',now(),'{}'::jsonb)
			 on conflict (id) do nothing`,
			[previewOwner],
		);
	const computer = (name: string, paired: boolean, patch: object) =>
		shoot(`computer-${name}`, {
			tall: true,
			act: async (page) => {
				await page.locator(".local-footer").scrollIntoViewIfNeeded();
			},
			signedIn: true,
			paired,
			patch: patch as Record<string, unknown>,
			path: "/?settings=computer",
			dismissPrivacy: true,
		});
	await computer("off", false, {});
	await computer("on-nothing", true, nothing);
	await computer("on-claude-folder", true, {
		...nothing,
		providers: ["claude-code"],
		claudeCode: "2.1.321 (Claude Code)",
		folders: ["/Users/me/code/site"],
	});
	await computer("long-path", true, {
		...nothing,
		providers: ["claude-code"],
		claudeCode: "2.1.321 (Claude Code)",
		folders: [
			"/Users/het/Documents/Projects/client-work/2026/very-long-folder-name-for-the-marketing-site-redesign",
			"/Users/me/code/api",
		],
	});
	await computer("codex-found", true, {
		...nothing,
		logins: {
			...nothing.logins,
			codexCli: { version: "0.161.0", login: true },
		},
	});
	await computer("grok-env-and-cli", true, {
		...nothing,
		logins: {
			codexCli: { version: null, login: false },
			grokCli: { version: "1.0.46", login: true },
			xaiEnvKey: false,
		},
	});
	await shoot("new-chat", {
		signedIn: true,
		paired: true,
		dismissPrivacy: true,
	});
	// Static pages the app shows itself (no web app behind them).
	const staticPage = async (name: string, file: string, query: string) => {
		for (const [label, viewport] of sizes) {
			const context = await browser.newContext({ viewport });
			const page = await context.newPage();
			await page.goto(`file://${join(desktop, "src", file)}?${query}`);
			await delay(600);
			await page.screenshot({ path: join(shots, `ui-${name}-${label}.png`) });
			console.log(`shot ui-${name}-${label}`);
			await context.close();
		}
	};
	const target = encodeURIComponent(origin);
	await staticPage(
		"signin-wait",
		"sign-in-wait.html",
		`provider=github&start=${target}&back=${target}`,
	);
	await staticPage(
		"signin-failed",
		"sign-in-wait.html",
		`provider=google&error=timeout&back=${target}`,
	);
	await staticPage("offline", "offline.html", `target=${target}&retryMs=8000`);
	// A long computer name and folder path, and the new chat's pickers.
	const { database } = await import("../src/server/adapters/database");
	const owner = (
		await database().query<{ userId: string }>(
			`select "userId" from auth_session limit 1`,
		)
	).rows[0]?.userId;
	const longName = "Het's MacBook Pro with a very long computer name (work)";
	const longPath =
		"/Users/het/Documents/Projects/client-work/2026/very-long-folder-name-for-the-marketing-site-redesign";
	if (owner)
		await database().query(
			`insert into local_device(id,user_id,name,platform,last_seen_at,capabilities) values
			 (gen_random_uuid(),$1,$2,'darwin',now(),$3::jsonb),
			 (gen_random_uuid(),$1,'Old desktop','win32',now()-interval '1 hour',$3::jsonb)`,
			[
				owner,
				longName,
				JSON.stringify({
					providers: ["openai"],
					folders: [{ name: "site", path: longPath }],
				}),
			],
		);
	for (const [label, viewport] of sizes) {
		const context = await browser.newContext({ viewport, userAgent });
		await context.addCookies([
			{ name: "better-auth.session_token", value: cookie, url: origin },
		]);
		await context.addInitScript(
			bridge(true).replace('"/Users/me/code/site"', JSON.stringify(longPath)),
		);
		const page = await context.newPage();
		await page.goto(origin);
		await delay(6000);
		await page
			.getByRole("button", { name: "Continue" })
			.click({ timeout: 3000 })
			.catch(() => undefined);
		await delay(500);
		await page.keyboard.press("Meta+Shift+O");
		await delay(2500);
		const snap = async (name: string) => {
			await page.screenshot({ path: join(shots, `ui-${name}-${label}.png`) });
			console.log(`shot ui-${name}-${label}`);
		};
		await snap("newchat-composer");
		const where = page.locator("[data-kind=where-it-runs]");
		if (await where.count()) {
			await where
				.getByRole("button")
				.first()
				.click()
				.catch(() => undefined);
			await delay(600);
			await snap("where-it-runs-open");
			await page.keyboard.press("Escape");
		}
		// Send a message, to reach the model card if a send can be blocked.
		const box = page.getByPlaceholder("What would you like to work on?");
		if (await box.count()) {
			await box.fill("fix the login bug");
			await box.press("Enter");
			await delay(2500);
			await snap("send-blocked");
		}
		await page.goto(`${origin}/?settings=computer`);
		await delay(5000);
		await snap("settings-long-path");
		await page.keyboard.press("Tab");
		await page.keyboard.press("Tab");
		await snap("settings-focus");
		await context.close();
	}
	await shoot("local-model-picker", {
		signedIn: true,
		paired: true,
		dismissPrivacy: true,
		act: async (page) => {
			await page.keyboard.press("Control+Shift+O");
			await page.getByPlaceholder("What would you like to work on?").waitFor();
			const where = page.locator("[data-kind=where-it-runs]");
			await where.waitFor({ timeout: 15_000 });
			await where.getByRole("button").first().click();
			await page
				.getByRole("option")
				.filter({ hasText: "This computer" })
				.click();
			await page.locator("#session-harness-select").click();
			await page.locator("[data-local-source]").first().waitFor();
		},
	});
	await browser.close();
	server?.kill();
	process.exit(0);
}
if (values.browser) {
	// Another device: a plain browser (no desktop app) starts a chat on one of
	// the user's paired computers, as that computer last reported it.
	const { chromium } = await import("playwright-core");
	const { database } = await import("../src/server/adapters/database");
	const owner = (
		await database().query<{ userId: string }>(
			`select "userId" from auth_session limit 1`,
		)
	).rows[0]?.userId;
	if (!owner) throw new Error("No user to pair computers for.");
	const offer = (folders: object[]) =>
		JSON.stringify({ providers: ["anthropic"], folders });
	// The remote computer's folder is the preview's real repository, so its
	// runner (below) can work in it when the chat is claimed.
	const miniFolder = { name: "parser", path: repo };
	const devices = await database().query<{ id: string; name: string }>(
		`insert into local_device(id,user_id,name,platform,last_seen_at,capabilities) values
		 (gen_random_uuid(),$1,'Mac mini','darwin',now(),$2::jsonb),
		 (gen_random_uuid(),$1,'Old desktop','win32',now()-interval '1 hour',$2::jsonb),
		 (gen_random_uuid(),$1,'Bare laptop','linux',now(),$3::jsonb)
		 returning id,name`,
		[owner, offer([miniFolder]), offer([])],
	);
	const browser = await chromium.launch({ channel: "chrome", headless: true });
	const context = await browser.newContext({
		viewport: { width: 1280, height: 860 },
	});
	await context.addCookies([
		{ name: "better-auth.session_token", value: cookie, url: origin },
	]);
	const page = await context.newPage();
	const check = (label: string, ok: boolean) => {
		console.log(`${ok ? "ok  " : "FAIL"} ${label}`);
		if (!ok) process.exitCode = 1;
	};
	try {
		await page.goto(origin);
		await page.getByText("Short chat").first().waitFor({ timeout: 30_000 });
		// A browser's first visit: the privacy choice and the cookie banner.
		await page.getByRole("button", { name: "Reject all" }).click();
		await page.getByRole("button", { name: "Continue" }).click();
		await page.getByText("Short chat").first().waitFor();
		await page.keyboard.press("Meta+Shift+O");
		await page
			.getByPlaceholder("What would you like to work on?")
			.waitFor({ timeout: 10_000 })
			.catch(() =>
				page.locator(".sidebar-section-add").first().click({ force: true }),
			);
		await page.getByPlaceholder("What would you like to work on?").waitFor();
		const where = page.locator("[data-kind=where-it-runs]");
		await where.waitFor({ timeout: 30_000 });
		check(
			"a browser has no set-up line for a computer it is not on",
			(await page.getByText("This computer: set up").count()) === 0,
		);
		await where.getByRole("button").first().click();
		const options = page.getByRole("option");
		check(
			"Cloud and the online computer can be picked",
			!(await options.filter({ hasText: "Cloud" }).isDisabled()) &&
				!(await options.filter({ hasText: "Mac mini" }).isDisabled()),
		);
		check(
			"an offline computer is disabled and says offline",
			(await options.filter({ hasText: "Old desktop" }).isDisabled()) &&
				(await options
					.filter({ hasText: "Old desktop" })
					.getByText("offline")
					.count()) === 1,
		);
		check(
			"a computer with no folder is disabled",
			await options.filter({ hasText: "Bare laptop" }).isDisabled(),
		);
		await page.screenshot({
			path: join(shots, "20-browser-where-it-runs.png"),
		});
		await options.filter({ hasText: "Mac mini" }).click();
		await page
			.locator("[data-kind=local-folder]")
			.getByText("parser")
			.waitFor();
		await page.screenshot({
			path: join(shots, "21-browser-remote-computer.png"),
		});
		page.on("console", (message) => {
			if (message.type() === "error" || message.type() === "warning")
				console.log(`[page ${message.type()}] ${message.text().slice(0, 400)}`);
		});
		page.on("response", (response) => {
			if (response.status() >= 400)
				console.log(
					`[http ${response.status()}] ${response.url().slice(0, 160)}`,
				);
		});
		await page
			.getByPlaceholder("What would you like to work on?")
			.fill("Add hello.txt");
		await page.getByRole("button", { name: "Send", exact: true }).click();
		const miniId = devices.rows.find((row) => row.name === "Mac mini")?.id;
		// The first send from a plain browser: the chat is placed on the
		// computer, and a device turn (never a Durable Object one) is queued.
		let sent: {
			execution_place: string;
			device_id: string | null;
			device_folder: string | null;
			executor: string | null;
			turn_device: string | null;
			state: string | null;
			id: string;
		} | null = null;
		for (let attempt = 0; attempt < 120 && !sent?.executor; attempt++) {
			await delay(500);
			sent =
				(
					await database().query(
						`select s.id,s.execution_place,s.device_id,s.device_folder,t.executor,t.device_id as turn_device,t.state
						 from agent_session s join api_turn t on t.session_id=s.id
						 
						 order by t.created_at desc limit 1`,
					)
				).rows[0] ?? null;
		}
		await page.screenshot({ path: join(shots, "22-browser-sent.png") });
		check(
			"the chat is placed on the computer, in its folder",
			sent?.execution_place === "device" &&
				sent.device_id === miniId &&
				sent.device_folder === repo,
		);
		check(
			"a device turn is queued for that computer, not a Durable Object one",
			sent?.executor === "device" && sent.turn_device === miniId,
		);
		// That computer's runner (the app's, in this process) claims it, and
		// the reply reaches the chat in the browser.
		const { issueDeviceIdentity } = await import(
			"../src/domain/turn-box-grant"
		);
		const { startDeviceRunner } = await import(
			"../src/server/jobs/device-runner"
		);
		const runner = startDeviceRunner({
			edgeUrl: `http://127.0.0.1:${edgePort}`,
			identity: await issueDeviceIdentity(keys.privateKey, {
				userId: owner,
				deviceId: miniId as string,
			}),
			logins: { apiKey: async () => "sk-ant-preview-key" },
			allowed: (folder) => folder === repo,
			modelBaseUrl: { anthropic: modelUrl },
			name: "Mac mini",
			pollMs: 1_000,
		});
		try {
			await page
				.getByText("Added hello.txt on this computer.")
				.first()
				.waitFor({ timeout: 90_000 });
			check("the computer's runner claimed the turn and answered", true);
		} finally {
			await runner.stop();
		}
		await page.screenshot({ path: join(shots, "23-browser-reply.png") });
		// A follow-up from the browser queues another device turn for the same
		// computer (the chat's place stays), not a cloud one.
		await page
			.getByPlaceholder(/Follow up…/)
			.first()
			.fill("And a second file");
		// The preview's "just updated" toast can cover the Send button.
		await page.keyboard.press("Enter");
		let followUp = { n: 0, other: 0 };
		for (let attempt = 0; attempt < 40 && !followUp.n; attempt++) {
			await delay(500);
			followUp =
				(
					await database().query<{ n: number; other: number }>(
						`select count(*) filter (where executor='device' and device_id=$2 and state='queued')::int as n,
					 count(*) filter (where executor<>'device')::int as other
					 from api_turn where session_id=$1`,
						[sent?.id, miniId],
					)
				).rows[0] ?? followUp;
		}
		check(
			"a follow-up from the browser queues a device turn on the same computer",
			followUp.n === 1 && followUp.other === 0,
		);
		// A new chat to a computer that went offline since the list was read:
		// the person gets the server's own sentence, not a generic error.
		await page.keyboard.press("Meta+Shift+O");
		await page.getByPlaceholder("What would you like to work on?").waitFor();
		await page
			.locator("[data-kind=where-it-runs]")
			.getByRole("button")
			.first()
			.click();
		await page.getByRole("option").filter({ hasText: "Mac mini" }).click();
		await page
			.locator("[data-kind=local-folder]")
			.getByText("parser")
			.waitFor();
		await page
			.getByPlaceholder("What would you like to work on?")
			.fill("Add a second thing");
		await database().query(
			"update local_device set last_seen_at=now()-interval '1 hour' where id=$1",
			[miniId],
		);
		await page.keyboard.press("Escape");
		await page
			.getByPlaceholder("What would you like to work on?")
			.press("Enter");
		await page
			.getByText(/Mac mini is offline/)
			.first()
			.waitFor({ timeout: 20_000 });
		check("a send to a computer that just went offline says so", true);
		await page.screenshot({ path: join(shots, "24-browser-offline-send.png") });
	} catch (error) {
		await page
			.screenshot({ path: join(shots, "failed-browser.png") })
			.catch(() => undefined);
		throw error;
	} finally {
		await browser.close();
		server?.kill();
	}
	process.exit(process.exitCode ?? 0);
}
if (values.dev) {
	// Just use the app: signed in on this local web app, no test harness.
	const electron =
		process.platform === "darwin"
			? join(
					desktop,
					"node_modules",
					"electron",
					"dist",
					"Electron.app",
					"Contents",
					"MacOS",
					"Electron",
				)
			: join(desktop, "node_modules", "electron", "dist", "electron");
	const child = spawn(electron, [desktop, `--app-url=${origin}`], {
		stdio: "inherit",
		env: {
			...process.env,
			...(values["signed-out"] ? {} : { YTIMESY_DEV_SESSION_COOKIE: cookie }),
		},
	});
	child.on("close", () => {
		server?.kill();
		process.exit(0);
	});
	console.log("The app is open and signed in. Close it to stop everything.");
	await new Promise(() => undefined);
}
const app = await _electron.launch({
	executablePath:
		process.platform === "darwin"
			? join(
					desktop,
					"node_modules",
					"electron",
					"dist",
					"Electron.app",
					"Contents",
					"MacOS",
					"Electron",
				)
			: join(desktop, "node_modules", "electron", "dist", "electron"),
	args: [
		desktop,
		`--app-url=${origin}`,
		"--no-sandbox",
		// Its own profile: a running ytimesy app holds the single-instance lock
		// of the default one (on macOS HOME does not move it), and this run
		// would quit at once.
		`--user-data-dir=${join(work, "user-data")}`,
	],
	env: {
		// A user's app: the product's harness variant (helpers on), not this
		// rehearsal's per-user evaluation variants.
		...(Object.fromEntries(
			Object.entries(process.env).filter(
				([key]) => key !== "YTIMESY_DEV_EVAL_USERS",
			),
		) as Record<string, string>),
		HOME: home,
		XDG_CONFIG_HOME: join(work, "config"),
		YTIMESY_LOCAL_MODEL_BASE_URL: modelUrl,
		YTIMESY_LOCAL_POLL_MS: "1000",
	},
	// A busy machine (several previews at once) starts Electron slowly.
	timeout: 240_000,
});
await app.evaluate(
	async ({ session, dialog }, input) => {
		await session.defaultSession.cookies.set({
			url: input.origin,
			name: "better-auth.session_token",
			value: input.cookie,
		});
		dialog.showOpenDialog = (async () => ({
			canceled: false,
			filePaths: [input.repo],
		})) as never;
	},
	{ origin, cookie, repo },
);
// The app's own log (its local runner): warnings and errors, for a failed check.
for (const output of [app.process().stdout, app.process().stderr])
	output?.on("data", (chunk: Buffer) => {
		for (const line of chunk.toString("utf8").split("\n"))
			if (
				/warn|error|fail|refus|forbidden|debug|\s+at /i.test(line) &&
				!/dbus/.test(line)
			)
				console.log(`[app] ${line.slice(0, 400)}`);
	});
// Closing the app ends the preview (and its local Worker).
app.on("close", () => {
	server?.kill();
	process.exit(0);
});
const page: Page = await app.firstWindow();
const shot = async (name: string) => {
	await delay(800);
	await page.screenshot({ path: join(shots, `${name}.png`) });
	console.log(`shot ${name}`);
};
const step = async (name: string, run: () => Promise<void>) => {
	try {
		await run();
	} catch (error) {
		console.log(`step ${name} failed: ${String(error).split("\n")[0]}`);
		await page
			.screenshot({ path: join(shots, `failed-${name}.png`) })
			.catch(() => undefined);
	}
};

if (values.try) {
	await page.goto(origin);
	console.log(
		"Signed in; the app is yours to try. Stop this command to close it.",
	);
	await new Promise(() => undefined);
}
await step("privacy", async () => {
	// The desktop app's one privacy step: training and analytics together,
	// and no cookie banner beside it.
	await page.goto(origin);
	await page.getByText("Your privacy choice").waitFor({ timeout: 30_000 });
	await page.locator("#usage-choice").waitFor();
	if (await page.locator("[data-consent-banner]").count())
		throw new Error("The cookie banner shows beside the privacy step.");
	await shot("00-privacy-step");
	await page.locator("#usage-choice").click();
	await page.getByRole("button", { name: "Continue" }).click();
	await page.getByText("Your privacy choice").waitFor({ state: "hidden" });
	const choice = await page.evaluate(() =>
		localStorage.getItem("ytimesy.replay-consent"),
	);
	if (choice !== "allowed")
		throw new Error(`The analytics choice was not saved: ${choice}`);
	await page.reload();
	await page.getByText("Short chat").first().waitFor({ timeout: 30_000 });
	if (await page.getByText("Your privacy choice").count())
		throw new Error("The privacy step asked again after Continue.");
	if (await page.locator("[data-consent-banner]").count())
		throw new Error("The cookie banner showed after Continue.");
	console.log("ok   one privacy step: both choices saved, nothing asked again");
});
await step("home", async () => {
	await page.goto(origin);
	await page.getByText("Short chat").first().waitFor({ timeout: 30_000 });
	await shot("01-home");
});
await step("chat", async () => {
	await page.goto(`${origin}/?chat=${chats.rich}`);
	await page.getByText("Nothing else changes.").first().waitFor();
	await shot("02-chat");
});
await step("settings", async () => {
	await page.goto(`${origin}/?settings=computer`);
	await page.getByText("Name this computer").waitFor({ timeout: 20_000 });
	await shot("03-this-computer");
});
await step("pair", async () => {
	await page.fill("#local-computer-name", "Studio MacBook");
	await page.getByRole("button", { name: "Turn on", exact: true }).click();
	const row = page.locator("li.settings-row", { hasText: "Anthropic" });
	await row.getByRole("button", { name: "Add key" }).click();
	await row.locator("input[type=password]").fill("sk-ant-preview-key");
	await row.getByRole("button", { name: "Save" }).click();
	await page.getByText("Saved in this computer's keychain").waitFor();
	await page.getByRole("button", { name: "Add folder…" }).click();
	await page.getByText(repo, { exact: true }).waitFor();
	await shot("04-paired");
});
await step("composer", async () => {
	await page.goto(origin);
	await page.getByText("Short chat").first().waitFor({ timeout: 30_000 });
	// A new chat: "Where it runs" picks this computer, and the picker then
	// lists only this computer's models, grouped by the login behind them.
	await page.keyboard.press("Control+Shift+O");
	await page.getByPlaceholder("What would you like to work on?").waitFor();
	const where = page.locator("[data-kind=where-it-runs]");
	await where.waitFor({ timeout: 30_000 });
	await where.getByRole("button").first().click();
	await page.getByRole("option").filter({ hasText: "This computer" }).click();
	await page.locator("#session-harness-select").click();
	await page.locator("[data-local-source]").first().waitFor();
	if (
		await page.getByRole("navigation", { name: "Model providers" }).isVisible()
	)
		throw new Error("A chat on a computer lists cloud providers.");
	await shot("05-model-picker");
	const local = page.locator("[data-local-source] [data-model-option]").first();
	await local.click();
	await page.locator("[data-kind=local-folder]").waitFor();
	console.log("ok   a new chat offers this computer's models and a folder");
	await page.keyboard.press("Escape");
	await shot("06-local-new-chat");
});

await step("local-turn", async () => {
	// Still in the new chat, on a model of this computer, the folder chosen.
	await page
		.getByPlaceholder("What would you like to work on?")
		.fill("Add hello.txt");
	page.on("console", (message) => {
		if (message.type() === "error" || message.type() === "warning")
			console.log(`[page ${message.type()}] ${message.text().slice(0, 300)}`);
	});
	const sendButton = page.getByRole("button", { name: "Send", exact: true });
	await sendButton.click();
	await page
		.getByText("Added hello.txt on this computer.")
		.first()
		.waitFor({ timeout: 120_000 });
	await shot("07-local-reply");
	// The label must stay on the chat's own model after the first send (it
	// used to fall back to the cloud default).
	const labelAfterSend = await page
		.locator("#session-harness-select")
		.innerText();
	if (!/Claude|Opus|Sonnet|on this computer/i.test(labelAfterSend))
		throw new Error(
			`The model label reverted after the send: ${labelAfterSend}`,
		);
	console.log(`ok   the model label after the first send is ${labelAfterSend}`);
	const worktrees = join(home, "code", ".ytimesy-worktrees");
	const made = (await readdir(worktrees).catch(() => [] as string[]))[0];
	const file = made
		? await readFile(join(worktrees, made, "hello.txt"), "utf8").catch(() => "")
		: "";
	const checks: [string, boolean][] = [
		["the reply is in the chat", true],
		["hello.txt is in the chat's worktree", file === "hello\n"],
		["the user's checkout is untouched", !existsSync(join(repo, "hello.txt"))],
		[
			"committed on the chat's branch (no git identity on this computer)",
			Boolean(made) &&
				execFileSync("git", ["log", "-1", "--format=%s"], {
					cwd: join(worktrees, made as string),
					encoding: "utf8",
				}).trim() === "Add hello.txt",
		],
		[
			"the model was reached with this computer's key",
			modelCalls >= 2 && modelKeys.every((key) => key === "sk-ant-preview-key"),
		],
	];
	for (const [label, ok] of checks)
		console.log(`${ok ? "ok  " : "FAIL"} ${label}`);
	if (!checks.every(([, ok]) => ok))
		throw new Error("A local-turn check failed.");
});

await step("push-approval", async () => {
	await page
		.getByPlaceholder(/Follow up…|What would you like/)
		.first()
		.fill("Push it to main");
	await page.getByRole("button", { name: "Send", exact: true }).click();
	const card = page.locator('[aria-label="Push approval"]').last();
	await card
		.getByText("Waiting for you")
		.waitFor({ timeout: 90_000 })
		.catch(async (error: unknown) => {
			// What the turn's tools answered, to say why no card showed.
			const { database } = await import("../src/server/adapters/database");
			const items = (
				await database().query<{ items: { kind: string }[] }>(
					"select items from agent_session where device_folder is not null order by updated_at desc limit 1",
				)
			).rows[0]?.items;
			for (const item of items ?? [])
				if (item.kind !== "userMessage" && item.kind !== "agentMessage")
					console.log(`item ${JSON.stringify(item).slice(0, 600)}`);
			throw error;
		});
	const refusedFirst = remoteMain() === mainBefore;
	await shot("08-push-card");
	await card.getByRole("button", { name: "Push", exact: true }).click();
	await card.getByText("Waiting for you").waitFor({
		state: "detached",
		timeout: 60_000,
	});
	await shot("09-pushed");
	const files = execFileSync(
		"git",
		["--git-dir", remote, "ls-tree", "-r", "--name-only", "main"],
		{ encoding: "utf8" },
	);
	const status = await card.locator(".plan-proposal-status").innerText();
	const checks: [string, boolean][] = [
		["the agent's own push to main was refused", refusedFirst],
		["the card says it was pushed", /pushed/i.test(status)],
		["main on the remote has the commit", files.includes("pushed.txt")],
	];
	for (const [label, ok] of checks)
		console.log(`${ok ? "ok  " : "FAIL"} ${label}`);
	if (!checks.every(([, ok]) => ok)) {
		console.log(`card status: ${status}`);
		throw new Error("A push-approval check failed.");
	}
});

await step("helper", async () => {
	// The local chat starts a writer helper: it runs on this computer in its
	// own worktree, and its report reaches the chat.
	await page
		.getByPlaceholder(/Follow up…|What would you like/)
		.first()
		.fill("Ask a helper to write notes");
	await page.getByRole("button", { name: "Send", exact: true }).click();
	await page
		.getByText("A helper is writing notes.")
		.first()
		.waitFor({ timeout: 120_000 });
	const { database } = await import("../src/server/adapters/database");
	const lead = (
		await database().query<{ id: string }>(
			"select id from agent_session where device_folder is not null and parent_session_id is null order by updated_at desc limit 1",
		)
	).rows[0]?.id;
	let event: { id: string; child: string } | undefined;
	for (let tries = 0; tries < 120 && !event; tries++) {
		event = (
			await database().query<{ id: string; child: string }>(
				"select id, child_session_id child from agent_task_event where parent_session_id=$1 and event_type='completed' limit 1",
				[lead],
			)
		).rows[0];
		if (!event) await delay(1000);
	}
	if (!event) {
		const items = (
			await database().query<{ items: { kind: string; tool?: string }[] }>(
				"select items from agent_session where id=$1",
				[lead],
			)
		).rows[0]?.items;
		for (const item of items ?? [])
			if (item.kind === "dynamicToolCall" && item.tool === "agent")
				console.log(`item ${JSON.stringify(item).slice(0, 900)}`);
		const children = await database().query(
			`select s.id, s.device_id, s.execution_place, s.turn_status, s.task_state, s.listed_model_id,
			  (select json_agg(json_build_object('state',t.state,'executor',t.executor,'device',t.device_id,'error',left(t.items::text, 0)))
			   from api_turn t where t.session_id=s.id) turns
			 from agent_session s where s.parent_session_id=$1`,
			[lead],
		);
		console.log(
			`item children ${JSON.stringify(children.rows).slice(0, 1500)}`,
		);
	}
	const child = event
		? (
				await database().query<{
					agent_fork: {
						vmId?: string;
						patch?: { files: string[]; ref: string };
					};
					device_id: string | null;
					task_summary: string | null;
				}>(
					"select agent_fork, device_id, task_summary from agent_session where id=$1",
					[event.child],
				)
			).rows[0]
		: undefined;
	const fork = child?.agent_fork?.vmId?.replace(/^local-dir:/, "") ?? "";
	const leadFolder = join(
		home,
		"code",
		".ytimesy-worktrees",
		`parser-${(lead ?? "").slice(0, 8)}`,
	);
	const registry = join(home, ".ytimesy", "helper-forks");
	await shot("11-helper-started");
	// The report wakes the chat: delivered with the product's handler, as the
	// edge's queue does (this preview's edge has no queue consumer). Nothing
	// of the cloud's machines may be used for a local chat.
	const { deliverAgentTaskEvents } = await import(
		"../src/server/services/agent-task-event-delivery"
	);
	const noCloud = new Proxy(
		{},
		{
			get: (_target, key) => () => {
				throw new Error(`a cloud machine was used: ${String(key)}`);
			},
		},
	);
	if (event) {
		const delivered = await deliverAgentTaskEvents(noCloud as never, event.id);
		const row = (
			await database().query(
				"select status, last_error, available_at > now() as later from agent_task_event where id=$1",
				[event.id],
			)
		).rows[0];
		console.log(`item delivered ${delivered} ${JSON.stringify(row)}`);
		await delay(8000);
		const turns = (
			await database().query(
				"select state, executor, device_id is not null as on_device, left(coalesce(items::text,''),0) x, created_at from api_turn where session_id=$1 order by created_at",
				[lead],
			)
		).rows;
		console.log(`item lead turns ${JSON.stringify(turns)}`);
		const lead2 = (
			await database().query(
				"select turn_status, execution_place, device_id is not null as on_device, listed_model_id from agent_session where id=$1",
				[lead],
			)
		).rows[0];
		console.log(`item lead ${JSON.stringify(lead2)}`);
	}
	// The wake-up turn is started by the server: this preview has no realtime
	// service to show it live, so its answer is read back, then the chat reloaded.
	let woke = false;
	for (let tries = 0; tries < 120 && !woke; tries++) {
		woke =
			(
				await database().query<{ found: boolean }>(
					`select coalesce(s.items::text, '') like '%The helper''s notes are ready.%'
				   or exists (select 1 from agent_session_item i where i.session_id=s.id
				     and i.item::text like '%The helper''s notes are ready.%') found
				 from agent_session s where s.id=$1`,
					[lead],
				)
			).rows[0]?.found === true;
		if (!woke) await delay(1000);
	}
	await page.reload();
	await page
		.getByText("The helper's notes are ready.")
		.first()
		.waitFor({ timeout: 60_000 });
	await shot("12-helper-reported");
	const checks: [string, boolean][] = [
		["the helper's report was filed for the chat", Boolean(event)],
		["the helper ran on this computer", Boolean(child?.device_id)],
		[
			"it wrote in its own worktree",
			existsSync(join(fork, "notes.txt")) &&
				fork.includes(".ytimesy-worktrees"),
		],
		[
			"the chat's worktree is untouched until it applies the patch",
			!existsSync(join(leadFolder, "notes.txt")),
		],
		[
			"its patch reached the chat's repository",
			JSON.stringify(child?.agent_fork?.patch?.files) === '["notes.txt"]',
		],
		[
			"the report says what it did",
			/notes\.txt/.test(child?.task_summary ?? ""),
		],
		[
			"this computer will clean up its worktree later",
			existsSync(registry) && (await readdir(registry)).length === 1,
		],
		["the chat woke with the report and answered", true],
	];
	for (const [label, ok] of checks)
		console.log(`${ok ? "ok  " : "FAIL"} ${label}`);
	if (!checks.every(([, ok]) => ok)) throw new Error("A helper check failed.");
});

await step("move-to-cloud", async () => {
	await page.getByRole("button", { name: "Move to cloud" }).click();
	await page
		.locator("[data-kind=local-chat-place]")
		.waitFor({ state: "detached", timeout: 30_000 });
	await shot("13-moved-to-cloud");
	const { database } = await import("../src/server/adapters/database");
	const row = (
		await database().query<{
			id: string;
			execution_place: string;
			working_branch: string | null;
		}>(
			"select id,execution_place,working_branch from agent_session where device_folder is not null and parent_session_id is null order by updated_at desc limit 1",
		)
	).rows[0];
	const branch = row ? `ytimesy/local-${row.id.slice(0, 8)}` : "";
	const pushed = branch
		? execFileSync(
				"git",
				["--git-dir", remote, "ls-tree", "-r", "--name-only", branch],
				{ encoding: "utf8" },
			)
		: "";
	const trigger = await page.locator("#session-harness-select").innerText();
	// The selector now lists the cloud's models and none of this computer's.
	await page.locator("#session-harness-select").click();
	const localOptions = await page
		.locator('[data-model-option][title$="on this computer"]')
		.count();
	await shot("13b-cloud-selector");
	await page.keyboard.press("Escape");
	const checks: [string, boolean][] = [
		["the selector lists no model of this computer", localOptions === 0],
		["the chat now runs in the cloud", row?.execution_place === "cloud"],
		[
			"it continues on the branch its computer pushed",
			row?.working_branch === branch,
		],
		[
			"the branch with the chat's work is on the remote",
			pushed.includes("hello.txt"),
		],
		[
			"the composer switched to a cloud model",
			!/on this computer/.test(trigger),
		],
	];
	for (const [label, ok] of checks)
		console.log(`${ok ? "ok  " : "FAIL"} ${label}`);
	if (!checks.every(([, ok]) => ok))
		throw new Error("A move-to-cloud check failed.");
});

await step("where-it-runs", async () => {
	// Another paired computer, as its app last reported it (one online with a
	// folder and a model, one offline): the new-chat composer lists both
	// beside Cloud and this computer, and the offline one cannot be picked.
	const { database } = await import("../src/server/adapters/database");
	const owner = (
		await database().query<{ user_id: string }>(
			"select user_id from local_device limit 1",
		)
	).rows[0]?.user_id;
	if (!owner) throw new Error("No paired computer to take the owner from.");
	const offer = JSON.stringify({
		providers: ["openai"],
		folders: [{ name: "site", path: "/Users/remote/site" }],
	});
	await database().query(
		`insert into local_device(id,user_id,name,platform,last_seen_at,capabilities)
		 values(gen_random_uuid(),$1,'Mac mini',$3,now(),$2::jsonb),
		 (gen_random_uuid(),$1,'Old desktop',$3,now()-interval '1 hour',$2::jsonb)`,
		[owner, offer, "darwin"],
	);
	await page.goto(origin);
	await page.getByText("Short chat").first().waitFor({ timeout: 30_000 });
	await page.keyboard.press("Control+Shift+O");
	await page.getByPlaceholder("What would you like to work on?").waitFor();
	const where = page.locator("[data-kind=where-it-runs]");
	await where.waitFor({ timeout: 30_000 });
	await where.getByRole("button").first().click();
	const options = page.getByRole("option");
	await options.filter({ hasText: "Cloud" }).waitFor();
	await options.filter({ hasText: "This computer" }).waitFor();
	const mini = options.filter({ hasText: "Mac mini" });
	const old = options.filter({ hasText: "Old desktop" });
	if (await mini.isDisabled())
		throw new Error("The online computer is disabled.");
	if (!(await old.isDisabled()))
		throw new Error("The offline computer can be picked.");
	await old.getByText("offline").waitFor();
	await shot("12-where-it-runs");
	await mini.click();
	await page.locator("[data-kind=local-folder]").getByText("site").waitFor();
	await shot("13-remote-computer");
	console.log(
		"ok   Where it runs lists computers; a remote one brings its folder",
	);
});

console.log(`Screenshots in ${shots}`);
if (values.hold) {
	console.log("The app stays open; stop this command to close it.");
	await new Promise(() => undefined);
}
await app.close();
server?.kill();
process.exit(0);
