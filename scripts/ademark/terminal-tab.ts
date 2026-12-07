// Real-Electron proof of the Terminal tab for a chat on this computer
// (docs/local-execution.md, "The Terminal tab"), hidden window, own ports:
//   1. a chat runs on this computer (local-first on, scripted model);
//   2. its right panel offers Terminal, in the strip from the first paint;
//   3. the Terminal tab opens a real shell: `pwd` prints the chat's worktree;
//   4. output survives a tab switch (the shell lives on), stays in memory (no
//      file in the app's profile or the project holds it), and the bridge is
//      exposed only as the app's own page gets it;
//   5. closing the tab ends the shell, and quitting the app ends them all.
//
//   node --import tsx scripts/ademark/terminal-tab.ts --out <dir> [--port 48720]
//
// Needs stack.ts running in the same --out, and ADEMARK_APP / ADEMARK_APP_DIR
// for the unpackaged app. It kills only what it started. Screenshots are CDP
// page captures only (never the screen).
import { execFileSync } from "node:child_process";
import {
	existsSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	realpathSync,
	rmSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { parseArgs } from "node:util";
import { chatWorktreePlace } from "../../src/server/jobs/device-workspace";
import { Cdp, type Launched, launch, pageTarget, tree } from "./lib";

const { values } = parseArgs({
	options: {
		out: { type: "string" },
		port: { type: "string", default: "48720" },
	},
});
if (!values.out) throw new Error("--out <dir> is required");
const out = resolve(values.out);
const stack = JSON.parse(readFileSync(join(out, "stack.json"), "utf8")) as {
	origin: string;
	cookie: string;
	modelUrl: string;
};
const port = Number(values.port);
const work = join(out, "terminal");
const home = join(work, "home");
const repo = join(work, "code", "app");
const profile = join(work, "profile");
const shots = join(work, "shots");
const COMPOSER = `document.querySelector('textarea[placeholder^="What would you like"], textarea[placeholder^="Follow up"]')`;
const ANSWER = "Hello there, friend.";
const results: Record<string, unknown> = {};
const gitEnv = {
	...process.env,
	HOME: home,
	GIT_CONFIG_GLOBAL: join(home, ".gitconfig"),
	GIT_AUTHOR_NAME: "Proof",
	GIT_AUTHOR_EMAIL: "proof@example.com",
	GIT_COMMITTER_NAME: "Proof",
	GIT_COMMITTER_EMAIL: "proof@example.com",
};
const git = (cwd: string, ...args: string[]) =>
	execFileSync("git", args, { cwd, env: gitEnv, encoding: "utf8" }).trim();

rmSync(work, { recursive: true, force: true });
mkdirSync(repo, { recursive: true });
mkdirSync(home, { recursive: true });
mkdirSync(shots, { recursive: true });
writeFileSync(join(home, ".gitconfig"), "");
git(repo, "init", "--quiet", "-b", "main");
writeFileSync(join(repo, "README.md"), "# proof app\n");
git(repo, "add", ".");
git(repo, "commit", "--quiet", "-m", "first");
const realRepo = realpathSync(repo);

async function waitFor(c: Cdp, expression: string, timeoutMs = 30_000) {
	const end = Date.now() + timeoutMs;
	for (;;) {
		try {
			if (await c.eval<boolean>(`Boolean(${expression})`, false)) return true;
		} catch {
			// navigating
		}
		if (Date.now() > end) return false;
		await delay(50);
	}
}
async function press(
	c: Cdp,
	o: {
		key: string;
		code: string;
		vk: number;
		modifiers?: number;
		text?: string;
	},
) {
	await c.send("Input.dispatchKeyEvent", {
		type: o.text ? "keyDown" : "rawKeyDown",
		key: o.key,
		code: o.code,
		windowsVirtualKeyCode: o.vk,
		modifiers: o.modifiers ?? 0,
		...(o.text ? { text: o.text } : {}),
	});
	await c.send("Input.dispatchKeyEvent", {
		type: "keyUp",
		key: o.key,
		code: o.code,
		windowsVirtualKeyCode: o.vk,
		modifiers: o.modifiers ?? 0,
	});
}
/** Real key events into the focused xterm. */
async function typeLine(c: Cdp, line: string) {
	for (const ch of line)
		if (!/[a-z0-9 ]/i.test(ch)) await c.send("Input.insertText", { text: ch });
		else
			await press(c, {
				key: ch,
				code: ch === " " ? "Space" : `Key${ch.toUpperCase()}`,
				vk: ch.toUpperCase().charCodeAt(0),
				text: ch,
			});
	await press(c, { key: "Enter", code: "Enter", vk: 13, text: "\r" });
}
const enter = async (c: Cdp) => {
	await c.eval(`${COMPOSER}?.focus()`, false);
	await press(c, { key: "Enter", code: "Enter", vk: 13 });
};
async function clickText(c: Cdp, selector: string, needle: string) {
	return c.eval<boolean>(
		`(() => { const el = [...document.querySelectorAll(${JSON.stringify(selector)})].find(e => (e.textContent||'').trim().includes(${JSON.stringify(needle)})); if (!el) return false; el.click(); return true; })()`,
		false,
	);
}
async function chooseLocal(c: Cdp) {
	await waitFor(c, `document.querySelector('[data-kind=where-it-runs]')`);
	await c.eval(
		`document.querySelector('[data-kind=where-it-runs] button').click()`,
		false,
	);
	await waitFor(
		c,
		`[...document.querySelectorAll('[role=option]')].some(e=>e.textContent.includes('This computer'))`,
	);
	await clickText(c, "[role=option]", "This computer");
	await waitFor(c, `document.querySelector('#session-harness-select')`);
	await c.eval(
		`document.querySelector('#session-harness-select').click()`,
		false,
	);
	await waitFor(
		c,
		`document.querySelector('[data-local-source] [data-model-option]')`,
	);
	await c.eval(
		`document.querySelector('[data-local-source] [data-model-option]').click()`,
		false,
	);
	await waitFor(c, `document.querySelector('[data-kind=local-folder]')`);
	await press(c, { key: "Escape", code: "Escape", vk: 27 });
}
async function shot(c: Cdp, name: string) {
	const { data } = await c.send<{ data: string }>("Page.captureScreenshot", {
		format: "png",
	});
	writeFileSync(join(shots, `${name}.png`), Buffer.from(data, "base64"));
}
/** The terminal's text as drawn (xterm's DOM rows, wrapped lines joined). */
const SCREEN = `(() => { const rows = document.querySelector('.terminal-inspector .xterm-rows'); return rows ? [...rows.children].map(r => r.textContent).join('') : ''; })()`;
const TERMINAL_TAB = `[...document.querySelectorAll('.inspector-side-tab')].find(t => t.textContent.trim() === 'Terminal')`;

async function attach(p: number) {
	const target = await pageTarget(p, 90_000);
	const c = await Cdp.connect(target.webSocketDebuggerUrl);
	await c.send("Network.enable");
	return c;
}
const launched: Launched[] = [];
const start = () => {
	const app = launch({
		profile,
		origin: stack.origin,
		port,
		home,
		modelUrl: stack.modelUrl,
		extraEnv: {
			YTIMESY_LOCAL_FIRST: "*",
			YTIMESY_DEV_AUTO_RECOVERY_FILE: join(work, "recovery.txt"),
			YTIMESY_DEV_AUTO_CONFIRM: "1",
			YTIMESY_DEV_HIDE_WINDOW: "1",
			// A development variable the shell must never see.
			YTIMESY_PROOF_LEAK: "should-not-reach-the-shell",
		},
	});
	launched.push(app);
	return app;
};
/** Shell processes the app has now (the terminal's children). */
const shellsOf = (pid: number) =>
	tree(pid).filter(
		(p) =>
			p.pid !== pid &&
			/\b(zsh|bash|fish|sh)\b/.test(p.command.split(" ")[0] ?? ""),
	);
const grepTree = (dir: string, needle: string) => {
	const hits: string[] = [];
	const walk = (d: string) => {
		for (const name of readdirSync(d)) {
			const p = join(d, name);
			let s: ReturnType<typeof statSync>;
			try {
				s = statSync(p);
			} catch {
				continue;
			}
			if (s.isDirectory()) walk(p);
			else if (s.size < 50_000_000) {
				try {
					if (readFileSync(p).includes(needle)) hits.push(p);
				} catch {
					// unreadable
				}
			}
		}
	};
	walk(dir);
	return hits;
};

try {
	{
		const app = start();
		const c = await attach(port);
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
			`window.ytimesyDesktop.local.setModelKey('anthropic','sk-ant-proof-key')`,
		);
		await delay(1500);
		await app.quit();
		const file = join(profile, "local-chats.json");
		const saved = JSON.parse(readFileSync(file, "utf8"));
		saved.folders = [repo];
		writeFileSync(file, JSON.stringify(saved), { mode: 0o600 });
	}

	const app = start();
	const c = await attach(port);
	await waitFor(c, COMPOSER, 60_000);
	await delay(2500);

	// 1. A chat on this computer.
	await press(c, { key: "O", code: "KeyO", vk: 79, modifiers: 12 });
	await waitFor(c, `document.querySelector('[data-kind=where-it-runs]')`);
	await chooseLocal(c);
	await c.eval(`${COMPOSER}.focus()`, false);
	await c.send("Input.insertText", { text: "proof hello" });
	for (let i = 0; i < 3; i++) {
		await delay(400);
		await enter(c);
		if (
			await waitFor(
				c,
				`!document.querySelector('textarea[placeholder^="What would you like"]')`,
				6000,
			)
		)
			break;
	}
	results.answerShown = await waitFor(
		c,
		`document.body.innerText.includes(${JSON.stringify(ANSWER)})`,
		60_000,
	);
	const url = await c.eval<string>("location.href", false);
	const chatId = url.split("/thread/")[1]?.split(/[?#]/)[0] ?? "";
	results.chatId = chatId;
	const expected = chatWorktreePlace(realRepo, chatId).directory;
	results.expectedWorktree = expected;
	await delay(1500);

	// 2. The bridge, as the app's own page gets it.
	results.bridgeTerminalKeys = await c.eval<string[]>(
		`Object.keys(window.ytimesyDesktop.terminal || {})`,
		false,
	);
	results.htmlMarkedDesktop = await c.eval<boolean>(
		`document.documentElement.hasAttribute('data-desktop')`,
		false,
	);

	// A hidden window draws no frames, and xterm draws on frames: a small page
	// capture every 250 ms makes it paint (CDP page capture, not the screen).
	setInterval(() => {
		c.send("Page.captureScreenshot", { format: "jpeg", quality: 10 }).catch(
			() => undefined,
		);
	}, 250).unref();
	// 3. Open the Terminal tab (Ctrl+`).
	await press(c, { key: "`", code: "Backquote", vk: 192, modifiers: 2 });
	results.terminalTabInStrip = await waitFor(c, TERMINAL_TAB, 15_000);
	results.terminalTabShown = await c.eval<boolean>(
		`(() => { const t = ${TERMINAL_TAB}; return Boolean(t) && getComputedStyle(t).display !== 'none'; })()`,
		false,
	);
	results.terminalTabIconIsSvg = await c.eval<boolean>(
		`Boolean((${TERMINAL_TAB})?.querySelector('button svg'))`,
		false,
	);
	results.tabLabels = await c.eval<string[]>(
		`[...document.querySelectorAll('.inspector-tabs .inspector-side-tab, .inspector-tabs > button')].map(e => e.textContent.trim())`,
		false,
	);
	const startedWaiting = Date.now();
	results.computerBodyShown = await waitFor(
		c,
		`!document.body.innerText.includes('Connect an agent before opening the terminal')`,
		60_000,
	);
	results.secondsUntilComputerBody = (Date.now() - startedWaiting) / 1000;
	results.xtermMounted = await waitFor(
		c,
		`document.querySelector('.terminal-inspector .xterm')`,
		30_000,
	);
	await delay(1500);
	console.log("shot1");
	await shot(c, "1-terminal-opened");

	// 4. Type pwd with real key events; the worktree path is the answer.
	await c.eval(
		`document.querySelector('.terminal-inspector .xterm-helper-textarea')?.focus()`,
		false,
	);
	console.log("typing pwd");
	await typeLine(c, "pwd");
	console.log("typed pwd");
	results.pwdShowsWorktree = await waitFor(
		c,
		`${SCREEN}.includes(${JSON.stringify(expected)})`,
		20_000,
	);
	results.screenAfterPwd = await c.eval<string>(SCREEN, false);
	await typeLine(c, "echo PROOF-$((40+2))");
	results.echoShown = await waitFor(
		c,
		`${SCREEN}.includes('PROOF-42')`,
		15_000,
	);
	await typeLine(c, "echo LEAK-[$YTIMESY_PROOF_LEAK]");
	await delay(600);
	results.appVariablesNotInShell = await c.eval<boolean>(
		`${SCREEN}.includes('LEAK-[]')`,
		false,
	);
	await shot(c, "2-pwd-and-echo");

	// 5. The shell lives on across a tab switch, with its output.
	const shellsBefore = shellsOf(app.pid).length;
	results.shellsWhileOpen = shellsBefore;
	await c.eval(
		`[...document.querySelectorAll('.inspector-tabs > button')].find(b => b.textContent.trim() === 'Overview').click()`,
		false,
	);
	await delay(800);
	await c.eval(
		`[...document.querySelectorAll('.inspector-side-tab > button')].find(b => b.textContent.trim() === 'Terminal').click()`,
		false,
	);
	results.outputReplayedAfterSwitch = await waitFor(
		c,
		`${SCREEN}.includes('PROOF-42')`,
		15_000,
	);
	results.sameShellAfterSwitch = shellsOf(app.pid).length === shellsBefore;
	await shot(c, "3-after-tab-switch");

	// 6. Nothing is saved: the output text is in no file of the app's profile or the project.
	results.outputInProfileFiles = grepTree(profile, "PROOF-42");
	results.outputInProjectFiles = grepTree(repo, "PROOF-42");

	// 7. First paint after a reload: the Terminal tab is in the strip at the first frame.
	await c.send("Page.enable");
	await c.send("Page.addScriptToEvaluateOnNewDocument", {
		source: `(() => { window.__tabs = []; const read = () => { const t = [...document.querySelectorAll('.inspector-tabs .inspector-side-tab, .inspector-tabs > button')].map(e => e.textContent.trim() + ':' + getComputedStyle(e).display).join('|'); if (t && window.__tabs[window.__tabs.length-1] !== t) window.__tabs.push(t); }; const tick = () => { read(); if (performance.now() < 6000) requestAnimationFrame(tick); }; requestAnimationFrame(tick); })();`,
	});
	await c.send("Page.reload");
	await waitFor(
		c,
		`document.querySelector('.terminal-inspector .xterm')`,
		40_000,
	);
	await delay(2500);
	const seen = await c.eval<string[]>(`window.__tabs`, false);
	results.tabStripStates = seen;
	const withTerminal = seen.filter((s) => s.includes("Terminal:"));
	results.terminalTabInEveryFrameOnceDrawn =
		seen.length > 0 && seen.every((s) => !s || s.includes("Terminal:"));
	results.terminalTabNeverDisplayNone = !seen.some((s) =>
		s.includes("Terminal:none"),
	);
	results.firstDrawnStrip = seen[0] ?? null;
	results.framesWithTerminal = withTerminal.length;
	await shot(c, "4-after-reload");

	// 8. The Close button on the tab ends the shell.
	const beforeClose = shellsOf(app.pid).length;
	await c.eval(
		`(${TERMINAL_TAB}).querySelector('.inspector-side-close').click()`,
		false,
	);
	await delay(1500);
	results.shellsBeforeClose = beforeClose;
	results.shellsAfterClose = shellsOf(app.pid).length;

	// 9. Reopen: a fresh shell; then quit with it open: no shell is left behind.
	await press(c, { key: "`", code: "Backquote", vk: 192, modifiers: 2 });
	await waitFor(
		c,
		`document.querySelector('.terminal-inspector .xterm')`,
		30_000,
	);
	await delay(2000);
	const pidsBeforeQuit = shellsOf(app.pid).map((p) => p.pid);
	results.shellsBeforeQuit = pidsBeforeQuit.length;
	await app.quit();
	await delay(1500);
	const alive = pidsBeforeQuit.filter((pid) => {
		try {
			process.kill(pid, 0);
			return true;
		} catch {
			return false;
		}
	});
	results.shellsLeftAfterQuit = alive.length;
} finally {
	for (const app of launched) app.kill();
	if (existsSync(join(out, "model-script.json")))
		rmSync(join(out, "model-script.json"));
}
console.log(JSON.stringify(results, null, 2));
writeFileSync(join(work, "results.json"), JSON.stringify(results, null, 2));
