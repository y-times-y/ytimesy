// The real desktop app keeping coding sessions up to date by itself, on SYNTHETIC sessions (hidden window,
// throwaway profile and database, a fixture HOME; never your real sessions):
//
//   ADEMARK_APP=<electron> ADEMARK_APP_DIR=packages/desktop \
//   node --import tsx scripts/ademark/session-sync-proof.ts --out <dir> [--sessions 100] [--port 49010]
//
// Needs stack.ts and `measure.ts --tests setup` in the same --out. Phases:
//   1  the first import is clicked: auto-sync turns on by itself
//   2  a no-change check is timed (IPC round trip of a focus nudge, files compared, list not read)
//   3  one chat is continued inside the app; then, while the app runs and nothing is clicked:
//      a NEW session file appears, a grown one is refreshed in place, the continued one's original grows and is untouched
//   4  typing lag while a pass brings in 30 more sessions
//   5  the app quits and starts again: the state survived; a session whose key is a tombstone never comes back,
//      another new one does; a no-change start check is cheap
// Page screenshots only (CDP Page.captureScreenshot); never the screen.
import { execFileSync } from "node:child_process";
import {
	appendFileSync,
	mkdirSync,
	readFileSync,
	writeFileSync,
} from "node:fs";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { parseArgs } from "node:util";
import { opaqueSessionId } from "../../packages/desktop/src/local/agent-sessions";
import { createAgentFixtureHome } from "../../src/local-sessions/test-fixture-home";
import {
	claudeFile,
	setMtime,
	writeJsonl,
} from "../../src/local-sessions/test-fixtures";
import { Cdp, copyProfile, cpuSeconds, launch, pageTarget } from "./lib";

const { values } = parseArgs({
	options: {
		out: { type: "string" },
		sessions: { type: "string", default: "100" },
		port: { type: "string", default: "49010" },
	},
});
if (!values.out) throw new Error("--out <dir> is required");
const out = resolve(values.out);
const stack = JSON.parse(readFileSync(join(out, "stack.json"), "utf8")) as {
	origin: string;
	modelUrl: string;
};
const shots = join(out, "shots-sync");
mkdirSync(shots, { recursive: true });
const COMPOSER = `document.querySelector('textarea[placeholder^="What would you like"], textarea[placeholder^="Follow up"]')`;
const DIALOG = `document.querySelector('[role=dialog]')`;
const SESSIONS = Number(values.sessions);
const API = "window.ytimesyDesktop.local.agentSessions";

// ---- the fixture
const fixture = createAgentFixtureHome();
const base = join(fixture.home, "..");
const FOLDERS = ["widgets-api", "web-app", "billing", "docs-site", "mobile"];
const folderPaths = FOLDERS.map((name) => {
	const dir = join(base, "code", name);
	mkdirSync(dir, { recursive: true });
	try {
		execFileSync("git", ["init", "-q", "-b", "main"], { cwd: dir });
		writeFileSync(join(dir, "README.md"), `# ${name}\n`);
		execFileSync("git", ["add", "."], { cwd: dir });
		execFileSync(
			"git",
			[
				"-c",
				"user.name=t",
				"-c",
				"user.email=t@example.com",
				"commit",
				"-q",
				"-m",
				"init",
			],
			{ cwd: dir },
		);
	} catch {
		// the folder stays a plain folder
	}
	return dir;
});
const stamp = (t: number) =>
	new Date(Date.UTC(2026, 10, 1, 0, 0, t)).toISOString();
