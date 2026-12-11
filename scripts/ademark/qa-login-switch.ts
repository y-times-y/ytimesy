// The login-missing bug (docs/diagnostics.md, packages/desktop/src/local/store.ts): tiny real turns in the
// hidden dev app on a throwaway profile. The app runs with the real HOME (its Claude Code login is found
// there); the Codex login is a COPY (<codexhome>/.codex/auth.json) put into the profile's own store, so the
// real ~/.codex login is never read or refreshed by the app. auto-logins.json is written so nothing is
// adopted from the real HOME.
//
//   ADEMARK_APP=<electron> ADEMARK_APP_DIR=<desktop dir> node --import tsx scripts/ademark/qa-login-switch.ts \
//     --out <dir> --codexhome <dir> --fixture codex|claude --seq codex,claude,codex [--seed ok|corrupt|none] [--relaunch]
// Needs stack.ts running in the same --out. Page screenshots only (CDP). Real turns: one per --seq entry.
import {
	copyFileSync,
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
	attach,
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
	startApp,
	waitFor,
} from "./qa-lib";

const { values } = parseArgs({
	options: {
		out: { type: "string" },
		port: { type: "string", default: "19760" },
		name: { type: "string", default: "ls" },
		codexhome: { type: "string" },
		fixture: { type: "string", default: "codex" },
		seq: { type: "string", default: "codex" },
		seed: { type: "string", default: "ok" },
		relaunch: { type: "boolean", default: false },
		wait: { type: "string", default: "120000" },
	},
});
if (!values.out || !values.codexhome) throw new Error("--out and --codexhome");
const out = resolve(values.out);
const env = makeEnv(out, String(values.name), Number(values.port));
const repo = join(env.work, "code", "imp-app");
const fixtureHome = join(env.work, "fixture-home");
const results: Record<string, unknown> = { seed: values.seed, seq: values.seq };
const overall = setTimeout(() => {
	results.timedOut = true;
	finish(env, results, "switch", 2);
}, 900_000);
overall.unref?.();
process.on("unhandledRejection", (e) => {
	results.crash = String(e).slice(0, 300);
	finish(env, results, "switch", 1);
});
const WAIT = Number(values.wait);

const PATTERN: Record<string, { pattern: string; exclude: string }> = {
	codex: { pattern: "GPT-6\\.2.Sol", exclude: "openrouter" },
	claude: { pattern: "claude.?code", exclude: "" },
};

async function chooseModel(
	c: Awaited<ReturnType<typeof openApp>>,
	which: string,
) {
	const { pattern, exclude } = PATTERN[which] as {
		pattern: string;
		exclude: string;
	};
	await waitFor(c, `document.querySelector('#session-harness-select')`, 30_000);
	const found = `(() => { const re = new RegExp(${JSON.stringify(pattern)}, 'i'); return [...document.querySelectorAll('[data-local-source] [data-model-option]')].some(e => re.test(e.closest('[data-local-source]').getAttribute('data-local-source') + ' ' + e.textContent)); })()`;
	for (let attempt = 0; attempt < 6; attempt++) {
		await c.eval(
			`document.querySelector('#session-harness-select')?.click()`,
			false,
		);
		await delay(800);
		await c.eval(
			`(() => { const re = ${which === "codex" ? "/chatgpt|codex/i" : "/claude/i"}; const b = [...document.querySelectorAll('nav button[aria-label]')].find(e => re.test(e.getAttribute('aria-label') || '')); if (b && b.getAttribute('aria-pressed') !== 'true') b.click(); })()`,
			false,
		);
		window_rail: {
			const rails = await c.eval<string[]>(
				`[...document.querySelectorAll('nav button[aria-label]')].map(e => e.getAttribute('aria-label') + ':' + e.getAttribute('aria-pressed'))`,
				false,
			);
			(globalThis as Record<string, unknown>).__rails = rails;
			break window_rail;
		}
		if (await waitFor(c, found, 8_000)) break;
		await press(c, { key: "Escape", code: "Escape", vk: 27 });
		await delay(5000);
	}
	const picked = await c.eval<string>(
		`(() => { const re = new RegExp(${JSON.stringify(pattern)}, 'i'); const ex = ${JSON.stringify(exclude)} ? new RegExp(${JSON.stringify(exclude)}, 'i') : null; const all = [...document.querySelectorAll('[data-local-source] [data-model-option]')]; const src = (e) => e.closest('[data-local-source]').getAttribute('data-local-source'); window.__qaOptions = all.map(e => src(e) + ' | ' + e.textContent.trim().slice(0, 40)); const o = all.find(e => re.test(src(e) + ' ' + e.textContent) && !(ex && ex.test(src(e) + ' ' + e.textContent))); if (!o) return ''; o.click(); return src(o) + ' | ' + o.textContent.trim().slice(0, 40); })()`,
		false,
	);
	const options = [
		...((await c.eval<string[]>("window.__qaOptions", false)) ?? []),
		...(((globalThis as Record<string, unknown>).__rails as string[]) ?? []),
	];
	await press(c, { key: "Escape", code: "Escape", vk: 27 });
	await delay(500);
	return { picked, options };
}

