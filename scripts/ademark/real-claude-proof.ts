// Real Claude Code on this computer's own `claude` login, in the real desktop app (hidden window,
// throwaway profile, ports and database; the app's own secrets use the mock keychain; the CLI uses
// the real HOME so it finds its login; the agent-session import is pointed at an empty folder so
// nothing of the owner's sessions is read). Tiny prompts only.
//
//   ADEMARK_APP=<electron> ADEMARK_APP_DIR=packages/desktop \
//   node --import tsx scripts/ademark/real-claude-proof.ts --out <dir> [--port 19500] [--mode on|off] [--steps reply,second,stop,browser,commit]
//
// Needs stack.ts running in the same --out (use --local-only on the stack for --mode on). With
// --mode on (YTIMESY_LOCAL_ONLY=*) the computer's edge address is a RECORDING server that refuses
// everything: a real turn must still run. Steps (each a real turn):
//   reply    a new chat on Claude Code: "Reply with exactly: ok"
//   second   a second turn in the same chat
//   stop     a long turn (a shell sleep) is stopped from the page's own Stop button
//   browser  the agent opens a throwaway local page with mcp__ytimesy__browser_* and reports its
//            title; the Browser tab opens by itself
//   commit   the agent creates a file and commits it on the chat's branch
// Local-Claude parity steps (docs/local-claude-parity.md). The app starts the CLI through a recording
// wrapper (YTIMESY_CLAUDE_BIN) that logs every command line and tees the CLI's stream-json:
//   parity        a real turn; the command line and the CLI's own tool list are checked: ytimesy's
//                 ask_user is served, the orchestration/scheduling built-ins are off, the file and
//                 shell tools and the Task tool are on (documented exceptions)
//   askuser       a real turn where the agent asks a question with mcp__ytimesy__ask_user: the page
//                 shows the question card and the turn ends
//   version       NO real turn (--fake-version 2.0.50 --stub 1): the wrapper reports an old CLI and
//                 answers a stub result; the chat shows the one-time version line, once
//   usersettings  NO real turn (--user-settings 0 --stub 1): the command line carries
//                 --setting-sources project,local
// Page screenshots only (CDP).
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

const { values } = parseArgs({
	options: {
		out: { type: "string" },
		mode: { type: "string", default: "on" },
		port: { type: "string", default: "19500" },
		steps: { type: "string", default: "reply,second,stop,browser,commit" },
		"fake-version": { type: "string" },
		stub: { type: "string" },
		"user-settings": { type: "string" },
	},
});
if (!values.out) throw new Error("--out <dir> is required");
const out = resolve(values.out);
const on = values.mode !== "off";
const steps = new Set(String(values.steps).split(","));
const port = Number(values.port);
const stack = JSON.parse(readFileSync(join(out, "stack.json"), "utf8")) as {
	origin: string;
	cookie: string;
};
const work = join(out, `real-claude-${values.mode}`);
const repo = join(work, "code", "claude-proof-app");
const profile = join(work, "profile");
const shots = join(work, "shots");
const sessionsHome = join(work, "no-sessions");
const COMPOSER = `document.querySelector('textarea[placeholder^="What would you like"], textarea[placeholder^="Follow up"], textarea[placeholder^="Message"], textarea')`;
const results: Record<string, unknown> = { mode: values.mode };
const launched: Launched[] = [];
let pageServer: ReturnType<typeof createServer> | null = null;