function records(cwd: string, id: string, title: string, turns: number) {
	const envelope = (extra: object) => ({
		cwd,
		sessionId: id,
		version: "2.1.296",
		gitBranch: "main",
		isSidechain: false,
		userType: "external",
		entrypoint: "cli",
		...extra,
	});
	const list: object[] = [];
	for (let t = 0; t < turns; t++) {
		list.push(
			envelope({
				type: "user",
				message: {
					role: "user",
					content: t === 0 ? title : `follow-up ${t} on ${title}`,
				},
				timestamp: stamp(t * 2),
			}),
		);
		list.push(
			envelope({
				type: "assistant",
				message: {
					id: `m${t}`,
					model: "claude-test-1",
					role: "assistant",
					content: [{ type: "text", text: `Answer ${t} for ${title}.` }],
				},
				timestamp: stamp(t * 2 + 1),
			}),
		);
	}
	return list;
}
function writeSession(
	n: number,
	folderIndex: number,
	title: string,
	turns: number,
	ageMinutes: number,
) {
	const cwd = folderPaths[folderIndex % folderPaths.length] as string;
	const id = `sync-${n}`;
	const file = claudeFile(fixture.home, cwd, id);
	writeJsonl(file, records(cwd, id, title, turns));
	setMtime(file, Date.now() - ageMinutes * 60_000);
	return { file, id, cwd };
}
for (let n = 0; n < SESSIONS; n++)
	writeSession(n, n, `Fixture session ${n} about the parser`, 6, (n + 1) * 40);
console.log(`fixture: ${SESSIONS} sessions`);

// ---- helpers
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
async function clickText(c: Cdp, selector: string, needle: string) {
	return c.eval<boolean>(
		`(() => { const el = [...document.querySelectorAll(${JSON.stringify(selector)})].find(e => (e.textContent||'').trim().includes(${JSON.stringify(needle)})); if (!el) return false; el.click(); return true; })()`,
		false,
	);
}
async function shot(c: Cdp, name: string) {
	const { data } = await c.send("Page.captureScreenshot", { format: "png" });
	writeFileSync(join(shots, `${name}.png`), Buffer.from(data, "base64"));
}
const pct = (list: number[], p: number) =>
	[...list].sort((a, b) => a - b)[
		Math.min(list.length - 1, Math.floor(list.length * p))
	] ?? 0;
async function typingLag(c: Cdp, count: number) {
	await c.eval(`${COMPOSER}?.focus()`, false);
	for (let i = 0; i < 6; i++) await c.send("Input.insertText", { text: "a" });
	await delay(200);
	const lags: number[] = [];
	for (let i = 0; i < count; i++) {
		const started = performance.now();
		await c.send("Input.insertText", { text: "a" });
		lags.push(performance.now() - started);
		await delay(60);
	}
	await c.eval(
		`(() => { const t = ${COMPOSER}; if (t) { const s = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set; s.call(t, ''); t.dispatchEvent(new Event('input', { bubbles: true })); } })()`,
		false,
	);
	return lags;
}
const summary = (list: number[]) => ({
	p50: Math.round(pct(list, 0.5)),
	p95: Math.round(pct(list, 0.95)),
	max: Math.round(Math.max(...list)),
	samples: list.length,
});
const LIST = `window.ytimesyDesktop.chats.list().then(r => r.chats)`;
const SYNC = `${API}.syncStatus()`;
/** The page's own clock says the window is showing (a hidden proof window is never "visible" to the page). */
const VISIBLE_PATCH = `Object.defineProperty(Document.prototype, 'visibilityState', { configurable: true, get() { return window.__ytHidden ? 'hidden' : 'visible'; } }); Object.defineProperty(Document.prototype, 'hidden', { configurable: true, get() { return Boolean(window.__ytHidden); } });`;

const profile = join(out, "profile-sync");
copyProfile(join(out, "profile-base"), profile);
const file = join(profile, "local-chats.json");
const saved = JSON.parse(readFileSync(file, "utf8"));
saved.folders = [
	...new Set([...(saved.folders ?? []), fixture.repo, ...folderPaths]),
];
writeFileSync(file, JSON.stringify(saved), { mode: 0o600 });
const port = Number(values.port);
const env = {
	YTIMESY_LOCAL_FIRST: "*",
	YTIMESY_DEV_AUTO_RECOVERY_FILE: join(out, "recovery.txt"),
	YTIMESY_DEV_AUTO_CONFIRM: "1",
	YTIMESY_DEV_HIDE_WINDOW: "1",
	YTIMESY_AGENT_SESSIONS_HOME: fixture.home,
};
const notes: Record<string, unknown> = { sessions: SESSIONS };

