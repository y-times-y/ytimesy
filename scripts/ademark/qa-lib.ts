// Shared pieces of the QA matrix scripts (qa-claude-*.ts): a paired hidden profile, page helpers
// over CDP (page screenshots only), and the throwaway database. Real HOME so the `claude` CLI finds
// its login; the app's own secrets use the mock keychain (lib.ts launch()).
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import pg from "pg";
import { Cdp, type Launched, launch, pageTarget } from "./lib";

export type Stack = {
	origin: string;
	cookie: string;
	databaseUrl: string;
	modelUrl: string;
	threads: string[];
};
export const COMPOSER = `document.querySelector('textarea[placeholder^="What would you like"], textarea[placeholder^="Follow up"], textarea[placeholder^="Message"], textarea')`;

export const readStack = (out: string) =>
	JSON.parse(readFileSync(join(out, "stack.json"), "utf8")) as Stack;

export async function waitFor(c: Cdp, expression: string, timeoutMs = 30_000) {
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
export async function shot(c: Cdp, dir: string, name: string) {
	try {
		const { data } = await Promise.race([
			c.send<{ data: string }>("Page.captureScreenshot", { format: "png" }),
			delay(8000).then(() => {
				throw new Error("screenshot timed out");
			}),
		]);
		writeFileSync(join(dir, `${name}.png`), Buffer.from(data, "base64"));
	} catch (error) {
		console.error(`[qa] shot ${name} skipped: ${String(error).slice(0, 80)}`);
	}
}
export async function sendText(c: Cdp, message: string, quick = false) {
	for (let attempt = 0; attempt < 8; attempt++) {
		try {
			await waitFor(c, COMPOSER, 15_000);
			await c.eval(`${COMPOSER}?.focus()`, false);
			if ((await c.eval<string>(`${COMPOSER}?.value`, false)) !== message) {
				await c.eval(`${COMPOSER}?.select()`, false);
				await c.send("Input.insertText", { text: message });
				if (!quick) await delay(300);
				if ((await c.eval<string>(`${COMPOSER}?.value`, false)) !== message)
					continue;
			}
			await c.eval(`${COMPOSER}?.focus()`, false);
			await press(c, { key: "Enter", code: "Enter", vk: 13 });
			if (await waitFor(c, `(${COMPOSER}?.value ?? "") === ""`, 3000))
				return true;
		} catch {
			await delay(500);
		}
	}
	return false;
}
export const lastAssistant = (c: Cdp) =>
	c.eval<string>(
		`(() => { const a = [...document.querySelectorAll('[data-role=assistant]')]; return a.length ? a[a.length-1].innerText : ''; })()`,
		false,
	);
export const assistantTexts = (c: Cdp) =>
	c.eval<string[]>(
		`[...document.querySelectorAll('[data-role=assistant]')].map(e => e.innerText.trim().slice(0, 80))`,
		false,
	);
export const stopButton = (c: Cdp) =>
	c.eval<boolean>(
		`Boolean(document.querySelector('button[aria-label="Stop"]'))`,
		false,
	);
export const clickStop = (c: Cdp) =>
	c.eval<boolean>(
		`(() => { const b = document.querySelector('button[aria-label="Stop"]'); if (!b) return false; b.click(); return true; })()`,
		false,
	);
export const pageText = (c: Cdp) =>
	c.eval<string>(`document.body.innerText.slice(0, 6000)`, false);
/** The pane's state in one line: address, title, model chip, whether a transcript and a Stop button show. */
export const paneState = (c: Cdp) =>
	c.eval<Record<string, unknown>>(
		`(() => ({ path: location.pathname, title: (document.querySelector('.session-title-copy')?.textContent || '').slice(0, 40), model: (document.querySelector('.harness-select, #session-harness-select')?.textContent || '').trim().slice(0, 50), assistants: document.querySelectorAll('[data-role=assistant]').length, users: document.querySelectorAll('[data-role=user]').length, stop: Boolean(document.querySelector('button[aria-label="Stop"]')), stopped: /Stopped/.test(document.body.innerText), layout: document.querySelector('.welcome-panel')?.getAttribute('data-layout') || null, composer: Boolean(${COMPOSER}) }))()`,
		false,
	);

export async function chooseClaudeCode(
	c: Cdp,
	results: Record<string, unknown>,
) {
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
	const picked = await c.eval<string>(
		`(() => { const o = [...document.querySelectorAll('[data-local-source] [data-model-option]')].find(e => /claude/i.test(e.closest('[data-local-source]').getAttribute('data-local-source') + ' ' + e.textContent)); if (!o) return ''; o.click(); return o.textContent.trim().slice(0, 60); })()`,
		false,
	);
	results.modelPicked = picked;
	await waitFor(c, `document.querySelector('[data-kind=local-folder]')`);
	await press(c, { key: "Escape", code: "Escape", vk: 27 });
	return Boolean(picked);
}
/** Picks a local API/scripted model (anything not Claude Code) in the model picker. */
export async function chooseScripted(c: Cdp) {
	await waitFor(c, `document.querySelector('#session-harness-select')`);
	await c.eval(
		`document.querySelector('#session-harness-select').click()`,
		false,
	);
	await waitFor(
		c,
		`document.querySelector('[data-local-source] [data-model-option]')`,
	);
	// The scripted model rides the saved 'anthropic' API key (pairProfile with env.scripted); the
	// Claude Code route is the source whose attribute names Claude Code / the plan login.
	const picked = await c.eval<string>(
		`(() => { const all = [...document.querySelectorAll('[data-local-source] [data-model-option]')]; const src = (e) => e.closest('[data-local-source]').getAttribute('data-local-source'); const o = all.find(e => !/claude.?code|login|plan/i.test(src(e) + ' ' + e.textContent)); window.__qaSources = all.map(e => src(e) + ' | ' + e.textContent.trim().slice(0, 40)); if (!o) return ''; o.click(); return src(o) + ' | ' + o.textContent.trim().slice(0, 40); })()`,
		false,
	);
	await press(c, { key: "Escape", code: "Escape", vk: 27 });
	return picked;
}

export type Env = {
	out: string;
	port: number;
	stack: Stack;
	profile: string;
	work: string;
	shots: string;
	gitConfig: string;
	launched: Launched[];
	sessionsHome: string;
	extra: Record<string, string>;
	/** The stack's scripted model is offered beside Claude Code (YTIMESY_LOCAL_MODEL_BASE_URL). */
	scripted?: boolean;
	/** The app's HOME (default: the real one, where the `claude` login is); a run on the Codex plan uses a copy of its login. */
	home?: string;
};
export function makeEnv(
	out: string,
	name: string,
	port: number,
	extra: Record<string, string> = {},
): Env {
	const work = join(out, name);
	rmSync(work, { recursive: true, force: true });
	const shots = join(work, "shots");
	const sessionsHome = join(work, "no-sessions");
	for (const dir of [shots, sessionsHome]) mkdirSync(dir, { recursive: true });
	const gitConfig = join(work, "gitconfig");
	writeFileSync(gitConfig, "");
	return {
		out,
		port,
		stack: readStack(out),
		profile: join(work, "profile"),
		work,
		shots,
		gitConfig,
		launched: [],
		sessionsHome,
		extra,
	};
}
export const gitIn = (env: Env, cwd: string, ...args: string[]) =>
	execFileSync("git", args, {
		cwd,
		encoding: "utf8",
		env: {
			...process.env,
			GIT_CONFIG_GLOBAL: env.gitConfig,
			GIT_AUTHOR_NAME: "QA",
			GIT_AUTHOR_EMAIL: "qa@example.com",
			GIT_COMMITTER_NAME: "QA",
			GIT_COMMITTER_EMAIL: "qa@example.com",
		},
	}).trim();
export function makeRepo(env: Env, dir: string) {
	mkdirSync(dir, { recursive: true });
	gitIn(env, dir, "init", "--quiet", "-b", "main");
	writeFileSync(join(dir, "README.md"), "# qa app\n");
	gitIn(env, dir, "add", ".");
	gitIn(env, dir, "commit", "--quiet", "-m", "first");
}

export const startApp = (env: Env, extra: Record<string, string> = {}) => {
	const app = launch({
		profile: env.profile,
		origin: env.stack.origin,
		port: env.port,
		home: env.home ?? homedir(),
		...(env.scripted ? { modelUrl: env.stack.modelUrl } : {}),
		extraEnv: {
			YTIMESY_LOCAL_FIRST: "*",
			YTIMESY_AGENT_SESSIONS_HOME: env.sessionsHome,
			GIT_CONFIG_GLOBAL: env.gitConfig,
			YTIMESY_DEV_AUTO_RECOVERY_FILE: join(env.work, "recovery.txt"),
			YTIMESY_DEV_AUTO_CONFIRM: "1",
			YTIMESY_DEV_HIDE_WINDOW: "1",
			...env.extra,
			...extra,
		},
	});
	env.launched.push(app);
	return app;
};
export async function attach(env: Env) {
	const target = await pageTarget(env.port, 90_000, (u) =>
		u.startsWith(env.stack.origin),
	);
	const c = await Cdp.connect(target.webSocketDebuggerUrl);
	await c.send("Network.enable");
	return c;
}
/** Pairs a fresh profile with the stack and saves the allowed folders; returns nothing (the app is closed again). */
export async function pairProfile(env: Env, folders: string[]) {
	const app = startApp(env);
	const c = await attach(env);
	await c.send("Network.setCookie", {
		name: "better-auth.session_token",
		value: env.stack.cookie,
		url: env.stack.origin,
		httpOnly: true,
		expires: Math.floor(Date.now() / 1000) + 86400,
	});
	await c.send("Page.navigate", { url: env.stack.origin });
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
	if (env.scripted)
		await c.eval(
			`window.ytimesyDesktop.local.setModelKey('anthropic','sk-ant-qa-scripted-key')`,
			false,
		);
	await delay(1500);
	await app.quit();
	const file = join(env.profile, "local-chats.json");
	const saved = JSON.parse(readFileSync(file, "utf8"));
	saved.folders = folders;
	writeFileSync(file, JSON.stringify(saved), { mode: 0o600 });
}
/** Starts the paired app and waits until the page and the chat store are ready. */
export async function openApp(env: Env, extra: Record<string, string> = {}) {
	startApp(env, extra);
	const c = await attach(env);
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
	return c;
}
export async function newChatKey(c: Cdp) {
	await press(c, { key: "O", code: "KeyO", vk: 79, modifiers: 12 });
}
export async function db<T = Record<string, unknown>>(
	env: Env,
	sql: string,
	values: unknown[] = [],
) {
	const client = new pg.Client({ connectionString: env.stack.databaseUrl });
	await client.connect();
	try {
		return (await client.query(sql, values)).rows as T[];
	} finally {
		await client.end();
	}
}
export const storeChatCount = (c: Cdp) =>
	c
		.eval<number>(
			"window.ytimesyDesktop.chats.list().then((l) => l.chats.length)",
		)
		.catch(() => -1);
export const sleepProcesses = (needle: string) => {
	try {
		return execFileSync("pgrep", ["-f", needle], { encoding: "utf8" })
			.split("\n")
			.filter(Boolean).length;
	} catch {
		return 0;
	}
};
export function finish(
	env: Env,
	results: Record<string, unknown>,
	name: string,
	code = 0,
) {
	writeFileSync(
		join(env.shots, `${name}-report.json`),
		JSON.stringify(results, null, 2),
	);
	console.log(JSON.stringify(results, null, 1));
	for (const app of env.launched) app.kill();
	process.exit(code);
}