function seedProfile() {
	const file = join(env.profile, "local-chats.json");
	const saved = JSON.parse(readFileSync(file, "utf8"));
	saved.folders = [repo];
	saved.planModels = JSON.parse(
		readFileSync(join(String(values.codexhome), "planmodels.json"), "utf8"),
	);
	if (values.seed === "ok") {
		const login = JSON.parse(
			readFileSync(
				join(String(values.codexhome), ".codex", "auth.json"),
				"utf8",
			),
		);
		saved.keys = {
			...saved.keys,
			codex: `p:${Buffer.from(JSON.stringify(login)).toString("base64")}`,
		};
	} else if (values.seed === "corrupt") {
		// Sealed by a keychain item this app cannot open: the shape of a changed keychain.
		saved.keys = {
			...saved.keys,
			codex: "k:AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA",
		};
	}
	writeFileSync(file, JSON.stringify(saved), { mode: 0o600 });
	writeFileSync(
		join(env.profile, "auto-logins.json"),
		JSON.stringify({ "codex-cli": true, "grok-cli": true }),
	);
}

async function turn(
	c: Awaited<ReturnType<typeof openApp>>,
	which: string,
	n: number,
) {
	const word = `ok${n}`;
	if (!(globalThis as Record<string, unknown>).__consoleOn) {
		(globalThis as Record<string, unknown>).__consoleOn = true;
		const lines: string[] = [];
		(globalThis as Record<string, unknown>).__lines = lines;
		await c.send("Runtime.enable");
		c.on(
			"Runtime.consoleAPICalled",
			(p: { args?: { value?: unknown; description?: string }[] }) => {
				const line = (p.args ?? [])
					.map((a) => String(a.value ?? a.description ?? ""))
					.join(" ")
					.slice(0, 240);
				if (
					/declin|could not|local-send|refus|did not pick|error|fail/i.test(
						line,
					)
				)
					lines.push(line);
			},
		);
	}
	const model = await chooseModel(c, which);
	const before = await paneState(c);
	const t = Date.now();
	const sent = model.picked
		? await sendText(c, `Reply with exactly: ${word}`, true)
		: false;
	// Toasts live a few seconds: collect them while waiting for the answer.
	const seen = new Set<string>();
	const done = `[...document.querySelectorAll('[data-role=assistant]')].some(e => /^\\s*${word}[.!]?\\s*$/i.test(e.innerText.trim()))`;
	let answered = false;
	const end = Date.now() + WAIT;
	while (sent && Date.now() < end) {
		for (const line of await c
			.eval<string[]>(
				`[...document.querySelectorAll('[data-sonner-toast]')].map(e => e.textContent.trim().slice(0, 200))`,
				false,
			)
			.catch(() => [] as string[]))
			seen.add(line);
		answered = await c
			.eval<boolean>(`Boolean(${done})`, false)
			.catch(() => false);
		if (answered) break;
		// A refused send puts the text back: no point waiting on.
		if (seen.size && Date.now() - t > 8000) break;
		await delay(400);
	}
	const toasts = [...seen];
	const entry = await c
		.eval<unknown>(
			`window.ytimesyDesktop.chats.list().then(r => r.chats.filter(x => location.pathname.includes(x.id)).map(x => ({ localOnly: x.localOnly, folder: Boolean(x.folder), projectId: Boolean(x.projectId), movedToCloud: x.movedToCloud }))[0])`,
		)
		.catch(() => null);
	const kept = await c.eval<string>(
		`(document.querySelector('textarea')?.value ?? '').slice(0, 60)`,
		false,
	);
	const failed =
		sent && !answered
			? await waitFor(
					c,
					`/not signed in|could not run|cannot run on this computer|No .* key on this computer/i.test(document.body.innerText)`,
					5000,
				)
			: false;
	await delay(1500);
	const text = await pageText(c);
	const state = await paneState(c);
	await shot(c, env.shots, `turn-${n}-${which}`);
	return {
		which,
		toasts,
		entry,
		kept,
		console: (
			(globalThis as Record<string, unknown>).__lines as string[]
		).slice(-6),
		model,
		sent,
		answered,
		ms: Date.now() - t,
		errorShown:
			failed ||
			/not signed in to your ChatGPT|cannot run on this computer/.test(text),
		errorLine: (text.match(
			/[^\n]*(not signed in|cannot run on this computer)[^\n]*/i,
		) ?? [""])[0].slice(0, 160),
		workingLine: ["Working on it", "Starting"].filter((s) => text.includes(s)),
		before: { assistants: before.assistants, users: before.users },
		after: state,
		assistants: await c.eval<string[]>(
			`[...document.querySelectorAll('[data-role=assistant]')].map(e => e.innerText.trim().slice(0, 40))`,
			false,
		),
	};
}