async function open(label: string) {
	const app = launch({
		profile,
		origin: stack.origin,
		port,
		home: join(out, "home"),
		modelUrl: stack.modelUrl,
		extraEnv: env,
	});
	const target = await pageTarget(port, 90_000);
	const c = await Cdp.connect(target.webSocketDebuggerUrl);
	await c.send("Runtime.enable");
	await c.send("Page.enable");
	await c.send("Page.addScriptToEvaluateOnNewDocument", {
		source: VISIBLE_PATCH,
	});
	await c.send("Page.reload");
	await c.send("Network.enable");
	await c.send("Fetch.enable", {
		patterns: [{ urlPattern: "*api/github/repositories*" }],
	});
	c.on("Fetch.requestPaused", (p) => {
		void c
			.send("Fetch.fulfillRequest", {
				requestId: p.requestId,
				responseCode: 200,
				responseHeaders: [{ name: "content-type", value: "application/json" }],
				body: Buffer.from(
					JSON.stringify({
						repositories: [
							{
								installationId: 1,
								repositoryId: 1,
								fullName: "acme/widgets",
								defaultBranch: "main",
							},
						],
						installationUrl:
							"https://github.com/apps/ytimesy/installations/new",
					}),
				).toString("base64"),
			})
			.catch(() => undefined);
	});
	await waitFor(c, COMPOSER, 90_000);
	for (let i = 0; i < 120; i++) {
		const ok = await c
			.eval<boolean>(
				`window.ytimesyDesktop.chats.list().then(r => r.available)`,
			)
			.catch(() => false);
		if (ok) break;
		await delay(500);
	}
	console.log(`${label}: app up`);
	return { app, c };
}

async function importedChats(c: Cdp) {
	return c.eval<
		{
			id: string;
			title: string | null;
			itemCount?: number;
			imported?: { originalUpdatedAt: number; history?: string };
			itemsRev: number;
			folder?: string;
		}[]
	>(LIST);
}
const titleOf = (chats: { title: string | null }[], needle: string) =>
	chats.find((chat) => chat.title?.includes(needle));

