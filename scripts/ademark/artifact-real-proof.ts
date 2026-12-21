// Does a real model produce an inline artifact (typed card in the reply) or a canvas, in the real
// desktop app (hidden window, throwaway profile/ports/db, real HOME for Claude Code; a COPY of the
// Codex login in its own HOME for the ytimesy harness on Codex). Tiny prompts, a handful of turns.
//
//   ADEMARK_APP=<electron> ADEMARK_APP_DIR=packages/desktop \
//   node --import tsx scripts/ademark/artifact-real-proof.ts --out <dir> --route claude|codex [--port 9999] [--model "<label>"] [--list] [--prompts 1,2,3]
//
// Needs stack.ts running in the same --out. --list only pairs and prints the model options (no turn).
// Page screenshots only (CDP). Everything it starts is killed on exit.
import { execFileSync } from "node:child_process";
import {
	copyFileSync,
	existsSync,
	mkdirSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { parseArgs } from "node:util";
import { Cdp, type Launched, launch, pageTarget } from "./lib";

const { values } = parseArgs({
	options: {
		out: { type: "string" },
		route: { type: "string", default: "claude" },
		port: { type: "string", default: "9999" },
		model: { type: "string", default: "" },
		list: { type: "boolean", default: false },
		// The stack's scripted model instead of the real login: no model spend, and its request log holds the harness's system prompt.
		fake: { type: "boolean", default: false },
		prompts: { type: "string", default: "1,2,3" },
	},
});
if (!values.out) throw new Error("--out <dir> is required");
const out = resolve(values.out);
const route = values.route === "codex" ? "codex" : "claude";
const port = Number(values.port);
const stack = JSON.parse(readFileSync(join(out, "stack.json"), "utf8")) as {
	origin: string;
	cookie: string;
	modelUrl?: string;
};
const work = join(out, `artifact-${route}`);
const repo = join(work, "code", "artifact-proof-app");
const profile = join(work, "profile");
const shots = join(out, "shots");
const home = route === "codex" || values.fake ? join(work, "home") : homedir();
const sessionsHome = join(work, "no-sessions");
const COMPOSER = `document.querySelector('textarea[placeholder^="What would you like"], textarea[placeholder^="Follow up"], textarea[placeholder^="Message"], textarea')`;
const results: Record<string, unknown> = { route };
const launched: Launched[] = [];
const PROMPTS = [
	"",
	"Compare these three numbers as a quick comparison: A=12, B=45, C=30.",
	"Mock up a login screen for a notes app so I can look at it.",
	"What does a git rebase do? Two sentences.",
	"Show me a visual of how a request flows from the browser through our edge to the database, with what each step does.",
	"Compare three hosting options on cost, speed and effort so I can decide.",
	"Give me a status board for these 6 tasks: 1) Checkout validation fix: done, 2) Rate limiter: failed, tests need Redis in CI, 3) Search index rebuild: running, 6 of 10 shards, 4) Docs sweep: done, 5) Webhook retries: needs my decision on backoff, 6) Mobile nav: queued.",
	"What does git rebase do? Two sentences.",
];

const finish = (code: number) => {
	console.log(JSON.stringify(results, null, 1));
	writeFileSync(join(work, "report.json"), JSON.stringify(results, null, 2));
	for (const app of launched) app.kill();
	process.exit(code);
};
const overall = setTimeout(() => {
	results.timedOut = true;
	finish(2);
}, 1_200_000);
overall.unref?.();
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
for (const dir of [repo, shots, sessionsHome, home])
	mkdirSync(dir, { recursive: true });
writeFileSync(gitConfig, "");
git(repo, "init", "--quiet", "-b", "main");
writeFileSync(join(repo, "README.md"), "# artifact proof app\n");
git(repo, "add", ".");
git(repo, "commit", "--quiet", "-m", "first");
if (route === "codex" && !values.fake) {
	mkdirSync(join(home, ".codex"), { recursive: true });
	copyFileSync(
		join(homedir(), ".codex", "auth.json"),
		join(home, ".codex", "auth.json"),
	);
}

// The recording wrapper the app starts instead of `claude`: it logs every command line (the system prompt is in it).
const argvLog = join(work, "claude-argv.log");
const wrapper = join(work, "claude-wrapper.cjs");
const realClaude =
	[
		join(homedir(), ".claude", "local", "claude"),
		join(homedir(), ".local", "bin", "claude"),
		"/opt/homebrew/bin/claude",
		"/usr/local/bin/claude",
	].find((file) => existsSync(file)) ?? "claude";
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
async function press(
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
async function shot(c: Cdp, name: string) {
	console.error(`[proof] shot: ${name}`);
	try {
		const { data } = await Promise.race([
			c.send<{ data: string }>("Page.captureScreenshot", { format: "png" }),
			delay(8000).then(() => {
				throw new Error("screenshot timed out");
			}),
		]);
		writeFileSync(join(shots, `${name}.png`), Buffer.from(data, "base64"));
	} catch (error) {
		console.error(
			`[proof] shot ${name} skipped: ${String(error).slice(0, 80)}`,
		);
	}
}
async function sendText(c: Cdp, message: string) {
	console.error(`[proof] send: ${message.slice(0, 60)}`);
	for (let attempt = 0; attempt < 8; attempt++) {
		try {
			await waitFor(c, COMPOSER, 15_000);
			await c.eval(`${COMPOSER}?.focus()`, false);
			if ((await c.eval<string>(`${COMPOSER}?.value`, false)) !== message) {
				await c.eval(`${COMPOSER}?.select()`, false);
				await c.send("Input.insertText", { text: message });
				await delay(300);
				if ((await c.eval<string>(`${COMPOSER}?.value`, false)) !== message)
					continue;
			}
			await c.eval(`${COMPOSER}?.focus()`, false);
			await press(c, { key: "Enter", code: "Enter", vk: 13 });
			// Sent means the composer emptied (the text alone also shows in the box).
			if (await waitFor(c, `(${COMPOSER}?.value ?? "") === ""`, 3000))
				return true;
		} catch {
			await delay(500);
		}
	}
	return false;
}
/** The newest assistant text on the page (the last assistant message's text). */
const lastAssistant = (c: Cdp) =>
	c.eval<string>(
		`(() => { const a = [...document.querySelectorAll('[data-role=assistant]')]; return a.length ? a[a.length-1].innerText : ''; })()`,
		false,
	);
const running = (c: Cdp) =>
	c.eval<boolean>(
		`Boolean(document.querySelector('button[aria-label="Stop"]'))`,
		false,
	);

async function chooseModel(c: Cdp) {
	await waitFor(c, `document.querySelector('[data-kind=where-it-runs]')`);
	await c.eval(
		`document.querySelector('[data-kind=where-it-runs] button').click()`,
		false,
	);
	await waitFor(
		c,
		`[...document.querySelectorAll('[role=option]')].some(e=>e.textContent.includes('This computer'))`,
	);
	await c.eval(
		`[...document.querySelectorAll('[role=option]')].find(e=>e.textContent.includes('This computer')).click()`,
		false,
	);
	await waitFor(c, `document.querySelector('#session-harness-select')`);
	await c.eval(
		`document.querySelector('#session-harness-select').click()`,
		false,
	);
	await waitFor(
		c,
		`document.querySelector('[data-local-source] [data-model-option]')`,
	);
	results.rail = await c.eval<string[]>(
		`[...document.querySelectorAll('nav[aria-label="Model providers"] button')].map(b => (b.getAttribute('aria-label') ?? '') + (b.hasAttribute('data-locked') ? ' (locked)' : ''))`,
		false,
	);
	if (values.fake) {
		await c.eval(
			`(() => { const b = [...document.querySelectorAll('nav[aria-label="Model providers"] button')].find(b => /anthropic/i.test(b.getAttribute('aria-label') ?? '') && !b.hasAttribute('data-locked')); if (b) b.click(); })()`,
			false,
		);
		await delay(600);
	}
	if (route === "codex" && !values.fake) {
		await c.eval(
			`(() => { const b = [...document.querySelectorAll('nav[aria-label="Model providers"] button')].find(b => /codex/i.test(b.getAttribute('aria-label') ?? '') && !b.hasAttribute('data-locked')); if (b) b.click(); })()`,
			false,
		);
		await delay(600);
	}
	const options = await c.eval<string[]>(
		`[...document.querySelectorAll('[data-local-source] [data-model-option]')].map(e => e.closest('[data-local-source]').getAttribute('data-local-source') + ' | ' + e.textContent.trim().slice(0, 60))`,
		false,
	);
	results.modelOptions = options;
	results.allOptions = await c.eval<string[]>(
		`[...document.querySelectorAll('[data-model-option]')].map(e => (e.closest('[data-local-source]')?.getAttribute('data-local-source') ?? '-') + ' | ' + e.textContent.trim().slice(0, 50))`,
		false,
	);
	results.pickerText = (
		await c.eval<string>(
			`(document.querySelector('[data-model-option]')?.parentElement?.parentElement?.parentElement?.innerText ?? '').slice(0, 1500)`,
			false,
		)
	).replace(/\n+/g, " | ");
	await shot(c, "picker-open");
	const want = JSON.stringify(values.model);
	const picked = await c.eval<string>(
		`(() => { const all = [...document.querySelectorAll('[data-local-source] [data-model-option]')]; const src = (e) => e.closest('[data-local-source]').getAttribute('data-local-source') + ' ' + e.textContent; const want = ${want}; let o = want ? all.find(e => src(e).toLowerCase().includes(want.toLowerCase())) : ${route === "claude" && !values.fake ? "all.find(e => /claude/i.test(src(e)) && /code/i.test(e.closest('[data-local-source]').textContent)) || all.find(e => /claude/i.test(src(e)))" : "all[0]"}; if (!o) return ''; o.click(); return o.textContent.trim().slice(0, 60); })()`,
		false,
	);
	results.modelPicked = picked;
	await waitFor(
		c,
		`document.querySelector('[data-kind=local-folder]')`,
		10_000,
	);
	await press(c, { key: "Escape", code: "Escape", vk: 27 });
	return Boolean(picked);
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
		...(values.fake ? { modelUrl: stack.modelUrl } : {}),
		extraEnv: {
			YTIMESY_LOCAL_FIRST: "*",
			YTIMESY_AGENT_SESSIONS_HOME: sessionsHome,
			YTIMESY_CLAUDE_BIN: wrapper,
			REAL_CLAUDE: realClaude,
			PARITY_ARGV_LOG: argvLog,
			GIT_CONFIG_GLOBAL: gitConfig,
			YTIMESY_DEV_AUTO_RECOVERY_FILE: join(work, "recovery.txt"),
			YTIMESY_DEV_AUTO_CONFIRM: "1",
			YTIMESY_DEV_HIDE_WINDOW: "1",
		},
	});
	launched.push(app);
	return app;
};