const finish = (code: number) => {
	console.log(JSON.stringify(results, null, 1));
	writeFileSync(join(shots, "report.json"), JSON.stringify(results, null, 2));
	for (const app of launched) app.kill();
	pageServer?.close();
	process.exit(code);
};
// The whole proof is bounded: past twelve minutes it reports what it has and ends.
const overall = setTimeout(() => {
	console.error("[proof] overall timeout (12 minutes)");
	results.timedOut = true;
	finish(2);
}, 720_000);
overall.unref?.();
for (const event of ["uncaughtException", "unhandledRejection"] as const)
	process.on(event, (error) => {
		console.error(`[proof] ${event}:`, error);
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
for (const dir of [repo, shots, sessionsHome])
	mkdirSync(dir, { recursive: true });
writeFileSync(gitConfig, "");
git(repo, "init", "--quiet", "-b", "main");
writeFileSync(join(repo, "README.md"), "# claude proof app\n");
git(repo, "add", ".");
git(repo, "commit", "--quiet", "-m", "first");

// ---- the recording wrapper the app starts instead of `claude` (parity steps)
const argvLog = join(work, "claude-argv.log");
const streamLog = join(work, "claude-stream.log");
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
if (args[0] === "--version") {
  if (process.env.FAKE_CLAUDE_VERSION) { console.log(process.env.FAKE_CLAUDE_VERSION + " (Claude Code)"); process.exit(0); }
} else {
  fs.appendFileSync(process.env.PARITY_ARGV_LOG, JSON.stringify(args) + "\\n");
  if (process.env.FAKE_CLAUDE_STUB) {
    process.stdin.resume();
    const id = "11111111-1111-4111-8111-111111111111";
    console.log(JSON.stringify({ type: "system", subtype: "init", session_id: id }));
    console.log(JSON.stringify({ type: "result", subtype: "success", is_error: false, result: "stub", session_id: id }));
    process.exit(0);
  }
}
const child = spawn(process.env.REAL_CLAUDE, args, { stdio: ["inherit", "pipe", "inherit"] });
child.stdout.on("data", (d) => { fs.appendFileSync(process.env.PARITY_STREAM_LOG, d); process.stdout.write(d); });
child.on("close", (code) => process.exit(code ?? 0));
`,
	{ mode: 0o755 },
);
/** The command lines the CLI was started with, newest last. */
const argvSeen = (): string[][] =>
	existsSync(argvLog)
		? readFileSync(argvLog, "utf8")
				.split("\n")
				.filter(Boolean)
				.map((line) => JSON.parse(line) as string[])
		: [];

// ---- the recording server that refuses everything the runner asks of "the server"
const seen = new Map<string, number>();
const recorder = createServer((request, response) => {
	const path = new URL(request.url ?? "/", "http://x").pathname;
	const key = `${request.method} ${path}`;
	seen.set(key, (seen.get(key) ?? 0) + 1);
	request.resume();
	request.on("end", () => {
		response.writeHead(503, { "content-type": "application/json" });
		response.end("{}");
	});
});
recorder.on("upgrade", (request, socket) => {
	const path = new URL(request.url ?? "/", "http://x").pathname;
	const key = `UPGRADE ${path}`;
	seen.set(key, (seen.get(key) ?? 0) + 1);
	socket.destroy();
});
await new Promise<void>((done) => recorder.listen(0, "127.0.0.1", done));
const recorderUrl = `http://127.0.0.1:${(recorder.address() as { port: number }).port}`;

// ---- the throwaway page the browser step opens
pageServer = createServer((_request, response) => {
	response.writeHead(200, { "content-type": "text/html" });
	response.end(
		"<!doctype html><title>Proof Page 42</title><h1>Proof Page 42</h1><p>hello from the proof page</p>",
	);
});
await new Promise<void>((done) => pageServer?.listen(0, "127.0.0.1", done));
const pageUrl = `http://127.0.0.1:${(pageServer.address() as { port: number }).port}/`;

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
async function chooseClaudeCode(c: Cdp) {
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
	const options = await c.eval<string[]>(
		`[...document.querySelectorAll('[data-local-source] [data-model-option]')].map(e => e.closest('[data-local-source]').getAttribute('data-local-source') + ' | ' + e.textContent.trim().slice(0, 60))`,
		false,
	);
	results.modelOptions = options;
	const picked = await c.eval<string>(
		`(() => { const o = [...document.querySelectorAll('[data-local-source] [data-model-option]')].find(e => /claude/i.test(e.closest('[data-local-source]').getAttribute('data-local-source') + e.textContent) && /code/i.test(e.closest('[data-local-source]').getAttribute('data-local-source') + e.closest('[data-local-source]').textContent)) || [...document.querySelectorAll('[data-local-source] [data-model-option]')].find(e => /claude/i.test(e.textContent)); if (!o) return ''; o.click(); return o.textContent.trim().slice(0, 60); })()`,
		false,
	);
	results.modelPicked = picked;
	await waitFor(c, `document.querySelector('[data-kind=local-folder]')`);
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
		// The real HOME: the `claude` CLI finds its own login there.
		home: homedir(),
		extraEnv: {
			YTIMESY_LOCAL_FIRST: "*",
			...(on ? { YTIMESY_LOCAL_ONLY: "*" } : {}),
			YTIMESY_AGENT_SESSIONS_HOME: sessionsHome,
			// The CLI is started through the recording wrapper (parity steps).
			YTIMESY_CLAUDE_BIN: wrapper,
			REAL_CLAUDE: realClaude,
			PARITY_ARGV_LOG: argvLog,
			PARITY_STREAM_LOG: streamLog,
			...(values["fake-version"]
				? { FAKE_CLAUDE_VERSION: values["fake-version"] }
				: {}),
			...(values.stub ? { FAKE_CLAUDE_STUB: "1" } : {}),
			...(values["user-settings"]
				? { YTIMESY_CLAUDE_USER_SETTINGS: values["user-settings"] }
				: {}),
			GIT_CONFIG_GLOBAL: gitConfig,
			YTIMESY_DEV_AUTO_RECOVERY_FILE: join(work, "recovery.txt"),
			YTIMESY_DEV_AUTO_CONFIRM: "1",
			YTIMESY_DEV_HIDE_WINDOW: "1",
		},
	});
	launched.push(app);
	return app;
};
const pageText = (c: Cdp) =>
	c.eval<string>(`document.body.innerText.slice(0, 5000)`, false);

