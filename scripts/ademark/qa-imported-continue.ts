// Continuing an IMPORTED session in the hidden desktop app, with the owner's REAL logins (tiny prompts).
// The bug it guards: with the local-only mode off (the default), the first message of an imported
// Claude Code session on the Claude Code route was declined ('app-declined:claude-code') and nothing
// was sent. Also covers a folder under a symlinked parent (/tmp -> /private/tmp), the hang the owner
// saw after a Stop or restart ('Working on it…' for ever), and a reload on the chat's address.
//
//   node --import tsx scripts/ademark/qa-imported-continue.ts --out <dir> --route claude|codex|scripted \
//     [--port 19730] [--base tmp|work] [--preallow] [--big] [--files a.jsonl] [--turns basic|full]
//
// Needs stack.ts running in the same --out (scripts/ademark/stack.ts). ADEMARK_APP / ADEMARK_APP_DIR
// name the Electron binary and packages/desktop. Page screenshots only (CDP). The copies of the
// owner's session files live in a throwaway folder (cwd rewritten to a scratch repository) and are
// deleted at the end. Real turns: claude/codex basic = 2, full = 4 (ok, ok2, a long turn stopped, ok3).
import {
	copyFileSync,
	existsSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	rmSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { parseArgs } from "node:util";
import {
	assistantTexts,
	attach,
	clickStop,
	finish,
	makeEnv,
	makeRepo,
	openApp,
	pageText,
	pairProfile,
	paneState,
	press,
	sendText,
	shot,
	sleepProcesses,
	startApp,
	waitFor,
} from "./qa-lib";

const { values } = parseArgs({
	options: {
		out: { type: "string" },
		port: { type: "string", default: "19730" },
		route: { type: "string", default: "claude" },
		base: { type: "string", default: "work" },
		files: { type: "string" },
		big: { type: "boolean", default: false },
		preallow: { type: "boolean", default: false },
		turns: { type: "string", default: "basic" },
		name: { type: "string", default: "fic" },
	},
});
if (!values.out) throw new Error("--out <dir> is required");
const out = resolve(values.out);
const route = String(values.route);
const full = values.turns === "full" || values.turns === "stop";
const stopOnly = values.turns === "stop";
const once = values.turns === "once";
const env = makeEnv(out, String(values.name), Number(values.port));
if (route === "scripted") env.scripted = true;
const base =
	values.base === "tmp"
		? join("/tmp", `fic-sym-${process.pid}`)
		: join(env.work, "code");
const repo = join(base, "imp-app");
const fixtureHome = join(env.work, "fixture-home");
const results: Record<string, unknown> = {
	route,
	base: values.base,
	preallow: values.preallow,
};
const cleanup = () => {
	rmSync(fixtureHome, { recursive: true, force: true });
	if (values.base === "tmp") rmSync(base, { recursive: true, force: true });
};
const overall = setTimeout(() => {
	results.timedOut = true;
	cleanup();
	finish(env, results, "continue", 2);
}, 590_000);
overall.unref?.();
process.on("unhandledRejection", (error) => {
	results.crash = String(error).slice(0, 300);
	cleanup();
	finish(env, results, "continue", 1);
});

const COMPOSER_VALUE = `document.querySelector('textarea[placeholder^="What would you like"], textarea[placeholder^="Follow up"], textarea[placeholder^="Message"], textarea')?.value`;
const OK = (word: string) =>
	`[...document.querySelectorAll('[data-role=assistant]')].some(e => /^\\s*${word}[.!]?\\s*$/i.test(e.innerText.trim()))`;
const HELLO = `[...document.querySelectorAll('[data-role=assistant]')].some(e => /Hello there, friend/.test(e.innerText))`;

function pickFiles(): string[] {
	if (values.files) return String(values.files).split(",");
	const root = join(homedir(), ".claude", "projects");
	const all: { path: string; size: number }[] = [];
	for (const dir of readdirSync(root))
		for (const f of readdirSync(join(root, dir)))
			if (f.endsWith(".jsonl")) {
				const path = join(root, dir, f);
				all.push({ path, size: statSync(path).size });
			}
	all.sort((a, b) => b.size - a.size);
	if (values.big) return [all[0]?.path as string];
	const mid = all.find((f) => f.size > 5_000_000 && f.size < 40_000_000);
	return [mid?.path ?? (all[all.length - 1]?.path as string)];
}

/** The model picker: opens it and clicks the first option whose source+text matches. */
async function chooseModel(
	c: Awaited<ReturnType<typeof openApp>>,
	pattern: string,
	exclude = "",
) {
	await waitFor(c, `document.querySelector('#session-harness-select')`, 30_000);
	// The list of models arrives a few seconds after the chat opens: open, look, close and retry.
	for (let attempt = 0; attempt < 4; attempt++) {
		await c.eval(
			`document.querySelector('#session-harness-select')?.click()`,
			false,
		);
		if (
			await waitFor(
				c,
				`document.querySelector('[data-local-source] [data-model-option]')`,
				8_000,
			)
		)
			break;
		await shot(c, env.shots, `picker-empty-${attempt}`);
		await press(c, { key: "Escape", code: "Escape", vk: 27 });
		await delay(4000);
	}
	const picked = await c.eval<string>(
		`(() => { const re = new RegExp(${JSON.stringify(pattern)}, 'i'); const ex = ${JSON.stringify(exclude)} ? new RegExp(${JSON.stringify(exclude)}, 'i') : null; const all = [...document.querySelectorAll('[data-local-source] [data-model-option]')]; const src = (e) => e.closest('[data-local-source]').getAttribute('data-local-source'); window.__qaOptions = all.map(e => src(e) + ' | ' + e.textContent.trim().slice(0, 40)); const o = all.find(e => re.test(src(e) + ' ' + e.textContent) && !(ex && ex.test(src(e) + ' ' + e.textContent))); if (!o) return ''; o.click(); return src(o) + ' | ' + o.textContent.trim().slice(0, 40); })()`,
		false,
	);
	if (!picked)
		results.options = await c.eval<string[]>("window.__qaOptions", false);
	await press(c, { key: "Escape", code: "Escape", vk: 27 });
	await delay(500);
	return picked;
}

const MODEL =
	route === "claude"
		? { pattern: "claude.?code", exclude: "" }
		: route === "codex"
			? { pattern: "GPT-6\\.2 Sol", exclude: "openrouter" }
			: { pattern: ".", exclude: "claude.?code|login|plan" };

try {
	makeRepo(env, repo);
	mkdirSync(fixtureHome, { recursive: true });
	const encoded = repo.replace(/[/. ]/g, "-");
	const projectDir = join(fixtureHome, ".claude", "projects", encoded);
	mkdirSync(projectDir, { recursive: true });
	const copies: { id: string; mb: number }[] = [];
	for (const path of pickFiles()) {
		const text = readFileSync(path, "utf8");
		const cwds = new Set<string>();
		for (const m of text.slice(0, 2_000_000).matchAll(/"cwd":"([^"]+)"/g))
			cwds.add(m[1] as string);
		let rewritten = text;
		for (const cwd of cwds) rewritten = rewritten.split(cwd).join(repo);
		const id = (path.split("/").pop() ?? "").replace(".jsonl", "");
		writeFileSync(join(projectDir, `${id}.jsonl`), rewritten);
		copies.push({ id: id.slice(0, 8), mb: Math.round(text.length / 1e6) });
	}
	results.files = copies;
	env.sessionsHome = fixtureHome;
	if (route === "codex") {
		const home = join(env.work, "home");
		mkdirSync(join(home, ".codex"), { recursive: true });
		writeFileSync(
			join(home, ".gitconfig"),
			"[user]\n\tname = QA\n\temail = qa@example.com\n",
		);
		copyFileSync(
			join(homedir(), ".codex", "auth.json"),
			join(home, ".codex", "auth.json"),
		);
		env.home = home;
	}
	await pairProfile(env, values.preallow ? [repo] : []);
	let c = await openApp(env);
	if (route === "codex")
		results.useLogin = await c
			.eval(`window.ytimesyDesktop.local.useLogin('codex-cli')`)
			.then((r) => JSON.stringify(r).slice(0, 160));
	// ---- import
	const t0 = Date.now();
	await c.eval(`window.ytimesyDesktop.local.agentSessions.importStart()`);
	for (;;) {
		const st = await c.eval<{
			phase: string;
			imported: number;
			loading: number;
		}>(`window.ytimesyDesktop.local.agentSessions.importStatus()`);
		if (
			st.phase !== "running" &&
			st.imported >= copies.length &&
			st.loading === 0
		)
			break;
		if (Date.now() - t0 > 240_000) throw new Error("import too slow");
		await delay(800);
	}
	results.importSeconds = Math.round((Date.now() - t0) / 1000);
	const list = await c.eval<{ id: string; title: string }[]>(
		`window.ytimesyDesktop.chats.list().then(r => r.chats.map(x => ({ id: x.id, title: String(x.title || '').slice(0, 60) })))`,
	);
	const chat = list[0];
	if (!chat) throw new Error("nothing imported");
	results.chat = chat.id.slice(0, 8);
	const chatCount = () =>
		c.eval<number>(
			`window.ytimesyDesktop.chats.list().then((r) => r.chats.length)`,
		);
	results.chatsBefore = await chatCount();
	const projectNames = `window.ytimesyDesktop.chats.projects().then((r) => r.projects.map((p) => p.name + " " + p.folder))`;
	results.projectsBefore = await c.eval<unknown>(projectNames);
	const open = async () => {
		// The sidebar learns of the imported chat a moment after the import: wait for its row.
		results.rowShown = await waitFor(
			c,
			`document.querySelector('li.sidebar-chat-row[data-chat-id="${chat.id}"]')`,
			60_000,
		);
		await c.eval(
			`(() => { const li = document.querySelector('li.sidebar-chat-row[data-chat-id="${chat.id}"]'); li?.scrollIntoView(); li?.querySelector('button.sidebar-chat')?.click(); })()`,
			false,
		);
		// Opened: the thread's own address and a title that is not the Super agent's.
		return waitFor(
			c,
			`location.pathname.includes('/thread/') && !/Super agent/.test(document.querySelector('.session-title-copy')?.textContent || '')`,
			60_000,
		);
	};
	results.opened = await open();
	await delay(2500);
	await shot(c, env.shots, "1-opened");
	results.model = await chooseModel(c, MODEL.pattern, MODEL.exclude);
	if (!results.model) throw new Error("model not offered");

	// ---- first message on the chosen route: must land in THIS chat
	const consoleLines: string[] = [];
	await c.send("Runtime.enable");
	c.on(
		"Runtime.consoleAPICalled",
		(p: { args?: { value?: unknown; description?: string }[] }) => {
			const line = (p.args ?? [])
				.map((a) => String(a.value ?? a.description ?? ""))
				.join(" ")
				.slice(0, 240);
			if (
				/declined|could not|local-send|refused|did not pick|error/i.test(line)
			)
				consoleLines.push(line);
		},
	);
	results.console = consoleLines;
	const ask = async (text: string, word: string, ms = 150_000) => {
		const t = Date.now();
		const sent = await sendText(c, text, true);
		// A send the app or the page refused puts the text back in the composer: say so at once.
		await delay(6000);
		const kept = await c.eval<boolean>(
			`((${COMPOSER_VALUE}) ?? '') === ${JSON.stringify(text)}`,
			false,
		);
		const toasts = await c.eval<string[]>(
			`[...document.querySelectorAll('[data-sonner-toast]')].map(e => e.textContent.trim().slice(0, 160))`,
			false,
		);
		if (kept) {
			await shot(
				c,
				env.shots,
				`refused-${text.slice(0, 12).replace(/\W+/g, "_")}`,
			);
			return {
				sent,
				answered: false,
				ms: Date.now() - t,
				textKept: true,
				toasts,
			};
		}
		const answered =
			route === "scripted"
				? await waitFor(c, HELLO, ms)
				: await waitFor(c, OK(word), ms);
		return { sent, answered, ms: Date.now() - t };
	};
	if (route === "scripted") {
		results.first = await ask("continue this one please", "ok");
	} else results.first = await ask("Reply with exactly: ok", "ok");
	await delay(1500);
	results.firstText = (await pageText(c)).includes("could not be continued");
	results.afterFirst = await paneState(c);
	results.chatsAfterFirst = await chatCount();
	results.listAfterFirst = await c.eval<string[]>(
		`window.ytimesyDesktop.chats.list().then((r) => r.chats.map((x) => (x.id === ${JSON.stringify(chat.id)} ? 'THE IMPORTED CHAT' : String(x.title || x.role || 'untitled').slice(0, 40) + ' [' + (x.role || 'chat') + ']')))`,
	);
	results.projectsAfter = await c.eval<unknown>(projectNames);
	results.sameChat =
		results.chatsAfterFirst === results.chatsBefore &&
		(results.afterFirst as { path: string }).path.length > 0;
	await shot(c, env.shots, "2-first");

	// ---- second message, same chat
	results.second =
		stopOnly || once
			? { sent: true, answered: true, ms: 0, skipped: true }
			: route === "scripted"
				? await ask("and another", "ok2")
				: await ask("Reply with exactly: ok2", "ok2");
	results.chatsAfterSecond = await chatCount();
	await shot(c, env.shots, "3-second");

	// ---- a reload on the chat's address reopens it
	const address = await c.eval<string>("location.pathname", false);
	await c.send("Page.reload", {});
	await delay(1500);
	await waitFor(c, `document.querySelector('textarea')`, 60_000);
	await delay(4000);
	results.reload = {
		sameAddress: (await c.eval<string>("location.pathname", false)) === address,
		pane: await paneState(c),
		newChatComposer: await c.eval<boolean>(
			`Boolean(document.querySelector('textarea[placeholder^="What would you like"]'))`,
			false,
		),
	};
	await shot(c, env.shots, "4-reloaded");

	if (full && route !== "scripted") {
		// ---- a long turn, Stop, restart, send again
		const t = Date.now();
		await sendText(
			c,
			"Run this exact shell command in the foreground and wait for it: ping -c 65 127.0.0.1",
			true,
		);
		const started = await (async () => {
			for (let i = 0; i < 90; i++) {
				if (sleepProcesses("ping -c 65 127.0.0.1") > 0) return true;
				await delay(1000);
			}
			return false;
		})();
		results.long = { sleepStarted: started, ms: Date.now() - t };
		await delay(1500);
		results.stopClicked = await clickStop(c);
		await delay(3000);
		results.afterStop = {
			pane: await paneState(c),
			sleeps: sleepProcesses("ping -c 65 127.0.0.1"),
		};
		await shot(c, env.shots, "5-stopped");
		// restart the app on the same profile
		await env.launched[env.launched.length - 1]?.quit();
		await delay(1500);
		startApp(env);
		c = await attach(env);
		await waitFor(c, `document.querySelector('textarea')`, 60_000);
		await delay(2500);
		await c.send("Page.navigate", { url: `${env.stack.origin}${address}` });
		await waitFor(c, `document.querySelector('.session-title-copy')`, 60_000);
		await delay(4000);
		results.afterRestart = await paneState(c);
		results.model2 = await chooseModel(c, MODEL.pattern, MODEL.exclude);
		const next = await ask("Reply with exactly: ok3", "ok3");
		results.third = next;
		await delay(2000);
		const text = await pageText(c);
		results.hangLines = ["Starting…", "Working on it…"].filter((s) =>
			text.includes(s),
		);
		results.assistants = (await assistantTexts(c)).slice(-4);
		results.chatsFinal = await c.eval<number>(
			`window.ytimesyDesktop.chats.list().then((r) => r.chats.length)`,
		);
		await shot(c, env.shots, "6-after-restart");
	}
	results.pass = Boolean(
		(results.first as { answered: boolean }).answered &&
			(results.second as { answered: boolean }).answered &&
			!results.firstText,
	);
	void existsSync;
	cleanup();
	finish(env, results, "continue", 0);
} catch (error) {
	results.error = String(error).slice(0, 600);
	cleanup();
	finish(env, results, "continue", 1);
}