try {
	makeRepo(env, repo);
	mkdirSync(fixtureHome, { recursive: true });
	if (values.fixture === "fresh") {
		// nothing to import
	} else if (values.fixture === "codex") {
		const dir = join(fixtureHome, ".codex", "sessions", "2026", "12", "04");
		mkdirSync(dir, { recursive: true });
		const source = join(homedir(), ".codex", "sessions", "2026", "12", "04");
		const file = readdirSync(source)
			.filter((f) => f.startsWith("rollout-") && f.endsWith(".jsonl"))
			.sort(
				(a, b) =>
					statSync(join(source, a)).size - statSync(join(source, b)).size,
			)
			.find((f) => statSync(join(source, f)).size > 5000) as string;
		const text = readFileSync(join(source, file), "utf8");
		const cwds = new Set<string>();
		for (const m of text.matchAll(/"cwd":"([^"]+)"/g)) cwds.add(m[1] as string);
		let rewritten = text;
		for (const cwd of cwds) rewritten = rewritten.split(cwd).join(repo);
		writeFileSync(join(dir, file), rewritten);
	} else {
		const root = join(homedir(), ".claude", "projects");
		const all: { path: string; size: number }[] = [];
		for (const d of readdirSync(root))
			for (const f of readdirSync(join(root, d)))
				if (f.endsWith(".jsonl"))
					all.push({
						path: join(root, d, f),
						size: statSync(join(root, d, f)).size,
					});
		all.sort((a, b) => a.size - b.size);
		const pick = all.find((f) => f.size > 8_000) ?? all[0];
		const projectDir = join(
			fixtureHome,
			".claude",
			"projects",
			repo.replace(/[/. ]/g, "-"),
		);
		mkdirSync(projectDir, { recursive: true });
		const text = readFileSync((pick as { path: string }).path, "utf8");
		const cwds = new Set<string>();
		for (const m of text.slice(0, 2_000_000).matchAll(/"cwd":"([^"]+)"/g))
			cwds.add(m[1] as string);
		let rewritten = text;
		for (const cwd of cwds) rewritten = rewritten.split(cwd).join(repo);
		writeFileSync(
			join(projectDir, `${(pick as { path: string }).path.split("/").pop()}`),
			rewritten,
		);
	}
	env.sessionsHome = fixtureHome;
	await pairProfile(env, [repo]);
	seedProfile();
	let c = await openApp(env);
	results.status = await c.eval(
		`window.ytimesyDesktop.local.status().then(s => ({ providers: s.providers, runner: s.runner, claudeCode: s.claudeCode, auth: s.claudeCodeAuth }))`,
	);
	if (values.fixture === "fresh") {
		// A new chat on this computer (no imported session).
		await press(c, { key: "O", code: "KeyO", vk: 79, modifiers: 12 });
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
		await delay(1500);
	} else {
		await c.eval(`window.ytimesyDesktop.local.agentSessions.importStart()`);
		const t0 = Date.now();
		for (;;) {
			const st = await c.eval<{
				phase: string;
				imported: number;
				loading: number;
			}>(`window.ytimesyDesktop.local.agentSessions.importStatus()`);
			if (st.phase !== "running" && st.imported >= 1 && st.loading === 0) break;
			if (Date.now() - t0 > 120_000) throw new Error("import too slow");
			await delay(800);
		}
		const list = await c.eval<{ id: string }[]>(
			`window.ytimesyDesktop.chats.list().then(r => r.chats.map(x => ({ id: x.id })))`,
		);
		const chat = list[0];
		if (!chat) throw new Error("nothing imported");
		const open = async () => {
			await waitFor(
				c,
				`document.querySelector('li.sidebar-chat-row[data-chat-id="${chat.id}"]')`,
				60_000,
			);
			await c.eval(
				`(() => { const li = document.querySelector('li.sidebar-chat-row[data-chat-id="${chat.id}"]'); li?.scrollIntoView(); li?.querySelector('button.sidebar-chat')?.click(); })()`,
				false,
			);
			return waitFor(
				c,
				`location.pathname.includes('/thread/') && !/Super agent/.test(document.querySelector('.session-title-copy')?.textContent || '')`,
				60_000,
			);
		};
		results.opened = await open();
		await delay(2500);
	}
	const seq = String(values.seq).split(",");
	const turns: unknown[] = [];
	let n = 1;
	for (const which of seq) {
		turns.push(await turn(c, which, n++));
		await delay(1000);
	}
	results.turns = turns;
	if (values.relaunch) {
		const address = await c.eval<string>("location.pathname", false);
		await env.launched[env.launched.length - 1]?.quit();
		await delay(1500);
		startApp(env);
		c = await attach(env);
		await waitFor(c, `document.querySelector('textarea')`, 60_000);
		await delay(2500);
		await c.send("Page.navigate", { url: `${env.stack.origin}${address}` });
		await waitFor(c, `document.querySelector('.session-title-copy')`, 60_000);
		await delay(4000);
		results.afterRelaunchStatus = await c.eval(
			`window.ytimesyDesktop.local.status().then(s => ({ providers: s.providers, runner: s.runner }))`,
		);
		results.relaunchTurn = await turn(c, seq[0] as string, n++);
	}
	try {
		const log = JSON.parse(
			readFileSync(join(env.profile, "diagnostics-log.json"), "utf8"),
		);
		const events = Array.isArray(log) ? log : (log.events ?? []);
		results.diagnostics = events
			.slice(-6)
			.map(
				(e: { type: string; errorClass?: string }) =>
					`${e.type} ${e.errorClass ?? ""}`,
			);
	} catch {
		results.diagnostics = "no log";
	}
	finish(env, results, "switch", 0);
} catch (error) {
	results.error = String(error).slice(0, 600);
	finish(env, results, "switch", 1);
}
void copyFileSync;
void rmSync;