let { app, c } = await open("first start");
try {
	// ---- 1. the first import
	let shown = await waitFor(
		c,
		`${DIALOG}?.textContent.includes('Sessions detected')`,
		30_000,
	);
	if (!shown) {
		await press(c, { key: "O", code: "KeyO", vk: 79, modifiers: 12 });
		shown = await waitFor(
			c,
			`${DIALOG}?.textContent.includes('Sessions detected')`,
			30_000,
		);
	}
	notes.windowShown = shown;
	notes.syncBeforeImport = await c.eval(SYNC).catch(() => "not asked yet");
	await waitFor(c, `${DIALOG}?.querySelector('[data-primary]')`, 60_000);
	await shot(c, "01-found");
	const importStart = Date.now();
	await c.eval(`${DIALOG}.querySelector('[data-primary]').click()`, false);
	for (;;) {
		await delay(300);
		const status = await c
			.eval<{ phase: string; loading: number; imported: number }>(
				`${API}.importStatus()`,
			)
			.catch(() => null);
		if (
			status &&
			status.phase === "idle" &&
			status.loading === 0 &&
			Date.now() - importStart > 2000
		)
			break;
		if (Date.now() - importStart > 240_000) break;
	}
	notes.importMs = Date.now() - importStart;
	await delay(1500);
	notes.syncAfterFirstImport = await c.eval(SYNC);
	notes.importedAfterFirst = (await importedChats(c)).filter(
		(chat) => chat.imported,
	).length;
	await shot(c, "02-after-first-import");

	// Settings: the switch and the line.
	await c.send("Page.navigate", { url: `${stack.origin}/?settings=import` });
	await waitFor(c, `document.querySelector('.settings-panel')`, 40_000);
	await waitFor(
		c,
		`document.querySelector('[data-kind=session-sync]')`,
		20_000,
	);
	notes.settingsRow = await c.eval(
		`(() => { const row = document.querySelector('[data-kind=session-sync]'); return row ? { text: row.innerText.replace(/\\s+/g, ' ').trim(), checked: row.querySelector('[role=switch]')?.getAttribute('aria-checked'), title: row.querySelector('label')?.title } : null; })()`,
		false,
	);
	await shot(c, "03-settings-on");
	await c.send("Page.navigate", { url: `${stack.origin}/` });
	await waitFor(c, COMPOSER, 60_000);
	await delay(1500);

	// ---- 2. a no-change check (the app's own gate allows one every 20 s)
	await delay(21_000);
	const quiet: number[] = [];
	for (let i = 0; i < 4; i++) {
		const started = performance.now();
		const answer = await c.eval<{ ran: boolean; why?: string }>(
			`${API}.syncNudge('focus', true)`,
		);
		quiet.push(Math.round(performance.now() - started));
		if (!answer.ran) notes.quietNote = answer;
		await delay(21_000);
	}
	notes.noChangeCheckMs = quiet;
	notes.syncAfterQuiet = await c.eval(SYNC);
	// Hidden window: the app refuses to look.
	notes.hiddenNudge = await c.eval(`${API}.syncNudge('tick', false)`);

	// ---- 3. continue one chat inside the app
	const before = await importedChats(c);
	const continued =
		titleOf(before, "Fixture session 3 about") ??
		before.find((chat) => chat.imported);
	if (!continued) throw new Error("no imported chat");
	notes.continuedTitle = continued.title;
	// The row may sit in a collapsed folder or past the fold: open what is closed until it shows.
	for (let attempt = 0; attempt < 12; attempt++) {
		const there = await c.eval<boolean>(
			`Boolean(document.querySelector('[data-chat-id="${continued.id}"] button.sidebar-chat'))`,
			false,
		);
		if (there) break;
		await c.eval(
			`(() => { for (const b of document.querySelectorAll('[aria-expanded="false"], button')) { const t = (b.textContent || '').trim(); if (b.getAttribute('aria-expanded') === 'false' || /^(show|more|older|view)/i.test(t)) b.click(); } })()`,
			false,
		);
		await delay(600);
	}
	notes.rowFound = await c.eval<boolean>(
		`Boolean(document.querySelector('[data-chat-id="${continued.id}"] button.sidebar-chat'))`,
		false,
	);
	await shot(c, "03b-sidebar-expanded");
	await c.eval(
		`document.querySelector('[data-chat-id="${continued.id}"] button.sidebar-chat').click()`,
		false,
	);
	await waitFor(
		c,
		`document.querySelector('textarea[placeholder^="Follow up"]')`,
		60_000,
	);
	await delay(1500);
	const text = "Please carry on from here";
	await c.eval(`${COMPOSER}.focus()`, false);
	await c.send("Input.insertText", { text });
	for (let i = 0; i < 3; i++) {
		await delay(400);
		await press(c, { key: "Enter", code: "Enter", vk: 13 });
		if (
			await waitFor(
				c,
				`!document.querySelector('textarea[placeholder^="What would you like"]') && document.body.innerText.includes(${JSON.stringify(text)})`,
				6000,
			)
		)
			break;
	}
	const answered = await waitFor(
		c,
		`document.body.innerText.includes('Please carry on') && document.body.innerText.includes("Hello there")`,
		60_000,
	);
	await delay(4000);
	notes.continuedSendStarted = answered;
	const pageOf = (id: string) =>
		c.eval<{ items: unknown[] }>(
			`window.ytimesyDesktop.chats.page({ chatId: ${JSON.stringify(id)} })`,
		);
	/** Items the store holds for a chat (-1 when the page answer has none). */
	const itemCount = async (id: string) => {
		const answer = (await pageOf(id).catch(() => null)) as {
			items?: unknown[];
		} | null;
		return answer?.items?.length ?? -1;
	};
	notes.pageKeys = Object.keys((await pageOf(continued.id)) ?? {});
	const continuedBefore = await itemCount(continued.id);
	notes.continuedItemsBefore = continuedBefore;
	await shot(c, "04-continued");
	await c.send("Page.navigate", { url: `${stack.origin}/` });
	await waitFor(c, COMPOSER, 60_000);
	await delay(1500);

	// ---- 3b. while the app runs and nothing is clicked
	const grownSession = {
		n: 5,
		title: "Fixture session 5 about",
	};
	const grownBefore = titleOf(await importedChats(c), grownSession.title);
	const grownItemsBefore = grownBefore ? await itemCount(grownBefore.id) : -1;
	const continuedSessionFile = claudeFile(
		fixture.home,
		folderPaths[3 % folderPaths.length] as string,
		"sync-3",
	);
	const grownFile = claudeFile(
		fixture.home,
		folderPaths[5 % folderPaths.length] as string,
		"sync-5",
	);
	const cpuBefore = cpuSeconds(app.pid);
	const wall0 = Date.now();
	const addedAt = Date.now();
	const fresh = writeSession(
		900,
		2,
		"Brand new session written while the app runs",
		4,
		0.2,
	);
	// A grown original: more events appended, as a person keeps using the original tool.
	appendFileSync(
		grownFile,
		`${records(
			folderPaths[5 % folderPaths.length] as string,
			"sync-5",
			"extra",
			3,
		)
			.slice(2)
			.map((record) => JSON.stringify(record))
			.join("\n")}\n`,
	);
	appendFileSync(
		continuedSessionFile,
		`${JSON.stringify(records(folderPaths[3] as string, "sync-3", "extra", 2)[3])}\n`,
	);
	void fresh;
	notes.writtenAt = new Date(addedAt).toISOString();
	await shot(c, "05-before-appearing");
	let appearedMs: number | null = null;
	let refreshedMs: number | null = null;
	while (Date.now() - addedAt < 6 * 60_000) {
		const chats = await importedChats(c);
		if (appearedMs === null && titleOf(chats, "Brand new session")) {
			appearedMs = Date.now() - addedAt;
			await shot(c, "06-new-chat-appeared");
		}
		if (grownBefore && refreshedMs === null) {
			const now = await itemCount(grownBefore.id);
			if (now > grownItemsBefore) refreshedMs = Date.now() - addedAt;
		}
		if (appearedMs !== null && refreshedMs !== null) break;
		await delay(2000);
	}
	notes.newChatAppearedAfterMs = appearedMs;
	notes.grownChatRefreshedAfterMs = refreshedMs;
	notes.grownItems = [
		grownItemsBefore,
		grownBefore ? await itemCount(grownBefore.id) : -1,
	];
	notes.appCpuSecondsDuringWait = Number(
		(cpuSeconds(app.pid) - cpuBefore).toFixed(2),
	);
	notes.waitSeconds = Math.round((Date.now() - wall0) / 1000);
	await delay(3000);
	notes.continuedItemsAfter = await itemCount(continued.id);
	notes.continuedUntouched =
		notes.continuedItemsAfter === notes.continuedItemsBefore;
	const after = await importedChats(c);
	const freshChat = titleOf(after, "Brand new session");
	notes.newChatFolder = freshChat?.folder ?? null;
	notes.newChatHasHistory = freshChat
		? ((await itemCount(freshChat.id)) as number)
		: -1;
	notes.syncAfterPass = await c.eval(SYNC);
	// The sidebar: the new chat is in the normal groups; no "Imported" wording, no toast.
	notes.sidebar = await c.eval(
		`(() => { const nav = document.querySelector('nav, aside, [data-sidebar]') || document.body; const text = nav.innerText; return { hasNew: text.includes('Brand new session'), mentionsImported: /imported/i.test(text), toasts: document.querySelectorAll('[data-sonner-toast]').length }; })()`,
		false,
	);
	await shot(c, "07-sidebar-with-new");

	// ---- 4. typing lag while a pass brings in 30 more
	const idle = await typingLag(c, 40);
	notes.typingIdle = summary(idle);
	for (let n = 0; n < 30; n++)
		writeSession(
			1000 + n,
			n,
			`Burst session ${n} written for the typing check`,
			10,
			0.1 + n * 0.01,
		);
	await delay(21_000);
	const during: number[] = [];
	const passStarted = Date.now();
	const nudged = c.eval<{ ran: boolean }>(`${API}.syncNudge('focus', true)`);
	let done = false;
	void nudged.then(() => {
		done = true;
	});
	while (!done && Date.now() - passStarted < 120_000)
		during.push(...(await typingLag(c, 6)));
	notes.passMs = Date.now() - passStarted;
	notes.typingDuringPass = summary(during.length ? during : [0]);
	await delay(8000);
	notes.burstChats = (await importedChats(c)).filter((chat) =>
		chat.title?.includes("Burst session"),
	).length;
	notes.syncAfterBurst = await c.eval(SYNC);
	notes.state1 = JSON.parse(
		readFileSync(join(profile, "session-sync.json"), "utf8"),
	);
	delete (notes.state1 as Record<string, unknown>).index;
	(notes.state1 as Record<string, unknown>).seen = (
		notes.state1 as { seen: string[] }
	).seen.length;

	// ---- 5. quit, tombstone a session, start again
	c.close();
	await app.quit();
	const removed = writeSession(
		950,
		1,
		"A session whose chat the person removed",
		4,
		0.2,
	);
	const kept = writeSession(
		951,
		1,
		"A second new session written while the app was closed",
		4,
		0.2,
	);
	const key = opaqueSessionId({
		tool: "claude",
		id: removed.id,
		location: removed.file,
	});
	const stateFile = join(profile, "session-sync.json");
	const state = JSON.parse(readFileSync(stateFile, "utf8"));
	state.tombstones = [...(state.tombstones ?? []), key];
	state.lastCheckedAt = Date.now() - 10 * 60_000;
	writeFileSync(stateFile, JSON.stringify(state));
	void kept;
	({ app, c } = await open("second start"));
	notes.syncAtSecondStart = await c.eval(SYNC);
	const startedAt = Date.now();
	let keptAt: number | null = null;
	while (Date.now() - startedAt < 90_000) {
		const chats = await importedChats(c);
		if (titleOf(chats, "A second new session")) {
			keptAt = Date.now() - startedAt;
			break;
		}
		await delay(1000);
	}
	notes.secondStartNewAppearedAfterMs = keptAt;
	await delay(5000);
	const finalChats = await importedChats(c);
	notes.tombstonedSessionStayedOut = !titleOf(
		finalChats,
		"A session whose chat the person removed",
	);
	notes.syncFinal = await c.eval(SYNC);
	await shot(c, "08-after-restart");
	// A no-change start check, timed (state survived the restart).
	await delay(21_000);
	const started = performance.now();
	notes.restartNoChange = {
		...(await c.eval<object>(`${API}.syncNudge('focus', true)`)),
		ms: Math.round(performance.now() - started),
	};
	writeFileSync(join(out, "sync-proof.json"), JSON.stringify(notes, null, 2));
	console.log(JSON.stringify(notes, null, 2));
	c.close();
} finally {
	await app.quit();
	fixture.cleanup();
}
process.exit(0);
