// How fast the bulk session import is in the real desktop app, on SYNTHETIC big sessions (hidden window,
// throwaway profile and database, a fixture HOME; never your real sessions):
//
//   ADEMARK_APP=<electron> ADEMARK_APP_DIR=packages/desktop \
//   node --import tsx scripts/ademark/session-import-speed.ts --out <dir> [--mode click|typing] \
//     [--sessions 300] [--port 48990]
//
// Needs stack.ts and `measure.ts --tests setup` in the same --out. Modes:
//   click   the "Sessions detected" window opens, Import is clicked: time to the first chats in the
//           sidebar, chats listed at 1 s and 2 s, time until every history is in, how long an
//           opened chat whose history is not in yet takes to show, and the app's memory.
//   typing  Import runs in the background (started from the page's bridge, the window skipped) while
//           real keystrokes go to the composer: typing lag p50/p95/max, then memory after.
// Sessions are MB-sized: most a few hundred KB, some several MB, a few tens of MB with multi-MB lines, and one of about 150 MB.
// Page screenshots only (CDP Page.captureScreenshot); never the screen.
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { parseArgs } from "node:util";
import { createAgentFixtureHome } from "../../src/local-sessions/test-fixture-home";
import {
	claudeFile,
	setMtime,
	writeJsonl,
} from "../../src/local-sessions/test-fixtures";
import { Cdp, copyProfile, launch, pageTarget } from "./lib";

const { values } = parseArgs({
	options: {
		out: { type: "string" },
		mode: { type: "string", default: "click" },
		sessions: { type: "string", default: "300" },
		port: { type: "string", default: "48990" },
	},
});
if (!values.out) throw new Error("--out <dir> is required");
const out = resolve(values.out);
const stack = JSON.parse(readFileSync(join(out, "stack.json"), "utf8")) as {
	origin: string;
	modelUrl: string;
};
const shots = join(out, "shots-speed");
mkdirSync(shots, { recursive: true });
const COMPOSER = `document.querySelector('textarea[placeholder^="What would you like"], textarea[placeholder^="Follow up"]')`;
const DIALOG = `document.querySelector('[role=dialog]')`;
const SESSIONS = Number(values.sessions);

