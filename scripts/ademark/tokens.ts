// The tests that spend real Claude plan usage: tokens of "hi" and of one real
// task, for the bare `claude` CLI and for the app's Claude Code route. Run only
// with --allow-model (measure.ts refuses otherwise). Requests go through a
// recording proxy on this computer that forwards them unchanged to
// api.anthropic.com and reads the usage out of the replies (the same numbers a
// network capture gives, without needing to decrypt anything).
import { type ChildProcess, execFileSync, spawn } from "node:child_process";
import {
	cpSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { Cdp, launch, now, pageTarget, tree } from "./lib";

type Call = {
	model: string;
	bytes: number;
	input: number;
	cacheRead: number;
	cacheCreate: number;
	output: number;
	tools: number;
	systemChars: number;
	toolsChars: number;
	messagesChars: number;
	toolNames: string[];
	status: number;
};

export const HELLO = "hi";
export const REAL_PROMPT =
	"The test in this repo fails (npm test). Find the bug in sum.js, fix it, and run the test again to confirm it passes.";

async function startProxy() {
	const calls: Call[] = [];
	const bodies: string[] = [];
	const server = createServer(async (req, res) => {
		const chunks: Buffer[] = [];
		for await (const c of req) chunks.push(c as Buffer);
		const body = Buffer.concat(chunks);
		const headers: Record<string, string> = {};
		for (const [k, v] of Object.entries(req.headers))
			if (
				typeof v === "string" &&
				!["host", "content-length", "connection", "accept-encoding"].includes(k)
			)
				headers[k] = v;
		const upstream = await fetch(`https://api.anthropic.com${req.url}`, {
			method: req.method,
			headers,
			...(body.length ? { body } : {}),
		});
		const outHeaders: Record<string, string> = {};
		upstream.headers.forEach((v, k) => {
			if (
				![
					"content-encoding",
					"content-length",
					"transfer-encoding",
					"connection",
				].includes(k)
			)
				outHeaders[k] = v;
		});
		res.writeHead(upstream.status, outHeaders);
		let text = "";
		const reader = upstream.body?.getReader();
		while (reader) {
			const { done, value } = await reader.read();
			if (done) break;
			text += Buffer.from(value).toString("utf8");
			res.write(value);
		}
		res.end();
		if (
			req.url?.startsWith("/v1/messages") &&
			!req.url.includes("count_tokens")
		) {
			let b: {
				model?: string;
				system?: unknown;
				tools?: { name: string }[];
				messages?: unknown;
			} = {};
			try {
				b = JSON.parse(body.toString("utf8"));
			} catch {
				/* not json */
			}
			const len = (x: unknown) =>
				x === undefined ? 0 : JSON.stringify(x).length;
			const call: Call = {
				model: b.model ?? "?",
				bytes: body.length,
				input: 0,
				cacheRead: 0,
				cacheCreate: 0,
				output: 0,
				tools: b.tools?.length ?? 0,
				systemChars: len(b.system),
				toolsChars: len(b.tools),
				messagesChars: len(b.messages),
				toolNames: (b.tools ?? []).map((t) => t.name),
				status: upstream.status,
			};
			const take = (u: Record<string, number> | undefined) => {
				if (!u) return;
				call.input = u.input_tokens ?? call.input;
				call.cacheRead = u.cache_read_input_tokens ?? call.cacheRead;
				call.cacheCreate = u.cache_creation_input_tokens ?? call.cacheCreate;
				call.output = u.output_tokens ?? call.output;
			};
			for (const line of text.split("\n")) {
				if (!line.startsWith("data:")) continue;
				try {
					const j = JSON.parse(line.slice(5));
					if (j.type === "message_start") take(j.message?.usage);
					if (j.type === "message_delta") take(j.usage);
				} catch {
					/* partial */
				}
			}
			if (!text.includes("data:")) {
				try {
					take(JSON.parse(text).usage);
				} catch {
					/* not json */
				}
			}
			calls.push(call);
			bodies.push(body.toString("utf8"));
		}
	});
	await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
	const port = (server.address() as { port: number }).port;
	return {
		url: `http://127.0.0.1:${port}`,
		calls,
		bodies,
		close: () => server.close(),
	};
}

const total = (c: Call) => c.input + c.cacheRead + c.cacheCreate + c.output;
function summarise(calls: Call[]) {
	return {
		requests: calls.length,
		totalTokens: calls.reduce((a, c) => a + total(c), 0),
		inputIncludingCache: calls.reduce(
			(a, c) => a + c.input + c.cacheRead + c.cacheCreate,
			0,
		),
		output: calls.reduce((a, c) => a + c.output, 0),
		perRequest: calls.map((c) => ({
			model: c.model,
			input: c.input,
			cacheRead: c.cacheRead,
			cacheCreate: c.cacheCreate,
			output: c.output,
			tools: c.tools,
			systemChars: c.systemChars,
			toolsChars: c.toolsChars,
			messagesChars: c.messagesChars,
			bodyBytes: c.bytes,
			status: c.status,
		})),
		firstRequestToolNames: calls[0]?.toolNames ?? [],
	};
}

/**
 * `claude` with the user's own settings left out (their CLAUDE.md, hooks, MCP servers, plugins,
 * skills), so the count is the product's and not this one person's setup. Login is unaffected.
 * The wrapper also stands in as the app's Claude Code binary (YTIMESY_CLAUDE_BIN).
 */
function isolatedClaude(out: string) {
	const file = join(out, "claude-isolated.sh");
	writeFileSync(
		file,
		`#!/bin/sh\nexec env HOME="${process.env.HOME}" claude "$@" --setting-sources project,local --strict-mcp-config --disable-slash-commands --effort high\n`,
		{ mode: 0o755 },
	);
	return file;
}
function tinyRepo(out: string, name: string) {
	const src = join(out, "home", "code", "parser");
	const dst = join(out, name);
	rmSync(dst, { recursive: true, force: true });
	cpSync(src, dst, { recursive: true });
	return dst;
}
const claudeArgs = (prompt: string | null) => [
	...(prompt ? ["-p", prompt] : ["-p"]),
	"--output-format",
	"stream-json",
	"--verbose",
	"--model",
	"claude-opus-5-5",
	"--permission-mode",
	"bypassPermissions",
];

async function runBare(
	proxyUrl: string,
	prompt: string,
	cwd: string,
	bin: string,
) {
	const t0 = now();
	let firstOut: number | null = null;
	let firstText: number | null = null;
	const child = spawn(bin, claudeArgs(prompt), {
		cwd,
		env: { ...process.env, ANTHROPIC_BASE_URL: proxyUrl },
		stdio: ["ignore", "pipe", "pipe"],
	});
	let buf = "";
	child.stdout.on("data", (d) => {
		firstOut ??= now() - t0;
		buf += d;
		if (firstText === null && /"type":"assistant"/.test(buf))
			firstText = now() - t0;
	});
	const err: string[] = [];
	child.stderr.on("data", (d) => err.push(String(d)));
	await new Promise<void>((r) => child.once("close", () => r()));
	return {
		wallMs: now() - t0,
		firstStdoutMs: firstOut,
		firstAssistantMs: firstText,
		stderr: err.join("").slice(0, 400),
		ended: buf.slice(-300),
	};
}

export async function runModelTest(
	name: string,
	ctx: {
		out: string;
		stack: { origin: string; modelUrl: string };
		save: (n: string, d: unknown) => void;
		open: Function;
		attach: Function;
		waitFor: Function;
		quit: Function;
		startLocalChat: Function;
		ready: Function;
		submit: Function;
	},
) {
	const out = ctx.out;
	if (name === "bare-cli") {
		// Startup of the CLI itself (no model): `claude --version`, 7 runs.
		const runs: number[] = [];
		for (let i = 0; i < 7; i++) {
			const t = now();
			execFileSync("claude", ["--version"], { stdio: "ignore" });
			runs.push(now() - t);
		}
		runs.sort((a, b) => a - b);
		ctx.save("bare_cli_version_ms", { runs, median: runs[3] });
		const wrapper = isolatedClaude(out);
		for (const [label, prompt, tiny, bin] of [
			["hello", HELLO, false, wrapper],
			["real", REAL_PROMPT, true, wrapper],
			["hello_user_config", HELLO, false, "claude"],
		] as const) {
			const proxy = await startProxy();
			const cwd = tiny
				? tinyRepo(out, "bare-repo")
				: mkdtempSync(join(tmpdir(), "ademark-empty-"));
			if (tiny) {
				try {
					execFileSync("git", ["status"], { cwd, stdio: "ignore" });
				} catch {
					/* a plain copy is enough */
				}
			}
			const timing = await runBare(proxy.url, prompt, cwd, bin);
			proxy.close();
			ctx.save(`bare_cli_${label}`, { ...summarise(proxy.calls), timing });
			writeFileSync(
				join(out, `bare-cli-${label}-requests.json`),
				JSON.stringify(
					proxy.bodies.map((b) => JSON.parse(b)),
					null,
					1,
				),
			);
		}
		return;
	}
	// tokens-claude: the app's Claude Code route (it starts `claude -p` itself).
	const wrapper = isolatedClaude(out);
	const home = join(out, "home");
	for (const [label, prompt] of [
		["hello", HELLO],
		["real", REAL_PROMPT],
	] as const) {
		const proxy = await startProxy();
		const repoCopy = join(out, `app-claude-repo-${label}`, "parser");
		rmSync(join(out, `app-claude-repo-${label}`), {
			recursive: true,
			force: true,
		});
		mkdirSync(join(out, `app-claude-repo-${label}`), { recursive: true });
		cpSync(join(home, "code", "parser"), repoCopy, { recursive: true });
		rmSync(join(out, "profile-claude"), { recursive: true, force: true });
		cpSync(join(out, "profile-base"), join(out, "profile-claude"), {
			recursive: true,
		});
		const saved = JSON.parse(
			readFileSync(join(out, "profile-claude", "local-chats.json"), "utf8"),
		);
		saved.folders = [repoCopy];
		writeFileSync(
			join(out, "profile-claude", "local-chats.json"),
			JSON.stringify(saved),
			{ mode: 0o600 },
		);
		const port = 19600 + (label === "hello" ? 0 : 1);
		const app = launch({
			profile: join(out, "profile-claude"),
			origin: ctx.stack.origin,
			port,
			home,
			extraEnv: { ANTHROPIC_BASE_URL: proxy.url, YTIMESY_CLAUDE_BIN: wrapper },
		});
		const t = await pageTarget(port, 90_000);
		const c = await Cdp.connect(t.webSocketDebuggerUrl);
		await ctx.waitFor(c, `document.querySelector('textarea')`, 60_000);
		await c.eval(
			`(() => { const b=[...document.querySelectorAll('button')].find(e=>e.textContent.trim()==='Continue'); if (b) b.click(); })()`,
			false,
		);
		await delay(2500);
		await c
			.eval(`window.ytimesyDesktop.local.checkClaudeCode()`)
			.catch(() => undefined);
		// The computer tells the server its new capability at its next heartbeat (every 20 s).
		await delay(26_000);
		await c.send("Page.reload");
		await delay(5000);
		console.log(
			"local status",
			JSON.stringify(
				await c.eval(
					`window.ytimesyDesktop.local.status().then(s => ({ providers: s.providers, claudeCode: s.claudeCode, paired: s.paired }))`,
				),
			),
		);
		// A new chat on this computer, on the Claude Code model.
		await c.send("Input.dispatchKeyEvent", {
			type: "rawKeyDown",
			key: "O",
			code: "KeyO",
			windowsVirtualKeyCode: 79,
			modifiers: 12,
		});
		await c.send("Input.dispatchKeyEvent", {
			type: "keyUp",
			key: "O",
			code: "KeyO",
			windowsVirtualKeyCode: 79,
			modifiers: 12,
		});
		await ctx.waitFor(
			c,
			`document.querySelector('[data-kind=where-it-runs]')`,
			30_000,
		);
		await c.eval(
			`document.querySelector('[data-kind=where-it-runs] button').click()`,
			false,
		);
		await ctx.waitFor(
			c,
			`[...document.querySelectorAll('[role=option]')].some(e=>e.textContent.includes('This computer'))`,
		);
		await c.eval(
			`[...document.querySelectorAll('[role=option]')].find(e=>e.textContent.includes('This computer')).click()`,
			false,
		);
		await c.eval(
			`document.querySelector('#session-harness-select').click()`,
			false,
		);
		await ctx.waitFor(c, `document.querySelector('[data-local-source]')`);
		// One provider's models at a time: switch to Claude Code through the picker's rail when needed.
		const hasClaude = `document.querySelector('[data-local-source="claude-code"]')`;
		if (!(await c.eval<boolean>(`Boolean(${hasClaude})`, false))) {
			console.log(
				"rail:",
				await c.eval(
					`[...document.querySelectorAll('[aria-label*="rovider"] *, [data-local-rail] *')].filter(e=>!e.children.length).map(e=>e.tagName+':'+(e.getAttribute('aria-label')||e.textContent).slice(0,30)).join(' | ').slice(0,600)`,
					false,
				),
			);
			await c.eval(
				`(() => { const b=[...document.querySelectorAll('*')].filter(e=>/claude code/i.test(e.getAttribute('aria-label')||'') || (e.children.length===0 && /^claude code$/i.test(e.textContent.trim())))[0]; if (b) (b.closest('button,[role=tab],[role=option],a')||b).click(); })()`,
				false,
			);
			await delay(800);
		}
		const picked = await c.eval<string>(
			`(() => { const sec = ${hasClaude}; if (!sec) return 'none: sources ' + [...document.querySelectorAll('[data-local-source]')].map(e=>e.getAttribute('data-local-source')).join(','); const o = [...sec.querySelectorAll('[data-model-option]')].find(e=>/opus 5\\.5/i.test(e.textContent)); if (!o) return 'none: claude-code models ' + [...sec.querySelectorAll('[data-model-option]')].map(e=>e.textContent.trim().slice(0,30)).join('|'); o.click(); return 'claude-code: ' + o.textContent.trim().slice(0,40); })()`,
			false,
		);
		console.log(`model picked: ${picked}`);
		if (picked.startsWith("none")) {
			ctx.save(`tokens_claude_${label}`, {
				error: "Claude Code Opus 5.5 not offered",
				picked,
			});
			await ctx.quit(app, c);
			proxy.close();
			return;
		}
		await delay(500);
		await c.send("Input.dispatchKeyEvent", {
			type: "rawKeyDown",
			key: "Escape",
			code: "Escape",
			windowsVirtualKeyCode: 27,
		});
		await c.send("Input.dispatchKeyEvent", {
			type: "keyUp",
			key: "Escape",
			code: "Escape",
			windowsVirtualKeyCode: 27,
		});
		await c.eval(`document.querySelector('textarea').focus()`, false);
		await c.send("Input.insertText", { text: prompt });
		const t0 = now();
		await ctx.submit(c);
		// Done when a request has been seen and no claude process is left under the app for 15 s.
		let idleSince = 0;
		const treeKinds = () =>
			tree(app.pid).filter(
				(p) => /\bclaude\b/.test(p.command) && !/--type=/.test(p.command),
			);
		for (;;) {
			await delay(1000);
			if (now() - t0 > 240_000) break;
			if (
				proxy.calls.length === 0 &&
				now() - t0 > 45_000 &&
				treeKinds().length === 0
			) {
				console.log(
					"no model request after 45 s and no claude process: the turn did not start",
				);
				break;
			}
			if (proxy.calls.length > 0 && treeKinds().length === 0) {
				idleSince ||= now();
				if (now() - idleSince > 15_000) break;
			} else idleSince = 0;
		}
		await ctx.quit(app, c);
		proxy.close();
		ctx.save(`tokens_claude_${label}`, {
			...summarise(proxy.calls),
			prompt,
			note: "app Claude Code route (claude -p spawned by the app), user CLAUDE.md/hooks/MCP/plugins/skills left out by a wrapper binary (YTIMESY_CLAUDE_BIN), --effort high added by the wrapper, model claude-opus-5-5",
		});
		writeFileSync(
			join(out, `app-claude-${label}-requests.json`),
			JSON.stringify(
				proxy.bodies.map((b) => JSON.parse(b)),
				null,
				1,
			),
		);
	}
}
void (null as unknown as ChildProcess);
void existsSync;
