// Real-model Y2 (Super agent) turns for inline artifacts, in the real desktop app (hidden window,
// throwaway profile/ports/db; the owner's own `claude` and Codex logins through the real HOME,
// tiny prompts, a handful of turns, never a paid API). A local project gets six small chats in
// different states from the scripted model (finished, failed, asking the person); then its Y2 is
// asked with the REAL model.
//
//   ADEMARK_APP=<electron> ADEMARK_APP_DIR=<packages/desktop> \
//   node --import tsx scripts/ademark/y2-artifact-real.ts --out <dir> --route claude|codex|fake [--port 9951] [--prompts a,b,c,d,e,f]
//
// Needs stack.ts running in the same --out. Shots: <out>/shots/y2-<route>-<letter>.png (2x, 1440 wide).
// --route fake answers with the scripted model and saves the system prompt and tool list it was sent.
import { execFileSync } from "node:child_process";
import {
	existsSync,
	mkdirSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { createServer } from "node:http";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { parseArgs } from "node:util";
import { Cdp, type Launched, launch, pageTarget } from "./lib";
import { startScriptedModel } from "./scripted-model";

const { values } = parseArgs({
	options: {
		out: { type: "string" },
		route: { type: "string", default: "claude" },
		port: { type: "string", default: "9951" },
		prompts: { type: "string", default: "a,b,c,d,e,f" },
	},
});
if (!values.out) throw new Error("--out <dir> is required");
const out = resolve(values.out);
const route = String(values.route);
const port = Number(values.port);
const stack = JSON.parse(readFileSync(join(out, "stack.json"), "utf8")) as {
	origin: string;
	cookie: string;
};
const work = join(out, `y2real-${route}`);
const shop = join(work, "code", "shop-app");
const profile = join(work, "profile");
const home = route === "fake" ? join(work, "home") : homedir();
const shots = join(out, "shots");
const COMPOSER = `document.querySelector('textarea[placeholder^="What would you like"], textarea[placeholder^="Follow up"], textarea[placeholder^="Message"], textarea')`;
const MODEL_ROUTE =
	route === "claude"
		? "local/claude-code/claude-haiku-5-5"
		: route === "codex"
			? "local/codex/gpt-6-luna"
			: "local/anthropic/claude-sonnet-5-5";
const SEED_ROUTE = "local/anthropic/claude-sonnet-5-5";
const results: Record<string, unknown> = { route, modelId: MODEL_ROUTE };
const launched: Launched[] = [];

type PageShape = {
	items?: { kind: string; text?: string; name?: string }[];
	turnStatus?: string;
};
const PROMPTS: Record<string, string> = {
	a: "What is going on across my threads?",
	b: "Compare these costs: A=$12, B=$45, C=$30.",
	c: "What shipped this week? Make it a timeline.",
	d: "Is the login thread done?",
	e: "Show that costs comparison as a canvas.",
	f: "Show it inline.",
};

const finish = (code: number) => {
	console.log(JSON.stringify(results, null, 1));
	writeFileSync(
		join(out, `y2real-${route}-report.json`),
		JSON.stringify(results, null, 2),
	);
	for (const app of launched) app.kill();
	process.exit(code);
};
setTimeout(() => {
	results.timedOut = true;
	finish(2);
}, 1_800_000).unref?.();
for (const event of ["uncaughtException", "unhandledRejection"] as const)
	process.on(event, (error) => {
		results.crash = String(error).slice(0, 300);
		finish(1);
	});

const gitConfig = join(work, "gitconfig");
const gitEnv = {
	...process.env,
	GIT_CONFIG_GLOBAL: gitConfig,
	GIT_AUTHOR_NAME: "Proof",
	GIT_AUTHOR_EMAIL: "proof@example.com",
	GIT_COMMITTER_NAME: "Proof",
	GIT_COMMITTER_EMAIL: "proof@example.com",
};
const git = (cwd: string, ...args: string[]) =>
	execFileSync("git", args, { cwd, env: gitEnv, encoding: "utf8" }).trim();
rmSync(work, { recursive: true, force: true });
for (const dir of [shop, shots, join(work, "no-sessions")])
	mkdirSync(dir, { recursive: true });
if (route === "fake") mkdirSync(home, { recursive: true });
writeFileSync(gitConfig, "");
git(shop, "init", "--quiet", "-b", "main");
writeFileSync(join(shop, "README.md"), "# shop app\n");
git(shop, "add", ".");
git(shop, "commit", "--quiet", "-m", "first");

// The claude CLI behind a recording wrapper: its command line holds the system prompt.
const argvLog = join(work, "claude-argv.log");
const wrapper = join(work, "claude-wrapper.cjs");
const realClaude =
	[
		join(homedir(), ".claude", "local", "claude"),
		join(homedir(), ".local", "bin", "claude"),
		"/opt/homebrew/bin/claude",
		"/usr/local/bin/claude",
	].find((f) => existsSync(f)) ?? "claude";
writeFileSync(
	wrapper,
	`#!/usr/bin/env node
const { spawn } = require("node:child_process");
const fs = require("node:fs");
const args = process.argv.slice(2);
if (args[0] !== "--version") fs.appendFileSync(process.env.PARITY_ARGV_LOG, JSON.stringify(args) + "\\n");
const child = spawn(process.env.REAL_CLAUDE, args, { stdio: ["inherit", "inherit", "inherit"] });
child.on("close", (code) => process.exit(code ?? 0));
`,
	{ mode: 0o755 },
);

// The edge address points at a recorder that refuses everything (local-only chats).
const recorder = createServer((request, response) => {
	request.resume();
	request.on("end", () => {
		response.writeHead(503, { "content-type": "application/json" });
		response.end("{}");
	});
});
recorder.on("upgrade", (_r, socket) => socket.destroy());
await new Promise<void>((done) => recorder.listen(0, "127.0.0.1", done));
const recorderUrl = `http://127.0.0.1:${(recorder.address() as { port: number }).port}`;

// The scripted model: seeds the small chats, and (route fake) answers the Y2 and keeps what it was sent.
const SEEDS: { key: string; title: string; text: string }[] = [
	{ key: "login", title: "Login page", text: "SEED-DONE Build the login page" },
	{
		key: "checkout",
		title: "Checkout validation",
		text: "SEED-DONE Fix checkout validation",
	},
	{
		key: "billing",
		title: "Billing copy",
		text: "SEED-FAIL Update the billing copy",
	},
	{
		key: "search",
		title: "Search index",
		text: "SEED-DONE Add the search index",
	},
	{
		key: "backoff",
		title: "Webhook retries",
		text: "SEED-ASK Pick the webhook retry backoff",
	},
	{ key: "docs", title: "Docs sweep", text: "SEED-FAIL Sweep the docs" },
];
let y2Body = "";
const model = await startScriptedModel({
	decide: ({ text, sawToolResult, body }) => {
		if (/SEED-FAIL/.test(text)) return { status: 400 };
		if (/SEED-ASK/.test(text) && !sawToolResult)
			return {
				tool: {
					name: "ask_user",
					input: {
						questions: [
							{
								question: "Which backoff for webhook retries?",
								header: "Backoff",
								options: [{ label: "Exponential" }, { label: "Fixed 30 s" }],
							},
						],
					},
				},
			};
		if (/SEED-DONE/.test(text))
			return {
				text: `Done: ${text.replace("SEED-DONE ", "").slice(0, 60)}. Tests pass.`,
			};
		if (
			/What is going on across|Compare these costs|What shipped|Is the login|Show that costs|Show it inline/.test(
				text,
			)
		) {
			if (!y2Body && body) y2Body = body;
			return { text: "Scripted Y2 answer." };
		}
		return undefined;
	},
});

async function waitFor(c: Cdp, expression: string, timeoutMs = 30_000) {
	const end = Date.now() + timeoutMs;
	for (;;) {
		try {
			if (await c.eval<boolean>(`Boolean(${expression})`, false)) return true;
		} catch {
			// navigating
		}
		if (Date.now() > end) return false;
		await delay(100);
	}
}
async function attach() {
	const target = await pageTarget(port, 90_000, (u) =>
		u.startsWith(stack.origin),
	);
	const c = await Cdp.connect(target.webSocketDebuggerUrl);
	await c.send("Network.enable");
	return c;
}
const start = () => {
	const app = launch({
		profile,
		origin: stack.origin,
		port,
		home,
		modelUrl: model.url,
		extraEnv: {
			YTIMESY_LOCAL_FIRST: "*",
			YTIMESY_LOCAL_ONLY: "*",
			YTIMESY_AGENT_SESSIONS_HOME: join(work, "no-sessions"),
			YTIMESY_CLAUDE_BIN: wrapper,
			REAL_CLAUDE: realClaude,
			PARITY_ARGV_LOG: argvLog,
			GIT_CONFIG_GLOBAL: gitConfig,
			YTIMESY_DEV_ADD_FOLDER: shop,
			YTIMESY_DEV_AUTO_RECOVERY_FILE: join(work, "recovery.txt"),
			YTIMESY_DEV_AUTO_CONFIRM: "1",
			YTIMESY_DEV_HIDE_WINDOW: "1",
		},
	});
	launched.push(app);
	return app;
};
const bridge = <T>(c: Cdp, expression: string) =>
	c.eval<T>(`window.ytimesyDesktop.chats.${expression}`);
const sendChat = (
	c: Cdp,
	chatId: string,
	projectId: string,
	text: string,
	modelId: string,
) =>
	c.eval(
		`window.ytimesyDesktop.chats.send(${JSON.stringify({ chatId, newChat: { projectId, folder: shop }, text, modelId, clientTurnId: crypto.randomUUID(), messageId: crypto.randomUUID() })})`,
	);
const chatState = (c: Cdp, id: string) =>
	c
		.eval<string>(
			`window.ytimesyDesktop.chats.list().then(r => { const e = r.chats.find(x => x.id === ${JSON.stringify(id)}); return e ? (e.state ?? 'none') + '|' + JSON.stringify(e.waitingOn ?? null) : 'none'; })`,
		)
		.catch(() => "none");

try {
	{
		const app = start();
		const c = await attach();
		await c.send("Network.setCookie", {
			name: "better-auth.session_token",
			value: stack.cookie,
			url: stack.origin,
			httpOnly: true,
			expires: Math.floor(Date.now() / 1000) + 86400,
		});
		await c.send("Page.navigate", { url: stack.origin });
		await waitFor(c, `document.body.innerText.includes('Continue')`, 60_000);
		await c
			.eval(
				`(() => { const b=[...document.querySelectorAll('button')].find(e=>e.textContent.trim()==='Continue'); if (b) b.click(); })()`,
				false,
			)
			.catch(() => undefined);
		for (let i = 0; ; i++) {
			const st = await c
				.eval<{ paired: boolean }>(`window.ytimesyDesktop.local.status()`)
				.catch(() => ({ paired: false }));
			if (st.paired) break;
			if (i > 120) throw new Error("the app never paired itself");
			await delay(500);
		}
		await c.eval(
			`window.ytimesyDesktop.local.setModelKey('anthropic','sk-ant-fake-seed-key')`,
		);
		await delay(1500);
		const status = await c
			.eval<{ providers?: string[]; claudeCode?: string | null }>(
				`window.ytimesyDesktop.local.status()`,
			)
			.catch(
				() => ({}) as { providers?: string[]; claudeCode?: string | null },
			);
		results.providers = status.providers;
		results.claudeCode = status.claudeCode ?? null;
		await app.quit();
		const file = join(profile, "local-chats.json");
		const saved = JSON.parse(readFileSync(file, "utf8"));
		saved.folders = [shop];
		const repoint = (value: unknown): void => {
			if (!value || typeof value !== "object") return;
			for (const [key, inner] of Object.entries(value)) {
				if (key === "edgeUrl" && typeof inner === "string")
					(value as Record<string, unknown>)[key] = recorderUrl;
				else repoint(inner);
			}
		};
		repoint(saved);
		writeFileSync(file, JSON.stringify(saved), { mode: 0o600 });
	}
	start();
	const c = await attach();
	await waitFor(c, COMPOSER, 60_000);
	for (let i = 0; i < 120; i++) {
		if (
			await c
				.eval<boolean>(
					`window.ytimesyDesktop.chats.list().then(r => r.available)`,
				)
				.catch(() => false)
		)
			break;
		await delay(500);
	}
	const project = await bridge<{ id: string; name: string; y2ChatId: string }>(
		c,
		`addProject({ folder: ${JSON.stringify(shop)} })`,
	);
	results.project = project;
	await c.send("Page.navigate", { url: stack.origin });
	await waitFor(c, COMPOSER, 60_000);
	await delay(3000);
	if (route === "codex")
		results.codexLogin = JSON.stringify(
			await c
				.eval<unknown>(`window.ytimesyDesktop.local.useLogin('codex-cli')`)
				.catch((e) => `ended: ${String(e).slice(0, 80)}`),
		).slice(0, 200);

	// ---- seed six chats --------------------------------------------------------------------
	const seeded: Record<string, string> = {};
	for (const seed of SEEDS) {
		const id = crypto.randomUUID();
		seeded[seed.key] = id;
		await sendChat(c, id, project.id, seed.text, SEED_ROUTE);
		for (let i = 0; i < 40; i++) {
			const s = await chatState(c, id);
			if (!s.startsWith("running") && !s.startsWith("none")) break;
			await delay(1000);
		}
	}
	results.seedStates = Object.fromEntries(
		await Promise.all(
			Object.entries(seeded).map(async ([k, id]) => [
				k,
				await chatState(c, id),
			]),
		),
	);

	// ---- Y2 turns ----------------------------------------------------------------------------
	const openY2 = async () => {
		await c.send("Page.navigate", {
			url: `${stack.origin}/thread/${project.y2ChatId}`,
		});
		await waitFor(c, COMPOSER, 60_000);
		await delay(3500);
	};
	await openY2();
	await waitFor(c, `location.pathname.includes('${project.y2ChatId}')`, 20_000);
	await c.send("Emulation.setDeviceMetricsOverride", {
		width: 1440,
		height: 1100,
		deviceScaleFactor: 2,
		mobile: false,
	});
	await delay(1500);
	const turns: Record<string, unknown>[] = [];
	results.turns = turns;
	for (const letter of String(values.prompts).split(",")) {
		const prompt = PROMPTS[letter];
		if (!prompt) continue;
		const turn: Record<string, unknown> = { letter, prompt };
		turns.push(turn);
		const before = await c
			.eval<number>(
				`window.ytimesyDesktop.chats.page({ chatId: ${JSON.stringify(project.y2ChatId)} }).then(p => (p.items||[]).filter(i => i.kind === 'agentMessage').length)`,
			)
			.catch(() => 0);
		const t0 = Date.now();
		await sendChat(c, project.y2ChatId, project.id, prompt, MODEL_ROUTE);
		let page: PageShape | null = null;
		for (; Date.now() - t0 < 300_000; ) {
			await delay(2000);
			page = await c
				.eval<PageShape | null>(
					`window.ytimesyDesktop.chats.page({ chatId: ${JSON.stringify(project.y2ChatId)} })`,
				)
				.catch(() => null);
			const n = (page?.items ?? []).filter(
				(i) => i.kind === "agentMessage",
			).length;
			if (
				page &&
				page.turnStatus !== "running" &&
				n > before &&
				Date.now() - t0 > 6000
			)
				break;
		}
		turn.seconds = Math.round((Date.now() - t0) / 1000);
		await delay(2500);
		const items = page?.items ?? [];
		const lastUser = items.map((i) => i.kind).lastIndexOf("userMessage");
		const mine = items.slice(lastUser + 1);
		turn.tools = mine
			.filter((i) => i.kind !== "agentMessage" && i.kind !== "userMessage")
			.map((i) => i.kind + (i.name ? `:${i.name}` : ""));
		const finalText =
			[...mine].reverse().find((i) => i.kind === "agentMessage")?.text ?? "";
		turn.fences = [
			...finalText.matchAll(
				/```artifact\s*\n?\s*\{[\s\S]*?"type"\s*:\s*"(\w+)"/g,
			),
		].map((m) => m[1]);
		turn.replyText = finalText
			.replace(/```artifact[\s\S]*?```/g, "[CARD]")
			.slice(0, 500);
		turn.replyWords = turn.replyText
			? String(turn.replyText).split(/\s+/).length
			: 0;
		await c
			.eval(
				`document.querySelector('[data-role=assistant]:last-of-type')?.scrollIntoView({block:'end'})`,
				false,
			)
			.catch(() => undefined);
		Object.assign(
			turn,
			await c.eval<Record<string, unknown>>(
				String.raw`(() => ({
  figures: [...document.querySelectorAll('figure.artifact')].map(f => f.getAttribute('data-kind') || f.querySelector('.artifact-kind')?.textContent),
  rawFence: /[\x60]{3}artifact/.test(document.body.innerText) || [...document.querySelectorAll('pre')].some(p => /"type"\s*:\s*"(stat|bar|line|table|timeline|checklist|dashboard|html)"/.test(p.innerText)),
  canvasUi: Boolean(document.querySelector('iframe[sandbox]:not(.artifact-frame)')),
}))()`,
				false,
			),
		);
		await openY2();
		turn.path = await c.eval<string>(
			"location.pathname + ' | ' + document.title",
			false,
		);
		// Scroll to the newest assistant message that holds a card, else the last one, then shoot.
		await c.eval(
			`(() => { const f = [...document.querySelectorAll('figure.artifact')].pop(); (f ?? [...document.querySelectorAll('[data-role=assistant]')].pop())?.scrollIntoView({ block: 'center' }); })()`,
			false,
		);
		await delay(800);
		const { data } = await c.send<{ data: string }>("Page.captureScreenshot", {
			format: "png",
		});
		writeFileSync(
			join(shots, `y2-${route}-${letter}.png`),
			Buffer.from(data, "base64"),
		);
	}
	if (route === "fake") {
		writeFileSync(join(work, "y2-request-body.json"), y2Body);
		try {
			const parsed = JSON.parse(y2Body) as {
				system?: unknown;
				tools?: { name: string }[];
			};
			const sys =
				typeof parsed.system === "string"
					? parsed.system
					: JSON.stringify(parsed.system);
			writeFileSync(join(work, "y2-system.txt"), sys);
			results.fakePrompt = {
				chars: sys.length,
				hasVisuals: sys.includes("Visuals:"),
				hasArtifacts: sys.includes("Artifacts: Use an inline"),
				tools: (parsed.tools ?? []).map((t) => t.name),
			};
		} catch {
			results.fakePrompt = "no body captured";
		}
	}
	if (route === "claude" && existsSync(argvLog)) {
		const lines = readFileSync(argvLog, "utf8")
			.split("\n")
			.filter(Boolean)
			.map((l) => JSON.parse(l) as string[]);
		results.claudeRuns = lines.length;
		const sys = lines
			.filter((l) => l.includes("--system-prompt"))
			.map((a) => a[a.indexOf("--system-prompt") + 1] ?? "");
		writeFileSync(join(work, "claude-system-0.txt"), sys[0] ?? "");
		results.claudeSystem = sys.map((s) => ({
			chars: s.length,
			hasVisuals: s.includes("Visuals:"),
			hasArtifacts: s.includes("Artifacts: Use an inline"),
			canvasTool: s.includes("show_canvas") || s.includes("canvas"),
		}));
		results.claudeFlags = lines
			.find((l) => l.includes("--system-prompt"))
			?.filter((a) => a.startsWith("--") && a !== "--system-prompt");
	}
	await c.send("Emulation.clearDeviceMetricsOverride");
	await model.stop();
	finish(0);
} catch (error) {
	results.failure = String(error).slice(0, 400);
	finish(1);
}