try {
	// ---- profile: pair with the stack, folder ----------------------------------------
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
		const status = await c.eval<{
			providers?: string[];
			claudeCode?: string | null;
		}>(`window.ytimesyDesktop.local.status()`);
		results.providers = status.providers;
		results.claudeCodeVersion = status.claudeCode ?? null;
		await delay(1500);
		await app.quit();
		const file = join(profile, "local-chats.json");
		const saved = JSON.parse(readFileSync(file, "utf8"));
		saved.folders = [repo];
		if (on) {
			const repoint = (value: unknown): void => {
				if (!value || typeof value !== "object") return;
				for (const [key, inner] of Object.entries(value)) {
					if (key === "edgeUrl" && typeof inner === "string")
						(value as Record<string, unknown>)[key] = recorderUrl;
					else repoint(inner);
				}
			};
			repoint(saved);
		}
		writeFileSync(file, JSON.stringify(saved), { mode: 0o600 });
	}
	seen.clear();

	// ---- the chat ----------------------------------------------------------------------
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
	await press(c, { key: "O", code: "KeyO", vk: 79, modifiers: 12 });
	results.pickedClaudeCode = await chooseClaudeCode(c);
	if (!results.pickedClaudeCode) {
		results.failure = "no Claude Code model option in the picker";
		await shot(c, "0-picker");
		finish(1);
	}
	const t0 = Date.now();
	// Where the page is, every 700 ms: a change of address or of the chat's title is logged with the step it happened in.
	let step = "start";
	const nav: string[] = [];
	let lastNav = "";
	const watcher = setInterval(() => {
		void c
			.eval<string>(
				`location.pathname + ' | ' + (document.querySelector('.session-title-copy')?.textContent || '').slice(0, 30) + ' | stop=' + Boolean(document.querySelector('button[aria-label="Stop"]'))`,
				false,
			)
			.then((now) => {
				if (now !== lastNav) {
					lastNav = now;
					nav.push(`${Math.round((Date.now() - t0) / 1000)}s [${step}] ${now}`);
				}
			})
			.catch(() => undefined);
	}, 700);
	results.nav = nav;

	if (steps.has("reply")) {
		step = "reply";
		results.replySent = await sendText(c, "Reply with exactly: ok");
		await waitFor(c, `location.pathname.includes('/thread/')`, 20_000);
		const url = await c.eval<string>("location.href", false);
		results.chatId = url.split("/thread/")[1]?.split(/[?#]/)[0] ?? "";
		results.replyAnswered = await waitFor(
			c,
			`(() => { const a=[...document.querySelectorAll('[data-role=assistant]')]; return a.some(e => /^\\s*ok[.!]?\\s*$/i.test(e.innerText.trim())); })()`,
			150_000,
		);
		results.replySeconds = Math.round((Date.now() - t0) / 1000);
		results.replyText = (await lastAssistant(c)).slice(0, 80);
		await shot(c, "1-reply");
	}
	if (steps.has("second")) {
		results.secondSent = await sendText(c, "Reply with exactly: ok2");
		results.secondAnswered = await waitFor(
			c,
			`[...document.querySelectorAll('[data-role=assistant]')].some(e => /^\\s*ok2[.!]?\\s*$/i.test(e.innerText.trim()))`,
			150_000,
		);
		await shot(c, "2-second");
		// One chat took both messages: the same address, and the store holds one chat.
		results.sameChatAfterSecond = await c.eval<boolean>(
			`location.pathname.includes(${JSON.stringify(results.chatId)})`,
			false,
		);
		results.chatsInStore = await c
			.eval<number>(
				"window.ytimesyDesktop.chats.list().then((l) => l.chats.length)",
				false,
			)
			.catch(() => -1);
	}
	if (steps.has("stop")) {
		step = "stop";
		results.stopSent = await sendText(
			c,
			"Run the shell command `sleep 90` and then reply with exactly: done",
		);
		results.stopRunning = await waitFor(
			c,
			`document.querySelector('button[aria-label="Stop"]')`,
			60_000,
		);
		await delay(8000);
		await shot(c, "3a-before-stop");
		results.stopClicked = await c.eval<boolean>(
			`(() => { const b = document.querySelector('button[aria-label="Stop"]'); if (!b) return false; b.click(); return true; })()`,
			false,
		);
		const stoppedAt = Date.now();
		results.stopEnded = await waitFor(
			c,
			`!document.querySelector('button[aria-label="Stop"]')`,
			30_000,
		);
		results.stopSeconds = Math.round((Date.now() - stoppedAt) / 1000);
		await delay(4000);
		results.afterStopText = (await pageText(c)).slice(-300);
		results.afterStopRunning = await running(c);
		await shot(c, "3b-after-stop");
	}
	if (steps.has("stopthen")) {
		// After the Stop above: the next message must not bring the stopped command back.
		step = "stopthen";
		const sleepers = () => {
			try {
				return execFileSync("pgrep", ["-f", "sleep 90"], { encoding: "utf8" })
					.split("\n")
					.filter(Boolean);
			} catch {
				return [];
			}
		};
		const before = sleepers();
		const sleepCards = () =>
			c.eval<number>(
				`(document.body.innerText.match(/sleep 90/g) || []).length`,
				false,
			);
		const cardsBefore = await sleepCards();
		results.stopthenSleepersBefore = before.length;
		results.stopthenSent = await sendText(c, "Reply with exactly: ok3");
		const seen = new Set<string>();
		const end = Date.now() + 150_000;
		let answered = false;
		while (Date.now() < end && !answered) {
			for (const pid of sleepers()) if (!before.includes(pid)) seen.add(pid);
			answered = await c.eval<boolean>(
				`[...document.querySelectorAll('[data-role=assistant]')].some(e => /^\\s*ok3[.!]?\\s*$/i.test(e.innerText.trim()))`,
				false,
			);
			await delay(1000);
		}
		await delay(5000);
		for (const pid of sleepers()) if (!before.includes(pid)) seen.add(pid);
		results.stopthenAnswered = answered;
		results.stopthenNewSleepProcesses = seen.size;
		results.stopthenSleepCardsBefore = cardsBefore;
		results.stopthenSleepCardsAfter = await sleepCards();
		results.stopthenReplyText = (await lastAssistant(c)).slice(0, 80);
		await shot(c, "3c-after-stop-then-ok");
	}
	const streamEvents = (): Record<string, unknown>[] =>
		existsSync(streamLog)
			? readFileSync(streamLog, "utf8")
					.split("\n")
					.filter(Boolean)
					.flatMap((line) => {
						try {
							return [JSON.parse(line) as Record<string, unknown>];
						} catch {
							return [];
						}
					})
			: [];
	const flagOf = (line: string[], name: string) => {
		const at = line.indexOf(name);
		return at < 0 ? null : (line[at + 1] ?? null);
	};
	if (steps.has("parity")) {
		step = "parity";
		results.paritySent = await sendText(c, "Reply with exactly: ok");
		results.parityAnswered = await waitFor(
			c,
			`[...document.querySelectorAll('[data-role=assistant]')].some(e => /^\\s*ok[.!]?\\s*$/i.test(e.innerText.trim()))`,
			150_000,
		);
		const line = argvSeen().at(-1) ?? [];
		const off = (flagOf(line, "--disallowedTools") ?? "")
			.split(",")
			.filter(Boolean);
		const prompt = flagOf(line, "--append-system-prompt") ?? "";
		const init = streamEvents().find(
			(event) => event.type === "system" && event.subtype === "init",
		) as { tools?: string[]; mcp_servers?: unknown } | undefined;
		const tools = init?.tools ?? [];
		results.parityArgs = {
			disallowedTools: off,
			hasMcpConfig: line.includes("--mcp-config"),
			settingSources: flagOf(line, "--setting-sources"),
			effort: flagOf(line, "--effort"),
			toolsLine: prompt
				.split("\n")
				.find((l) => l.startsWith("ytimesy adds tools")),
		};
		results.parityCliTools = {
			count: tools.length,
			ytimesy: tools.filter((name) => name.startsWith("mcp__ytimesy__")),
			fileAndShellOn: ["Bash", "Read", "Write", "Edit", "Glob", "Grep"].filter(
				(name) => tools.includes(name),
			),
			taskOn: ["Task", "Agent"].filter((name) => tools.includes(name)),
			orchestrationOn: [
				"AskUserQuestion",
				"Workflow",
				"SendMessage",
				"CronCreate",
				"ScheduleWakeup",
				"EnterWorktree",
				"ExitWorktree",
				"PushNotification",
			].filter((name) => tools.includes(name)),
		};
		await shot(c, "6-parity");
	}
	if (steps.has("askuser")) {
		step = "askuser";
		results.askSent = await sendText(
			c,
			"Use the mcp__ytimesy__ask_user tool to ask me which colour I prefer, with the options Red and Blue. Then end your turn.",
		);
		results.askCard = await waitFor(
			c,
			`(() => { const b = [...document.querySelectorAll('button')].map(e => e.textContent.trim()); return b.some(t => /^Red/.test(t)) && b.some(t => /^Blue/.test(t)); })()`,
			150_000,
		);
		results.askEnded = await waitFor(
			c,
			`!document.querySelector('button[aria-label="Stop"]')`,
			60_000,
		);
		await shot(c, "7-askuser");
	}
	// Delegation (docs/local-helpers.md): the real Claude starts a helper through ytimesy's
	// mcp__ytimesy__agent (not its own Task tool), the helper answers, the parent reports it.
	const toolUses = () =>
		streamEvents().flatMap((event) => {
			const content = (event as { message?: { content?: unknown } }).message
				?.content;
			return Array.isArray(content)
				? (content as { type?: string; name?: string }[])
						.filter((block) => block.type === "tool_use")
						.map((block) => String(block.name ?? ""))
				: [];
		});
	if (steps.has("delegate")) {
		step = "delegate";
		results.delegateSent = await sendText(
			c,
			"Use the mcp__ytimesy__agent tool to start a read-only researcher helper with the title 'Count files' and this brief: 'List the entries in the repository root folder and reply with only how many there are.' Set wait to true. When its report comes back, reply with exactly: HELPER-COUNT:<the number>",
		);
		results.delegateAnswered = await waitFor(
			c,
			`[...document.querySelectorAll('[data-role=assistant]')].some(e => /HELPER-COUNT:\\s*\\d+/.test(e.innerText))`,
			360_000,
		);
		const uses = toolUses();
		results.delegateTools = [...new Set(uses)];
		results.delegateUsedYtimesyAgent = uses.includes("mcp__ytimesy__agent");
		results.delegateUsedBuiltInTask =
			uses.includes("Task") || uses.includes("Agent");
		results.delegateReply = (await lastAssistant(c)).slice(0, 120);
		await shot(c, "8-delegate");
	}
	if (steps.has("parallel")) {
		step = "parallel";
		results.parallelSent = await sendText(
			c,
			"Use the mcp__ytimesy__agent tool twice, in the same message, to start two read-only researcher helpers without waiting: one titled 'Alpha' with the brief 'Reply with exactly: ALPHA-OK' and one titled 'Beta' with the brief 'Reply with exactly: BETA-OK'. End your turn after starting them. When both reports have arrived as messages, reply with exactly: BOTH:ALPHA-OK,BETA-OK",
		);
		results.parallelAnswered = await waitFor(
			c,
			`[...document.querySelectorAll('[data-role=assistant]')].some(e => /BOTH:\\s*ALPHA-OK,\\s*BETA-OK/.test(e.innerText))`,
			420_000,
		);
		const uses = toolUses();
		results.parallelAgentCalls = uses.filter(
			(name) => name === "mcp__ytimesy__agent",
		).length;
		results.parallelBuiltInTask = uses.some(
			(name) => name === "Task" || name === "Agent",
		);
		await shot(c, "9-parallel");
	}
	if (steps.has("stopcascade")) {
		step = "stopcascade";
		const sleepers = () => {
			try {
				return execFileSync("pgrep", ["-f", "sleep 117"], {
					encoding: "utf8",
				})
					.split("\n")
					.filter(Boolean);
			} catch {
				return [];
			}
		};
		results.cascadeSent = await sendText(
			c,
			"Use the mcp__ytimesy__agent tool to start a read-only researcher helper titled 'Sleeper' with the brief 'Run the shell command `sleep 117` and then reply with exactly: SLEPT'. Set wait to true.",
		);
		results.cascadeSleeperStarted = await (async () => {
			for (let i = 0; i < 90; i++) {
				if (sleepers().length) return true;
				await delay(1000);
			}
			return false;
		})();
		await shot(c, "10a-helper-running");
		results.cascadeStopClicked = await c.eval<boolean>(
			`(() => { const b = document.querySelector('button[aria-label="Stop"]'); if (!b) return false; b.click(); return true; })()`,
			false,
		);
		results.cascadeEnded = await waitFor(
			c,
			`!document.querySelector('button[aria-label="Stop"]')`,
			30_000,
		);
		await delay(12_000);
		results.cascadeSleepersAfter = sleepers().length;
		await shot(c, "10b-after-stop");
	}
	if (steps.has("panelstop")) {
		// The agent panel's own Stop on one working local helper: the helper stops, the lead stays.
		step = "panelstop";
		const sleepers = () => {
			try {
				return execFileSync("pgrep", ["-f", "sleep 119"], {
					encoding: "utf8",
				})
					.split("\n")
					.filter(Boolean);
			} catch {
				return [];
			}
		};
		results.panelSent = await sendText(
			c,
			"Use the mcp__ytimesy__agent tool to start a read-only researcher helper titled 'Napper' with the brief 'Run the shell command `sleep 119` and then reply with exactly: NAPPED'. Set wait to false and reply with exactly: STARTED",
		);
		results.panelSleeperStarted = await (async () => {
			for (let i = 0; i < 90; i++) {
				if (sleepers().length) return true;
				await delay(1000);
			}
			return false;
		})();
		results.panelStopShown = await waitFor(
			c,
			`!!document.querySelector('button.agent-row-stop')`,
			40_000,
		);
		await shot(c, "11a-panel-stop-shown");
		results.panelStopClicked = await c.eval<boolean>(
			`(() => { const b = document.querySelector('button.agent-row-stop'); if (!b) return false; b.click(); return true; })()`,
			false,
		);
		await delay(15_000);
		results.panelSleepersAfter = sleepers().length;
		results.panelHelperStates = await c.eval<string>(
			`window.ytimesyDesktop.chats.list().then(l => JSON.stringify((l.helpers || []).map(h => [h.title, h.taskState, h.interrupted])))`,
			true,
		);
		results.panelStopGone = await c.eval<boolean>(
			`!document.querySelector('button.agent-row-stop')`,
			false,
		);
		await shot(c, "11b-panel-after-stop");
	}
	if (steps.has("version") || steps.has("usersettings")) {
		step = "stub";
		const notices = () =>
			c.eval<number>(
				`(document.body.innerText.match(/older than 2\\.1\\./g) || []).length`,
				false,
			);
		results.stubSent = await sendText(c, "hello");
		results.stubAnswered = await waitFor(
			c,
			`document.body.innerText.includes('stub')`,
			60_000,
		);
		await delay(2500);
		results.versionLines = await notices();
		results.stubSecondSent = await sendText(c, "hello again");
		await waitFor(
			c,
			`(document.body.innerText.match(/stub/g) || []).length >= 2`,
			60_000,
		);
		await delay(2500);
		results.versionLinesAfterSecond = await notices();
		results.pageTail = (await pageText(c)).slice(-500);
		results.lastArgs = argvSeen().at(-1) ?? [];
		results.settingSources = flagOf(
			(results.lastArgs as string[]) ?? [],
			"--setting-sources",
		);
		await shot(c, "8-stub");
	}
	if (steps.has("browser")) {
		step = "browser";
		const before = await c.eval<boolean>(
			`Boolean(document.querySelector('[data-view="browser"], [aria-label="Browser"][aria-selected="true"]'))`,
			false,
		);
		results.browserTabBefore = before;
		results.browserSent = await sendText(
			c,
			`Use the browser tool mcp__ytimesy__browser_open to open ${pageUrl} then tell me the page title. Reply with the title only.`,
		);
		results.browserAnswered = await waitFor(
			c,
			`[...document.querySelectorAll('[data-role=assistant]')].some(e => /Proof Page 42/.test(e.innerText))`,
			180_000,
		);
		await delay(2500);
		results.browserTabOpened = await c.eval<boolean>(
			`/Browser/.test(document.body.innerText) && Boolean(document.querySelector('[data-view="browser"], [aria-label="Browser"], [data-inspector-view="browser"]'))`,
			false,
		);
		results.browserText = (await lastAssistant(c)).slice(0, 160);
		await shot(c, "4-browser");
	}
	if (steps.has("commit")) {
		step = "commit";
		results.commitSent = await sendText(
			c,
			"Create a file hello.txt containing the single word hi, then commit it with the message 'add hello'. Reply with exactly: committed",
		);
		results.commitAnswered = await waitFor(
			c,
			`[...document.querySelectorAll('[data-role=assistant]')].some(e => /committed/i.test(e.innerText))`,
			180_000,
		);
		await delay(2000);
		let branches = "";
		let log = "";
		try {
			branches = git(repo, "branch", "--list", "ytimesy/*");
			const wt = git(repo, "worktree", "list", "--porcelain");
			const dirs = [...wt.matchAll(/^worktree (.+)$/gm)].map(
				(m) => m[1] as string,
			);
			results.worktrees = dirs.length;
			for (const dir of dirs) {
				if (dir === repo) continue;
				log += `${dir}: ${git(dir, "log", "--oneline", "-3")}\n${git(dir, "status", "--short")}\n`;
			}
		} catch (error) {
			log = String(error).slice(0, 200);
		}
		results.branches = branches;
		results.worktreeLog = log;
		await shot(c, "5-commit");
	}
	clearInterval(watcher);
	results.recorder = Object.fromEntries(seen);
	results.totalSeconds = Math.round((Date.now() - t0) / 1000);
	finish(0);
} catch (error) {
	results.failure = String(error).slice(0, 400);
	finish(1);
}