/** What the timeline of the open chat shows: surface used, card rendered, tool calls, text. */
const inspect = (c: Cdp) =>
	c.eval<Record<string, unknown>>(
		String.raw`(() => {
  const asst = [...document.querySelectorAll('[data-role=assistant]')];
  const last = asst.length ? asst[asst.length - 1] : null;
  const text = last ? last.innerText : '';
  const body = document.body.innerText;
  return {
    assistantCount: asst.length,
    assistantText: text.slice(0, 700),
    artifactCards: [...document.querySelectorAll('figure.artifact')].map(f => f.getAttribute('data-kind')),
    artifactCardText: [...document.querySelectorAll('figure.artifact')].map(f => f.innerText.slice(0, 200)),
    rawFenceVisible: /[\x60]{3}artifact/.test(body) || /"type"\s*:\s*"(stat|bar|line|table|timeline|checklist|dashboard|html)"/.test(body),
    codeBlocksWithArtifactJson: [...document.querySelectorAll('pre')].filter(p => /"type"\s*:/.test(p.innerText)).length,
    canvasMentions: (body.match(/canvas[^\n]{0,60}/gi) || []).slice(0, 6),
    canvasPanel: Boolean(document.querySelector('[data-kind=canvas], [data-canvas], .canvas-panel, iframe[sandbox]')),
    iframes: document.querySelectorAll('iframe').length,
    invalidText: (body.match(/[^\n]*(invalid|could not be shown|did not parse|error)[^\n]*/gi) || []).slice(0, 4),
    stop: Boolean(document.querySelector('button[aria-label="Stop"]')),
  };
})()`,
		false,
	);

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
		if (route === "codex" && !values.fake) {
			// The page may reload when the login is taken: not an error.
			results.useLogin = JSON.stringify(
				await c
					.eval<unknown>(`window.ytimesyDesktop.local.useLogin('codex-cli')`)
					.catch((e) => `ended: ${String(e).slice(0, 60)}`),
			).slice(0, 200);
			await delay(2000);
		}
		if (values.fake)
			await c.eval(
				`window.ytimesyDesktop.local.setModelKey('anthropic','sk-ant-fake-artifact-qa')`,
			);
		const status = await (async () => {
			for (let i = 0; i < 20; i++) {
				try {
					return await c.eval<{
						providers?: string[];
						claudeCode?: string | null;
					}>(`window.ytimesyDesktop.local.status()`);
				} catch {
					await delay(500);
				}
			}
			return {} as { providers?: string[]; claudeCode?: string | null };
		})();
		results.providers = status.providers;
		results.claudeCodeVersion = status.claudeCode ?? null;
		await delay(1500);
		await app.quit();
		const file = join(profile, "local-chats.json");
		const saved = JSON.parse(readFileSync(file, "utf8"));
		saved.folders = [repo];
		writeFileSync(file, JSON.stringify(saved), { mode: 0o600 });
	}

	const app = start();
	void app;
	const c = await attach();
	await waitFor(c, COMPOSER, 60_000);
	await delay(2500);
	for (let i = 0; i < 120; i++) {
		const open = await c
			.eval<boolean>(
				`window.ytimesyDesktop.chats.list().then(r => r.available)`,
			)
			.catch(() => false);
		if (open) break;
		await delay(500);
	}
	results.statusAfter = JSON.stringify(
		await c
			.eval<unknown>(`window.ytimesyDesktop.local.status()`)
			.catch(() => null),
	).slice(0, 600);
	const turns: Record<string, unknown>[] = [];
	results.turns = turns;
	for (const n of String(values.prompts).split(",").map(Number)) {
		await press(c, { key: "O", code: "KeyO", vk: 79, modifiers: 12 });
		const ok = await chooseModel(c);
		if (values.list || !ok) {
			results.failure = ok ? undefined : "no matching model option";
			await shot(c, "picker");
			finish(ok ? 0 : 1);
		}
		const prompt = PROMPTS[n];
		const turn: Record<string, unknown> = { prompt: n, text: prompt };
		turns.push(turn);
		turn.sent = await sendText(c, prompt);
		await waitFor(c, `location.pathname.includes('/thread/')`, 20_000);
		const t0 = Date.now();
		// finished: a stop button was seen and then gone, with assistant text, held for 4 s
		let sawStop = false;
		let quiet = 0;
		for (; Date.now() - t0 < 300_000; ) {
			const s = await inspect(c).catch(() => null);
			if (s?.stop) {
				sawStop = true;
				quiet = 0;
			} else if (s && (sawStop || Date.now() - t0 > 20_000)) {
				quiet++;
				if (quiet >= 6 && (s.assistantCount as number) > 0) break;
			}
			await delay(700);
		}
		turn.seconds = Math.round((Date.now() - t0) / 1000);
		await delay(1500);
		Object.assign(turn, await inspect(c));
		await c.send("Emulation.setDeviceMetricsOverride", {
			width: 1100,
			height: 1500,
			deviceScaleFactor: 2,
			mobile: false,
		});
		await delay(1200);
		await c.eval(
			`(() => { const a=[...document.querySelectorAll('[data-role=assistant]')]; a[a.length-1]?.scrollIntoView({block:'start'}); })()`,
			false,
		);
		await delay(2500);
		turn.frameHeights = await c.eval<number[]>(
			`[...document.querySelectorAll('figure.artifact iframe')].map(f => Math.round(f.getBoundingClientRect().height))`,
			false,
		);
		await shot(c, `turn${n}`);
		await c.send("Emulation.setDeviceMetricsOverride", {
			width: 390,
			height: 1500,
			deviceScaleFactor: 2,
			mobile: true,
		});
		await delay(2500);
		await c.eval(
			`(() => { const a=[...document.querySelectorAll('[data-role=assistant]')]; a[a.length-1]?.scrollIntoView({block:'start'}); })()`,
			false,
		);
		await delay(1500);
		await shot(c, `turn${n}-390`);
		await c.send("Emulation.clearDeviceMetricsOverride");
		await c.send("Page.navigate", { url: stack.origin });
		await waitFor(c, COMPOSER, 30_000);
		await delay(2500);
		turn.timelineTail = (
			await c.eval<string>(`document.body.innerText.slice(-900)`, false)
		).replace(/\n+/g, " | ");
	}
	if (values.fake) {
		const log = join(out, "model-requests.jsonl");
		const reqs = existsSync(log)
			? readFileSync(log, "utf8")
					.split("\n")
					.filter(Boolean)
					.map((l) => JSON.parse(l) as { body: string })
			: [];
		results.fakeRequests = reqs.length;
		const first = reqs.length
			? (JSON.parse(reqs[0].body) as {
					system?: unknown;
					tools?: { name: string }[];
				})
			: null;
		const sys = first
			? typeof first.system === "string"
				? first.system
				: JSON.stringify(first.system)
			: "";
		writeFileSync(join(work, "harness-system-prompt.txt"), sys);
		results.harnessPrompt = {
			chars: sys.length,
			artifactsParagraph: sys.includes("Artifacts: Use an inline artifact"),
			showingVisuals: sys.includes("Showing visuals"),
			artifactFenceExample: sys.includes("```artifact"),
			canvasStart: sys.indexOf("Showing visuals"),
			artifactStart: sys.indexOf("Artifacts: "),
			toolNames: (first?.tools ?? []).map((t) => t.name),
			delegationWords: (sys.match(/delegat[a-z]*/gi) ?? []).length,
		};
	}
	if (route === "claude" && existsSync(argvLog)) {
		const lines = readFileSync(argvLog, "utf8")
			.split("\n")
			.filter(Boolean)
			.map((l) => JSON.parse(l) as string[]);
		results.claudeRuns = lines.length;
		const sys = lines.map(
			(a) => a[a.indexOf("--append-system-prompt") + 1] ?? "",
		);
		results.systemPrompts = sys.map((s) => ({
			chars: s.length,
			artifactsParagraph: s.includes("Artifacts: Use an inline artifact"),
			showingVisuals: s.includes("Showing visuals"),
			artifactFenceExample: s.includes("```artifact"),
			canvasToolNamed: s.includes("mcp__ytimesy__canvas"),
			artifactStart: s.indexOf("Artifacts: "),
			canvasStart: s.indexOf("Showing visuals"),
		}));
		writeFileSync(join(work, "claude-system-prompt-0.txt"), sys[0] ?? "");
	}
	finish(0);
} catch (error) {
	results.failure = String(error).slice(0, 400);
	finish(1);
}