// ---- the fixture: SESSIONS big synthetic sessions across folders
const fixture = createAgentFixtureHome();
const base = join(fixture.home, "..");
const FOLDERS = [
	"widgets-api",
	"web-app",
	"billing",
	"docs-site",
	"mobile",
	"infra",
	"ops",
	"ml",
	"site",
	"tools",
];
const folderPaths = FOLDERS.map((name) => {
	const dir = join(base, "code", name);
	mkdirSync(dir, { recursive: true });
	return dir;
});
let seed = 12345;
const rand = () => {
	seed = (seed * 1664525 + 1013904223) % 4294967296;
	return seed / 4294967296;
};
/** Plain log-like text of about `chars` characters (no secrets, no long opaque words). */
function logText(chars: number, salt: string) {
	const parts: string[] = [];
	let size = 0;
	for (let i = 0; size < chars; i++) {
		const line = `${salt} step ${i} ok: compiled module src/feature/part-${i % 97}.ts in ${(i * 7) % 900} ms, 0 errors, 2 warnings (unused import)\n`;
		parts.push(line);
		size += line.length;
	}
	return parts.join("");
}
/** The size class of session n: [turns, output chars per tool call, oversize line chars or 0]. */
function shapeOf(n: number): [number, number, number] {
	// One monster (about 150 MB, thousands of events): the heavy path, and the biggest thread handed to the store.
	if (n === 7) return [1500, 50_000, 0];
	const r = (n * 7919) % 100;
	if (r < 70) return [30, 3_000, 0]; // ~150 KB
	if (r < 90) return [60, 20_000, 0]; // ~2.5 MB
	if (r < 98) return [80, 90_000, 0]; // ~15 MB
	return [60, 60_000, 2_500_000]; // ~12 MB with a 2.5 MB line
}
const TITLES = [
	"Add rate limiting to the API",
	"Fix the flaky checkout test",
	"Move settings to the new store",
	"Why does the build take 4 minutes",
	"Write the migration for invoices",
	"Refactor the auth middleware",
	"Upgrade to the new router",
	"Debug the websocket reconnect",
];
function claudeSession(n: number) {
	const cwd = folderPaths[n % folderPaths.length] as string;
	const [turns, outputChars, oversize] = shapeOf(n);
	const id = `speed-${n}`;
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
	const at = (t: number) =>
		new Date(Date.UTC(2026, 10, 1, 0, 0, t)).toISOString();
	const records: object[] = [];
	for (let t = 0; t < turns; t++) {
		const title =
			t === 0
				? `${TITLES[n % TITLES.length]} (${n})`
				: `follow-up ${t} on ${TITLES[n % TITLES.length]}`;
		records.push(
			envelope({
				type: "user",
				message: { role: "user", content: title },
				timestamp: at(t * 4),
			}),
		);
		records.push(
			envelope({
				type: "assistant",
				message: {
					id: `m${t}a`,
					model: "claude-test-1",
					role: "assistant",
					content: [{ type: "text", text: `Looking at it, turn ${t}.` }],
				},
				timestamp: at(t * 4 + 1),
			}),
		);
		records.push(
			envelope({
				type: "assistant",
				message: {
					id: `m${t}b`,
					model: "claude-test-1",
					role: "assistant",
					content: [
						{
							type: "tool_use",
							id: `toolu_${t}`,
							name: "Bash",
							input: { command: `pnpm test --filter part-${t}` },
						},
					],
				},
				timestamp: at(t * 4 + 2),
			}),
		);
		const output = logText(
			oversize && t === 5 ? oversize : outputChars,
			`s${n}t${t}`,
		);
		records.push(
			envelope({
				type: "user",
				message: {
					role: "user",
					content: [
						{
							type: "tool_result",
							tool_use_id: `toolu_${t}`,
							content: output,
							is_error: false,
						},
					],
				},
				toolUseResult: {
					stdout: output,
					stderr: "",
					interrupted: false,
					isImage: false,
				},
				timestamp: at(t * 4 + 3),
			}),
		);
	}
	records.push(
		envelope({
			type: "assistant",
			message: {
				id: "mend",
				model: "claude-test-1",
				role: "assistant",
				content: [{ type: "text", text: "All done." }],
			},
			timestamp: at(turns * 4 + 5),
		}),
	);
	const file = claudeFile(fixture.home, cwd, id);
	writeJsonl(file, records);
	setMtime(file, Date.now() - (n + 1) * 40 * 60_000);
}
for (let n = 0; n < SESSIONS; n++) claudeSession(n);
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
		await delay(40);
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
	await delay(200);
}
function rssOf(pid: number) {
	const rows = execFileSync("ps", ["-Ao", "pid=,ppid=,rss="], {
		encoding: "utf8",
	})
		.split("\n")
		.map((line) => line.trim().split(/\s+/).map(Number))
		.filter((row) => row.length === 3 && row.every(Number.isFinite)) as [
		number,
		number,
		number,
	][];
	const tree = new Set([pid]);
	for (let grew = true; grew; ) {
		grew = false;
		for (const [child, parent] of rows)
			if (tree.has(parent) && !tree.has(child)) {
				tree.add(child);
				grew = true;
			}
	}
	return Math.round(
		rows
			.filter(([id]) => tree.has(id))
			.reduce((sum, [, , rss]) => sum + rss, 0) / 1024,
	);
}
/** Utility processes under the app (the reader processes while they live). */
function utilityCount(pid: number) {
	const rows = execFileSync("ps", ["-Ao", "pid=,ppid=,command="], {
		encoding: "utf8",
		maxBuffer: 64 * 1024 * 1024,
	})
		.split("\n")
		.map((line) => line.trim().match(/^(\d+)\s+(\d+)\s+(.*)$/))
		.filter((m): m is RegExpMatchArray => Boolean(m))
		.map((m) => ({
			pid: Number(m[1]),
			ppid: Number(m[2]),
			command: m[3] as string,
		}));
	const tree = new Set([pid]);
	for (let grew = true; grew; ) {
		grew = false;
		for (const row of rows)
			if (tree.has(row.ppid) && !tree.has(row.pid)) {
				tree.add(row.pid);
				grew = true;
			}
	}
	return rows.filter(
		(row) => tree.has(row.pid) && /--type=utility/.test(row.command),
	).length;
}
const pct = (values: number[], p: number) =>
	[...values].sort((a, b) => a - b)[
		Math.min(values.length - 1, Math.floor(values.length * p))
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
const STATUS = `window.ytimesyDesktop.local.agentSessions.importStatus()`;
const LISTED = `window.ytimesyDesktop.chats.list().then(r => r.chats.filter(c => c.imported).length)`;
const SIDEBAR_ROWS = `[...document.querySelectorAll('[data-section="imported"] .sidebar-chat-age')].reduce((n, e) => n + (Number(e.textContent) || 0), 0)`;

// ---- the profile and the app
const profile = join(out, `profile-speed-${values.mode}`);
copyProfile(join(out, "profile-base"), profile);
const file = join(profile, "local-chats.json");
const saved = JSON.parse(readFileSync(file, "utf8"));
saved.folders = [
	...new Set([...(saved.folders ?? []), fixture.repo, ...folderPaths]),
];
writeFileSync(file, JSON.stringify(saved), { mode: 0o600 });
const port = Number(values.port);
const app = launch({
	profile,
	origin: stack.origin,
	port,
	home: join(out, "home"),
	modelUrl: stack.modelUrl,
	extraEnv: {
		YTIMESY_LOCAL_FIRST: "*",
		YTIMESY_DEV_AUTO_RECOVERY_FILE: join(out, "recovery.txt"),
		YTIMESY_DEV_AUTO_CONFIRM: "1",
		YTIMESY_DEV_HIDE_WINDOW: "1",
		YTIMESY_AGENT_SESSIONS_HOME: fixture.home,
	},
});
const notes: Record<string, unknown> = {
	mode: values.mode,
	sessions: SESSIONS,
};
try {
	const target = await pageTarget(port, 90_000);
	const c = await Cdp.connect(target.webSocketDebuggerUrl);
	await c.send("Runtime.enable");
	await c.send("Page.enable");
	await c.send("Network.enable");
	await c.send("Fetch.enable", {
		patterns: [{ urlPattern: "*api/github/repositories*" }],
	});
	c.on("Fetch.requestPaused", (p) => {
		void c.send("Fetch.fulfillRequest", {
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
					installationUrl: "https://github.com/apps/ytimesy/installations/new",
				}),
			).toString("base64"),
		});
	});
	await waitFor(c, COMPOSER, 60_000);
	for (let i = 0; i < 120; i++) {
		const open = await c
			.eval<boolean>(
				`window.ytimesyDesktop.chats.list().then(r => r.available)`,
			)
			.catch(() => false);
		if (open) break;
		await delay(500);
	}
	await delay(1500);
	// The window: it opens by itself on the first new chat here, or on Cmd+Shift+O.
	let shown = await waitFor(
		c,
		`${DIALOG}?.textContent.includes('Sessions detected')`,
		25_000,
	);
	if (!shown) {
		await press(c, { key: "O", code: "KeyO", vk: 79, modifiers: 12 });
		await waitFor(c, `document.querySelector('[data-kind=where-it-runs]')`);
		await chooseLocal(c);
		shown = await waitFor(
			c,
			`${DIALOG}?.textContent.includes('Sessions detected')`,
			25_000,
		);
	}
	notes.windowShown = shown;
	notes.foundReady = await waitFor(
		c,
		`${DIALOG}?.querySelector('[data-primary]')`,
		60_000,
	);
	notes.cardTotal = await c.eval<string>(
		`${DIALOG}?.querySelector('.sic-total')?.textContent`,
		false,
	);
	notes.rssBeforeMb = rssOf(app.pid);

	if (values.mode === "click") {
		await shot(c, "01-found");
		const t0 = Date.now();
		await c.eval(`${DIALOG}.querySelector('[data-primary]').click()`, false);
		let firstRowAt: number | null = null;
		const listedAt: Record<string, number> = {};
		let openedMs: number | null = null;
		let openedItems = 0;
		let loadingZeroAt: number | null = null;
		let sidebarFullAt: number | null = null;
		let peak = 0;
		let opened = false;
		while (Date.now() - t0 < 300_000) {
			const now = Date.now() - t0;
			const listed = await c.eval<number>(LISTED).catch(() => 0);
			if (firstRowAt === null && listed > 0) firstRowAt = now;
			if (!("1s" in listedAt) && now >= 1000) listedAt["1s"] = listed;
			if (!("2s" in listedAt) && now >= 2000) {
				listedAt["2s"] = listed;
				listedAt.sidebarRowsAt2s = await c
					.eval<number>(SIDEBAR_ROWS)
					.catch(() => 0);
				await shot(c, "02-importing-2s");
			}
			if (sidebarFullAt === null && listed >= SESSIONS) sidebarFullAt = now;
			peak = Math.max(peak, rssOf(app.pid));
			// An opened chat whose history is not in yet: the 150th newest, at about 2.5 s.
			if (!opened && now >= 2500) {
				opened = true;
				const status = await c
					.eval<{ loading: number }>(STATUS)
					.catch(() => ({ loading: -1 }));
				notes.loadingWhenOpened = status.loading;
				const result = await c
					.eval<{
						ms: number;
						items: number;
						id: string;
						wasPending: boolean;
					}>(`(async () => {
					const list = await window.ytimesyDesktop.chats.list();
					const imported = list.chats.filter(c => c.imported).sort((a, b) => b.imported.originalUpdatedAt - a.imported.originalUpdatedAt);
					const target = imported.filter(c => c.imported.history === 'pending')[100] ?? imported.filter(c => c.imported.history === 'pending').at(-1) ?? imported[150];
					const started = performance.now();
					const page = await window.ytimesyDesktop.chats.page({ chatId: target.id });
					return { ms: Math.round(performance.now() - started), items: page.items?.length ?? -1, id: target.id.slice(0, 8), wasPending: target.imported.history === 'pending' };
				})()`)
					.catch(() => ({ ms: -1, items: -1, id: "", wasPending: false }));
				openedMs = result.ms;
				openedItems = result.items;
				notes.openedWasPending = result.wasPending;
			}
			const status = await c
				.eval<{ loading: number; phase: string }>(STATUS)
				.catch(() => null);
			if (
				status &&
				status.phase === "idle" &&
				(status.loading ?? 0) === 0 &&
				loadingZeroAt === null &&
				now > 3000
			) {
				loadingZeroAt = Date.now() - t0;
				break;
			}
			await delay(100);
		}
		notes.firstChatInSidebarMs = firstRowAt;
		notes.chatsListedAt = listedAt;
		notes.allChatsListedMs = sidebarFullAt;
		notes.openedBeforeHistoryMs = openedMs;
		notes.openedItems = openedItems;
		notes.allHistoriesInMs = loadingZeroAt;
		notes.rssPeakMb = peak;
		await shot(c, "03-done");
		await delay(8000);
		notes.rssAfterMb = rssOf(app.pid);
		notes.utilityProcessesAfter = utilityCount(app.pid);
		await delay(20_000);
		notes.rssSettledMb = rssOf(app.pid);
		const finalStatus = await c.eval(STATUS);
		notes.finalStatus = finalStatus;
		// The sidebar shows them.
		notes.sidebarSessions = await c.eval<number>(SIDEBAR_ROWS).catch(() => -1);
	} else {
		// typing: the window is skipped; Import runs from the bridge while keys go to the composer.
		await clickText(c, `[role=dialog] button`, "Skip");
		await waitFor(c, `!${DIALOG}`, 5000);
		const idle = await typingLag(c, 40);
		notes.typingIdle = {
			p50: Math.round(pct(idle, 0.5)),
			p95: Math.round(pct(idle, 0.95)),
			max: Math.round(Math.max(...idle)),
		};
		await c.eval(`window.ytimesyDesktop.local.agentSessions.importStart()`);
		const during: number[] = [];
		let peak = 0;
		const t0 = Date.now();
		while (Date.now() - t0 < 300_000) {
			during.push(...(await typingLag(c, 12)));
			peak = Math.max(peak, rssOf(app.pid));
			const status = await c
				.eval<{ loading: number; phase: string }>(STATUS)
				.catch(() => null);
			if (
				status &&
				status.phase === "idle" &&
				(status.loading ?? 0) === 0 &&
				Date.now() - t0 > 3000
			)
				break;
		}
		notes.importMs = Date.now() - t0;
		notes.typingDuring = {
			p50: Math.round(pct(during, 0.5)),
			p95: Math.round(pct(during, 0.95)),
			max: Math.round(Math.max(...during)),
			samples: during.length,
		};
		notes.rssPeakMb = peak;
		await delay(8000);
		notes.rssAfterMb = rssOf(app.pid);
		notes.utilityProcessesAfter = utilityCount(app.pid);
		await delay(20_000);
		notes.rssSettledMb = rssOf(app.pid);
		notes.finalStatus = await c.eval(STATUS);
	}
	writeFileSync(
		join(out, `speed-${values.mode}.json`),
		JSON.stringify(notes, null, 2),
	);
	console.log(JSON.stringify(notes, null, 2));
	c.close();
} finally {
	await app.quit();
	fixture.cleanup();
}
process.exit(0);
